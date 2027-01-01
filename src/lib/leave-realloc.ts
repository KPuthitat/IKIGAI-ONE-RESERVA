import { getDb, logPersonaAction } from "./db";
import { getEligibleLeaveTypesForUser, leaveBalanceForYear } from "./leave";

// Move an approved "unpaid leave" (ลาไม่รับค่าจ้าง) onto another leave type that still has balance (owner 2027-01-02): the person logged unpaid leave but, e.g., still has
// annual leave left — the admin allocates it to that type BEFORE the pay is run, so the day is paid instead of deducted. Whole request only; a pay period already
// finalized is not touched.

export class ReallocError extends Error { constructor(public code: "not_found" | "bad_status" | "not_unpaid" | "bad_type" | "no_balance" | "cross_year" | "period_finalized", message: string) { super(message); } }
/** Unpaid leave may only be covered by these (owner 2027-01-02: personal or annual — never sick leave). */
export const ALLOCATABLE_TYPES = ["personal", "annual"] as const;
const round2 = (n: number) => Math.round(n * 100) / 100;
const LABEL: Record<string, string> = { sick: "ลาป่วย", personal: "ลากิจ", annual: "ลาพักร้อน", holiday: "ลาวันหยุดประเพณี", pt_emergency: "ลาฉุกเฉิน", business: "ลาประชุมงาน" };
export const leaveTypeLabel = (code: string) => LABEL[code] ?? code;

type Row = { id: number; user_id: number; type: string; date_from: string; date_to: string; days: number; hours: number | null; status: string };
export const requestDays = (r: { days: number; hours: number | null; date_from: string; date_to: string }) => (r.hours != null && r.date_from === r.date_to ? r.hours / 8 : r.days);

/** Types (other than unpaid) this person may be moved onto, each with what is left of the year. Only types whose remaining balance covers the whole request. */
export function reallocOptions(userId: number, days: number, year: string): Array<{ code: string; label: string; remaining: number }> {
  const u = getDb().prepare("SELECT id, gender, employment_type FROM users WHERE id = ?").get(userId) as { id: number; gender: string | null; employment_type: string | null } | undefined;
  if (!u) return [];
  const out: Array<{ code: string; label: string; remaining: number }> = [];
  for (const t of getEligibleLeaveTypesForUser(u)) {
    if (!(ALLOCATABLE_TYPES as readonly string[]).includes(t.code)) continue;
    const b = leaveBalanceForYear(userId, t.code, year);
    if (!b || b.quota == null || b.remaining == null) continue;          // unlimited / unknown types are not a place to park unpaid days
    if (b.remaining + 0.001 >= days) out.push({ code: t.code, label: leaveTypeLabel(t.code), remaining: round2(b.remaining) });
  }
  return out;
}

export function reallocateUnpaid(leaveId: number, newType: string, adminId: number, note: string, opts: { pending?: boolean } = {}): void {
  const db = getDb();
  const r = db.prepare("SELECT id, user_id, type, date_from, date_to, days, hours, status FROM leave_requests WHERE id = ?").get(leaveId) as Row | undefined;
  if (!r) throw new ReallocError("not_found", "ไม่พบใบลา");
  if (r.status !== "approved" && !(opts.pending && r.status === "pending")) throw new ReallocError("bad_status", "จัดสรรได้เฉพาะใบลาที่อนุมัติแล้ว");
  if (r.type !== "unpaid") throw new ReallocError("not_unpaid", "จัดสรรได้เฉพาะลาไม่รับค่าจ้าง");
  if (r.date_from.slice(0, 4) !== r.date_to.slice(0, 4)) throw new ReallocError("cross_year", "ใบลาคร่อมปี ต้องแยกใบลาก่อน");
  if (db.prepare("SELECT 1 FROM payroll_periods WHERE status = 'finalized' AND NOT (period_end < ? OR period_start > ?)").get(r.date_from, r.date_to))
    throw new ReallocError("period_finalized", "งวดเงินเดือนของวันลานี้ปิดแล้ว แก้ไขไม่ได้");
  if (!(ALLOCATABLE_TYPES as readonly string[]).includes(newType)) throw new ReallocError("bad_type", "จัดสรรได้เฉพาะลากิจหรือลาพักร้อน");
  const days = requestDays(r);
  const opt = reallocOptions(r.user_id, days, r.date_from.slice(0, 4)).find((o) => o.code === newType);
  if (!opt) throw new ReallocError("no_balance", "ประเภทการลานี้ไม่มีสิทธิ์คงเหลือพอสำหรับใบลานี้");
  const text = `จัดสรรจากลาไม่รับค่าจ้างเป็น${opt.label}${note.trim() ? ` · ${note.trim().slice(0, 200)}` : ""}`;
  db.transaction(() => {
    db.prepare("UPDATE leave_requests SET type = ?, decision_note = CASE WHEN COALESCE(decision_note, '') = '' THEN ? ELSE decision_note || ' | ' || ? END WHERE id = ?").run(newType, text, text, leaveId);
    logPersonaAction(adminId, "leave.reallocate", leaveId);
  })();
}
