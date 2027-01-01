import { getDb, logPersonaAction } from "./db";
import { getEligibleLeaveTypesForUser, leaveBalanceForYear } from "./leave";
import { recomputeLine } from "./payroll-compute";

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

export const REALLOC_MARK = "จัดสรรจากลาไม่รับค่าจ้างเป็น";

/** Put a reallocated leave back as unpaid leave (owner 2027-01-02): e.g. an hourly absence is deducted from the salary instead of being counted as leave.
 *  The balance of the paid type is given back (it is computed from the type), draft pay lines are refreshed. */
export function revertRealloc(leaveId: number, adminId: number): ReallocResult {
  const db = getDb();
  const r = db.prepare("SELECT id, user_id, type, date_from, date_to, days, hours, status, decision_note FROM leave_requests WHERE id = ?").get(leaveId) as (Row & { decision_note: string | null }) | undefined;
  if (!r) throw new ReallocError("not_found", "ไม่พบใบลา");
  if (r.status !== "approved") throw new ReallocError("bad_status", "ย้อนกลับได้เฉพาะใบลาที่อนุมัติแล้ว");
  if (r.type === "unpaid" || !(r.decision_note ?? "").includes(REALLOC_MARK)) throw new ReallocError("not_unpaid", "ย้อนกลับได้เฉพาะใบลาที่เคยจัดสรรมาจากลาไม่รับค่าจ้าง");
  if (db.prepare("SELECT 1 FROM payroll_periods WHERE status = 'finalized' AND NOT (period_end < ? OR period_start > ?)").get(r.date_from, r.date_to))
    throw new ReallocError("period_finalized", "งวดเงินเดือนของวันลานี้ปิดแล้ว แก้ไขไม่ได้");
  const fromLabel = leaveTypeLabel(r.type);
  const text = `ย้อนกลับเป็นลาไม่รับค่าจ้าง (หักเงินเดือน ไม่นับสิทธิ์ลา)`;
  const lineOf = (periodId: number) => (db.prepare("SELECT unpaid_leave_deduction AS d FROM payroll_lines WHERE period_id = ? AND user_id = ?").get(periodId, r.user_id) as { d: number } | undefined)?.d ?? null;
  const periods = (db.prepare("SELECT id, period_start, period_end FROM payroll_periods WHERE status = 'draft' AND NOT (period_end < ? OR period_start > ?)").all(r.date_from, r.date_to) as Array<{ id: number; period_start: string; period_end: string }>)
    .filter((pp) => lineOf(pp.id) != null);
  const before = new Map(periods.map((pp) => [pp.id, lineOf(pp.id) ?? 0] as const));
  db.transaction(() => {
    db.prepare("UPDATE leave_requests SET type = 'unpaid', decision_note = CASE WHEN COALESCE(decision_note, '') = '' THEN ? ELSE decision_note || ' | ' || ? END WHERE id = ?").run(text, text, leaveId);
    logPersonaAction(adminId, "leave.realloc_revert", leaveId);
    for (const pp of periods) {
      const from = r.date_from < pp.period_start ? pp.period_start : r.date_from, to = r.date_to > pp.period_end ? pp.period_end : r.date_to;
      const span = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;
      const inPeriod = r.days ? r.days * (Math.max(0, span(from, to)) / Math.max(1, span(r.date_from, r.date_to))) : Math.max(0, span(from, to));
      db.prepare("UPDATE payroll_lines SET leave_days = MAX(0, leave_days - ?) WHERE period_id = ? AND user_id = ?").run(inPeriod, pp.id, r.user_id);
    }
  })();
  let added = 0;
  for (const pp of periods) { recomputeLine(db, pp.id, r.user_id); added += round2((lineOf(pp.id) ?? 0) - (before.get(pp.id) ?? 0)); }
  return { fromLabel, toLabel: "ลาไม่รับค่าจ้าง", days: round2(requestDays(r)), recomputedPeriods: periods.map((pp) => pp.id), deductionRestored: -round2(added) };
}

/** A one-day leave that was really only some hours (owner 2027-01-02: "น้องลาสองชั่วโมง"): set the hours, so the balance and, for unpaid leave, the
 *  deduction follow the real time (days = hours / 8). Approved leave of one day only; draft pay lines are refreshed. */
export function setLeaveHours(leaveId: number, hours: number, adminId: number): { days: number; hours: number; recomputedPeriods: number[] } {
  const db = getDb();
  const r = db.prepare("SELECT id, user_id, type, date_from, date_to, days, hours, status FROM leave_requests WHERE id = ?").get(leaveId) as Row | undefined;
  if (!r) throw new ReallocError("not_found", "ไม่พบใบลา");
  if (r.status !== "approved") throw new ReallocError("bad_status", "แก้ได้เฉพาะใบลาที่อนุมัติแล้ว");
  if (r.date_from !== r.date_to) throw new ReallocError("bad_type", "แก้เป็นชั่วโมงได้เฉพาะใบลาวันเดียว");
  if (!Number.isFinite(hours) || hours <= 0 || hours > 8) throw new ReallocError("bad_type", "จำนวนชั่วโมงต้องมากกว่า 0 และไม่เกิน 8");
  if (db.prepare("SELECT 1 FROM payroll_periods WHERE status = 'finalized' AND NOT (period_end < ? OR period_start > ?)").get(r.date_from, r.date_to))
    throw new ReallocError("period_finalized", "งวดเงินเดือนของวันลานี้ปิดแล้ว แก้ไขไม่ได้");
  const oldDays = requestDays(r), newDays = round2(hours / 8);
  const periods = (db.prepare("SELECT id FROM payroll_periods WHERE status = 'draft' AND NOT (period_end < ? OR period_start > ?)").all(r.date_from, r.date_to) as Array<{ id: number }>)
    .filter((pp) => db.prepare("SELECT 1 FROM payroll_lines WHERE period_id = ? AND user_id = ?").get(pp.id, r.user_id));
  const text = `แก้เป็นลา ${hours} ชั่วโมง (จากเดิม ${round2(oldDays * 8)} ชั่วโมง)`;
  db.transaction(() => {
    db.prepare("UPDATE leave_requests SET hours = ?, days = ?, decision_note = CASE WHEN COALESCE(decision_note, '') = '' THEN ? ELSE decision_note || ' | ' || ? END WHERE id = ?").run(hours, newDays, text, text, leaveId);
    logPersonaAction(adminId, "leave.set_hours", leaveId);
    // paid leave days are kept on the line (display count); unpaid leave is recomputed from the requests
    if (r.type !== "unpaid") for (const pp of periods) db.prepare("UPDATE payroll_lines SET leave_days = MAX(0, leave_days + ?) WHERE period_id = ? AND user_id = ?").run(newDays - oldDays, pp.id, r.user_id);
  })();
  for (const pp of periods) recomputeLine(db, pp.id, r.user_id);
  return { days: newDays, hours, recomputedPeriods: periods.map((pp) => pp.id) };
}

/** After an approved leave was cancelled: draft pay lines that cover it give back the paid-leave day count and are recomputed (unpaid leave is recomputed from the requests). */
export function refreshAfterLeaveCancel(leaveId: number): number[] {
  const db = getDb();
  const r = db.prepare("SELECT id, user_id, type, date_from, date_to, days, hours, status FROM leave_requests WHERE id = ?").get(leaveId) as Row | undefined;
  if (!r) return [];
  const periods = (db.prepare("SELECT id, period_start, period_end FROM payroll_periods WHERE status = 'draft' AND NOT (period_end < ? OR period_start > ?)").all(r.date_from, r.date_to) as Array<{ id: number; period_start: string; period_end: string }>)
    .filter((pp) => db.prepare("SELECT 1 FROM payroll_lines WHERE period_id = ? AND user_id = ?").get(pp.id, r.user_id));
  const span = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;
  for (const pp of periods) {
    if (r.type !== "unpaid") {
      const from = r.date_from < pp.period_start ? pp.period_start : r.date_from, to = r.date_to > pp.period_end ? pp.period_end : r.date_to;
      const inPeriod = r.days ? r.days * (Math.max(0, span(from, to)) / Math.max(1, span(r.date_from, r.date_to))) : Math.max(0, span(from, to));
      db.prepare("UPDATE payroll_lines SET leave_days = MAX(0, leave_days - ?) WHERE period_id = ? AND user_id = ?").run(inPeriod, pp.id, r.user_id);
    }
    recomputeLine(db, pp.id, r.user_id);
  }
  return periods.map((pp) => pp.id);
}

export type ReallocResult = { fromLabel: string; toLabel: string; days: number; recomputedPeriods: number[]; deductionRestored: number };

export function reallocateUnpaid(leaveId: number, newType: string, adminId: number, note: string, opts: { pending?: boolean } = {}): ReallocResult {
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
  const text = `${REALLOC_MARK}${opt.label}${note.trim() ? ` · ${note.trim().slice(0, 200)}` : ""}`;
  const lineBefore = (periodId: number) => (db.prepare("SELECT unpaid_leave_deduction AS d FROM payroll_lines WHERE period_id = ? AND user_id = ?").get(periodId, r.user_id) as { d: number } | undefined)?.d ?? null;
  // draft pay periods that cover the leave AND already hold a line of this person — refreshed right after the change
  const periods = (db.prepare("SELECT id, period_start, period_end FROM payroll_periods WHERE status = 'draft' AND NOT (period_end < ? OR period_start > ?)").all(r.date_from, r.date_to) as Array<{ id: number; period_start: string; period_end: string }>)
    .filter((pp) => lineBefore(pp.id) != null);
  const before = new Map(periods.map((pp) => [pp.id, lineBefore(pp.id) ?? 0] as const));
  db.transaction(() => {
    db.prepare("UPDATE leave_requests SET type = ?, decision_note = CASE WHEN COALESCE(decision_note, '') = '' THEN ? ELSE decision_note || ' | ' || ? END WHERE id = ?").run(newType, text, text, leaveId);
    logPersonaAction(adminId, "leave.reallocate", leaveId);
    // the day is now a paid leave day on those lines (display count); the money is recomputed just below
    for (const pp of periods) {
      const from = r.date_from < pp.period_start ? pp.period_start : r.date_from, to = r.date_to > pp.period_end ? pp.period_end : r.date_to;
      const span = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;
      const inPeriod = r.days ? r.days * (Math.max(0, span(from, to)) / Math.max(1, span(r.date_from, r.date_to))) : Math.max(0, span(from, to));
      db.prepare("UPDATE payroll_lines SET leave_days = leave_days + ? WHERE period_id = ? AND user_id = ?").run(inPeriod, pp.id, r.user_id);
    }
  })();
  let restored = 0;
  for (const pp of periods) {
    recomputeLine(db, pp.id, r.user_id);
    restored += round2((before.get(pp.id) ?? 0) - (lineBefore(pp.id) ?? 0));
  }
  return { fromLabel: "ลาไม่รับค่าจ้าง", toLabel: opt.label, days: round2(days), recomputedPeriods: periods.map((pp) => pp.id), deductionRestored: round2(restored) };
}
