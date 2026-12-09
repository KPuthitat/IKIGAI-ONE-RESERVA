// Medical certificate for food handlers, form สณ.๑๑ (owner 2026-12-09). Run: node --import tsx scripts/test-food-cert.ts
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
const TMP = path.join(process.cwd(), "data", "test-food-cert.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
const SIG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

(async () => {
  const { getDb } = await import("../src/lib/db");
  const C = await import("../src/lib/food-cert");
  const M = await import("../src/lib/memos");
  const { generateFoodCertPdf } = await import("../src/lib/food-cert-pdf");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const err = (fn: () => unknown): string => { try { fn(); return ""; } catch (e) { return e instanceof C.FoodCertError ? e.code : e instanceof Error ? e.message : String(e); } };

  ok("one month from the exam date, clamped to the month's end", C.validUntil("2026-12-09") === "2027-01-09" && C.validUntil("2026-01-31") === "2026-02-28" && C.validUntil("2026-11-30") === "2026-12-30");
  ok("Thai digits for the form", C.thaiDigits("ว.12345 · 2569") === "ว.๑๒๓๔๕ · ๒๕๖๙" && C.longThaiDate("2026-12-09") === "9 ธันวาคม 2569");
  ok("status: valid, expired the day after the validity ends, voided", C.certStatus({ exam_date: "2026-12-09", voided_at: null }, "2027-01-09") === "valid" && C.certStatus({ exam_date: "2026-12-09", voided_at: null }, "2027-01-10") === "expired" && C.certStatus({ exam_date: "2026-12-09", voided_at: "x" }, "2026-12-10") === "voided");

  const mk = (u: string, role: string, extra: Record<string, unknown> = {}) => {
    const cols = ["username", "password_hash", "display_name", "role", "status", "pin_hash", ...Object.keys(extra)];
    return Number(db.prepare(`INSERT INTO users (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(u, "x", u, role, "active", bcrypt.hashSync("1234", 4), ...Object.values(extra)).lastInsertRowid);
  };
  const doctor = mk("หมอภูธิทัต", "admin", { clinical_role: "doctor", license_no: "ว.12345", title_prefix: "นพ.", job_title: "แพทย์ผู้ตรวจ" });
  const nolic = mk("nolicense", "admin", { clinical_role: "doctor" });
  const nurse = mk("nurse", "admin", { clinical_role: "nurse", license_no: "พ.1" });
  const owner = mk("owner", "super_admin");
  const somsri = mk("สมศรี", "staff", { title_prefix: "นางสาว", dob: "1999-12-10" });
  const somchai = mk("สมชาย", "staff", { title_prefix: "นาย", dob: "1990-01-01" });
  const nodob = mk("nodob", "staff");
  const nama = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('nama','NAMA')").run().lastInsertRowid);
  db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?,?)").run(somsri, nama);

  ok("only a doctor with a licence number may issue", C.isDoctorIssuer(doctor) && !C.isDoctorIssuer(nolic) && !C.isDoctorIssuer(nurse) && !C.isDoctorIssuer(owner));
  ok("the doctor's printed name follows the title (นายแพทย์ / แพทย์หญิง)", C.doctorInfo(doctor)?.name === "นายแพทย์ หมอภูธิทัต" && (db.prepare("UPDATE users SET title_prefix = 'พญ.' WHERE id = ?").run(doctor), C.doctorInfo(doctor)?.name === "แพทย์หญิง หมอภูธิทัต") && (db.prepare("UPDATE users SET title_prefix = 'นพ.' WHERE id = ?").run(doctor), true));

  ok("the facility needs an address before anything is issued (the stamp carries it)", (() => { M.saveSignature(doctor, SIG); return err(() => C.issueCerts({ doctorId: doctor, pin: "1234", userIds: [somsri], examDate: "2026-12-09" })); })() === "no_facility");
  db.prepare("UPDATE health_facilities SET address = '123 หมู่ 4 ต.บ่อวิน อ.ศรีราชา จ.ชลบุรี 20230' WHERE is_default = 1").run();
  const today = C.bkkToday();
  const base = { doctorId: doctor, pin: "1234", userIds: [somsri], examDate: today };
  db.prepare("DELETE FROM user_signatures WHERE user_id = ?").run(doctor);
  ok("a doctor without a saved signature cannot issue", err(() => C.issueCerts(base)) === "no_signature");
  M.saveSignature(doctor, SIG);
  ok("the PIN is checked", err(() => C.issueCerts({ ...base, pin: "9999" })) === "wrong_pin");
  ok("nobody picked, or a future / invalid exam date, is refused", err(() => C.issueCerts({ ...base, userIds: [] })) === "no_people" && err(() => C.issueCerts({ ...base, examDate: "2999-01-01" })) === "invalid" && err(() => C.issueCerts({ ...base, examDate: "2026-02-30" })) === "invalid");
  ok("a non-doctor cannot issue", err(() => C.issueCerts({ ...base, doctorId: nurse })) === "not_doctor");

  const ids = C.issueCerts({ ...base, userIds: [somsri, somchai, nodob], examDate: "2026-12-09" });
  ok("one certificate per person", ids.length === 3 && C.listCertsOf(somsri).length === 1);
  const c = C.getCert(ids[0])!;
  ok("everything printed is copied into the row (person with title, doctor, licence, facility, signature)", c.person_name === "นางสาวสมศรี" && c.doctor_name === "นายแพทย์ หมอภูธิทัต" && c.doctor_license === "ว.12345" && c.facility_name.length > 2 && c.signature_png === SIG && c.opinion === C.DEFAULT_OPINION && c.other_disease === "ไม่พบ");
  ok("the age is worked out on the exam date; unknown birth date leaves it empty", c.person_age === 26 && C.getCert(ids[1])!.person_age === 36 && C.getCert(ids[2])!.person_age === null);
  db.prepare("UPDATE users SET display_name = 'เปลี่ยนชื่อ' WHERE id = ?").run(doctor);
  ok("a later change of the doctor's name does not alter an issued certificate", C.getCert(ids[0])!.doctor_name === "นายแพทย์ หมอภูธิทัต");

  ok("only the owner of a certificate, doctors and the system owner may open it", C.canViewCert({ id: somsri, role: "staff" }, c) && !C.canViewCert({ id: somchai, role: "staff" }, c) && C.canViewCert({ id: doctor, role: "admin" }, c) && C.canViewCert({ id: owner, role: "super_admin" }, c) && !C.canViewCert({ id: nurse, role: "admin" }, c));

  const pdf = await generateFoodCertPdf(c);
  ok("the certificate renders as a PDF", pdf.subarray(0, 5).toString() === "%PDF-" && pdf.length > 20_000);

  ok("voiding needs a doctor and a reason; the status follows", err(() => C.voidCert(ids[0], nurse, "x")) === "not_doctor" && err(() => C.voidCert(ids[0], doctor, " ")) === "invalid" && (C.voidCert(ids[0], doctor, "ออกผิดคน"), C.certStatus(C.getCert(ids[0])!) === "voided"));
  ok("staff to pick from lists active employees with branches and their last valid exam", (() => { const s = C.pickableStaff().find((x) => x.id === somsri); return !!s && s.branches === "NAMA" && s.lastExam === null; })());

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall food certificate checks passed");
})();
