// Medical certificate for food handlers, form สณ.๑๑ (owner 2026-12-09). A clinic doctor examines the restaurant staff and issues the
// certificate: stamped with the clinic (name, licence, address) and signed with the doctor's saved signature. Staff open their own.
// Valid ONE MONTH from the exam date (note ๓ of the form). Lab results are attached by the clinic outside the system (note ๔).
import { getDb } from "./db";
import { verifyAdminPin } from "./admin-pin";
import { getSignature } from "./memos";
import { getDefaultHealthFacility } from "./health-facility";

export type CertError = "not_doctor" | "no_signature" | "no_pin" | "wrong_pin" | "no_facility" | "invalid" | "no_people" | "not_found" | "forbidden";
export class FoodCertError extends Error { constructor(public code: CertError, public detail?: string) { super(code); } }
export const CERT_ERROR_TH: Record<CertError, string> = {
  not_doctor: "เฉพาะแพทย์ที่มีเลขที่ใบอนุญาตประกอบวิชาชีพเวชกรรมในระบบเท่านั้นที่ออกใบรับรองได้", no_signature: "แพทย์ยังไม่ได้ตั้งลายเซ็น ตั้งได้ที่หน้าบันทึกข้อความ (ลายเซ็นของฉัน) ก่อน",
  no_pin: "ยังไม่ได้ตั้ง PIN", wrong_pin: "PIN ไม่ถูกต้อง", no_facility: "ยังไม่ได้ตั้งสถานพยาบาลของบริษัท (ชื่อ เลขที่ใบอนุญาต ที่อยู่) ที่หน้าสถานพยาบาล", invalid: "ข้อมูลไม่ถูกต้อง",
  no_people: "ยังไม่ได้เลือกพนักงาน", not_found: "ไม่พบใบรับรอง", forbidden: "ไม่มีสิทธิ์ดูใบรับรองนี้"
};

const TH_MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
export const thaiDigits = (s: string | number): string => String(s).replace(/\d/g, (d) => "๐๑๒๓๔๕๖๗๘๙"[Number(d)]);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const real = (iso: string) => ISO.test(iso) && new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) === iso;
export const bkkToday = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
export const dateParts = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return { d, month: TH_MONTHS[m - 1], y: y + 543 }; };
export const longThaiDate = (iso: string) => { const p = dateParts(iso); return `${p.d} ${p.month} ${p.y}`; };

/** One month after the exam date (same day next month; the last day of a shorter month). */
export function validUntil(examDate: string): string {
  const [y, m, d] = examDate.split("-").map(Number);
  const target = new Date(Date.UTC(y, m, 1));                 // first day of the next month
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}
export type CertStatus = "valid" | "expired" | "voided";
export const certStatus = (c: { exam_date: string; voided_at: string | null }, today = bkkToday()): CertStatus => (c.voided_at ? "voided" : today > validUntil(c.exam_date) ? "expired" : "valid");

export type Cert = {
  id: number; user_id: number; exam_date: string; issued_on: string; person_name: string; person_age: number | null;
  doctor_id: number; doctor_name: string; doctor_license: string; doctor_position: string;
  facility_name: string; facility_license: string; facility_address: string; other_disease: string; opinion: string;
  signature_png: string | null; created_at: string; voided_at: string | null; void_reason: string;
};
const COLS = "id, user_id, exam_date, issued_on, person_name, person_age, doctor_id, doctor_name, doctor_license, doctor_position, facility_name, facility_license, facility_address, other_disease, opinion, signature_png, created_at, voided_at, void_reason";

export const certNo = (id: number) => `สณ.๑๑-${String(id).padStart(5, "0")}`;

/** A clinic doctor: clinical role doctor with a licence number, active. */
export function doctorInfo(userId: number): { id: number; name: string; license: string; position: string } | null {
  const u = getDb().prepare("SELECT id, display_name, title_prefix, license_no, job_title, clinical_role, status FROM users WHERE id = ?").get(userId) as
    { id: number; display_name: string; title_prefix: string | null; license_no: string | null; job_title: string | null; clinical_role: string | null; status: string } | undefined;
  if (!u || u.clinical_role !== "doctor" || !(u.license_no ?? "").trim() || ["disabled", "resigned", "terminated"].includes(u.status)) return null;
  const female = /แพทย์หญิง|พญ/.test(u.title_prefix ?? "") ;
  return { id: u.id, name: `${female ? "แพทย์หญิง" : "นายแพทย์"} ${u.display_name}`, license: (u.license_no ?? "").trim(), position: (u.job_title ?? "").trim() || "แพทย์ผู้ตรวจ" };
}
export const isDoctorIssuer = (userId: number): boolean => doctorInfo(userId) !== null;

export type IssueInput = { doctorId: number; pin: string; userIds: number[]; examDate: string; opinion?: string; otherDisease?: string };
export const DEFAULT_OPINION = "ไม่พบความผิดปกติ ไม่เป็นโรคติดต่อตามที่ระบุ สามารถปฏิบัติงานสัมผัสอาหารได้";

/** The doctor examined these people and certifies them (needs the doctor's signature and PIN, like signing a บันทึกข้อความ). One certificate each. */
export function issueCerts(i: IssueInput): number[] {
  const db = getDb();
  const doc = doctorInfo(i.doctorId);
  if (!doc) throw new FoodCertError("not_doctor");
  const sig = getSignature(doc.id);
  if (!sig) throw new FoodCertError("no_signature");
  const p = verifyAdminPin(doc.id, (i.pin ?? "").trim());
  if (!p.ok) throw new FoodCertError(p.reason === "no_pin" ? "no_pin" : "wrong_pin");
  const fac = getDefaultHealthFacility();
  if (!fac || !fac.name.trim()) throw new FoodCertError("no_facility");
  if (!(fac.address ?? "").trim()) throw new FoodCertError("no_facility", "ยังไม่ได้ใส่ที่อยู่ของสถานพยาบาล (แบบฟอร์มให้ประทับตราพร้อมที่อยู่) ใส่ได้ที่เมนู สถานพยาบาลที่ปรึกษาสุขภาพ");
  const ids = [...new Set(i.userIds)];
  if (ids.length === 0) throw new FoodCertError("no_people");
  if (!real(i.examDate) || i.examDate > bkkToday()) throw new FoodCertError("invalid", "วันที่ตรวจต้องเป็นวันที่จริงและไม่เกินวันนี้");
  const opinion = (i.opinion ?? "").trim().slice(0, 600) || DEFAULT_OPINION;
  const other = (i.otherDisease ?? "").trim().slice(0, 120) || "ไม่พบ";
  const out: number[] = [];
  db.transaction(() => {
    for (const uid of ids) {
      const u = db.prepare("SELECT id, display_name, title_prefix, dob, status FROM users WHERE id = ?").get(uid) as { id: number; display_name: string; title_prefix: string | null; dob: string | null; status: string } | undefined;
      if (!u || ["disabled", "resigned", "terminated"].includes(u.status)) throw new FoodCertError("invalid", "พนักงานไม่ถูกต้อง");
      let age: number | null = null;
      if (u.dob && ISO.test(u.dob.slice(0, 10))) { const [by, bm, bd] = u.dob.slice(0, 10).split("-").map(Number), [ey, em, ed] = i.examDate.split("-").map(Number); age = ey - by - (em < bm || (em === bm && ed < bd) ? 1 : 0); if (age < 0 || age > 110) age = null; }
      const r = db.prepare(`INSERT INTO food_handler_certs (user_id, exam_date, issued_on, person_name, person_age, doctor_id, doctor_name, doctor_license, doctor_position,
          facility_name, facility_license, facility_address, other_disease, opinion, signature_png, issued_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(u.id, i.examDate, bkkToday(), `${u.title_prefix ?? ""}${u.display_name}`, age, doc.id, doc.name, doc.license, doc.position, fac.name.trim(), (fac.license_no ?? "").trim(), (fac.address ?? "").trim(), other, opinion, sig, doc.id);
      out.push(Number(r.lastInsertRowid));
    }
  })();
  return out;
}

export function getCert(id: number): Cert | null {
  return (getDb().prepare(`SELECT ${COLS} FROM food_handler_certs WHERE id = ?`).get(id) as Cert | undefined) ?? null;
}
export function listCertsOf(userId: number): Cert[] {
  return getDb().prepare(`SELECT ${COLS} FROM food_handler_certs WHERE user_id = ? ORDER BY exam_date DESC, id DESC`).all(userId) as Cert[];
}
export function listAllCerts(limit = 300): Array<Cert & { branch_names: string }> {
  return getDb().prepare(`SELECT ${COLS.split(", ").map((c) => `c.${c}`).join(", ")},
      COALESCE((SELECT GROUP_CONCAT(b.name, ', ') FROM user_branches ub JOIN branches b ON b.id = ub.branch_id WHERE ub.user_id = c.user_id), '') AS branch_names
      FROM food_handler_certs c ORDER BY c.exam_date DESC, c.id DESC LIMIT ?`).all(limit) as Array<Cert & { branch_names: string }>;
}
/** The owner of a certificate, the doctors who may issue and the system owner may open it — nobody else (health data). */
export function canViewCert(viewer: { id: number; role: string }, c: Cert): boolean {
  return c.user_id === viewer.id || viewer.role === "super_admin" || isDoctorIssuer(viewer.id);
}
export function voidCert(id: number, doctorId: number, reason: string): void {
  if (!isDoctorIssuer(doctorId)) throw new FoodCertError("not_doctor");
  const c = getCert(id); if (!c) throw new FoodCertError("not_found");
  const r = (reason ?? "").trim().slice(0, 200);
  if (!r) throw new FoodCertError("invalid", "ระบุเหตุผลที่ยกเลิก");
  getDb().prepare("UPDATE food_handler_certs SET voided_at = datetime('now'), void_reason = ? WHERE id = ? AND voided_at IS NULL").run(r, id);
}

/** Staff the doctor can pick: active employees with their branches. */
export function pickableStaff(): Array<{ id: number; name: string; branches: string; lastExam: string | null }> {
  return (getDb().prepare(`SELECT u.id, u.title_prefix, u.display_name, u.nickname_th,
        COALESCE((SELECT GROUP_CONCAT(b.name, ', ') FROM user_branches ub JOIN branches b ON b.id = ub.branch_id WHERE ub.user_id = u.id), '') AS branches,
        (SELECT MAX(exam_date) FROM food_handler_certs c WHERE c.user_id = u.id AND c.voided_at IS NULL) AS lastExam
      FROM users u WHERE u.status NOT IN ('disabled','resigned','terminated') AND COALESCE(u.is_test_account,0) = 0 AND u.role IN ('staff','admin','super_admin')
      ORDER BY u.display_name COLLATE NOCASE`).all() as Array<{ id: number; title_prefix: string | null; display_name: string; nickname_th: string | null; branches: string; lastExam: string | null }>)
    .map((u) => ({ id: u.id, name: `${u.title_prefix ?? ""}${u.display_name}${u.nickname_th ? ` (${u.nickname_th})` : ""}`, branches: u.branches, lastExam: u.lastExam }));
}
