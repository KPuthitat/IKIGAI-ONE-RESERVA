import { getDb } from "./db";
import { getAllLeaveTypes, getEffectiveQuotaDays, getLeaveHoursUsedThisYear } from "./leave";
import type { LeaveType } from "./leave-types";

// Year-end choice for unused leave (owner 2027-01-02). At the new year a person decides what to do with the days left of LAST year, per leave type the
// owner opens (annual, holiday): carry them over (they join this year's quota once approved) or take them as money; a manager approves. Round 1 records the
// choice, the amount and whether it was paid — the amount is NOT yet inside the payroll run: the admin pays it and marks it paid.

export const YEAREND_TYPES = ["annual", "holiday"] as const;
export type YearEndType = (typeof YEAREND_TYPES)[number];
export const TYPE_LABEL: Record<YearEndType, string> = { annual: "ลาพักร้อน", holiday: "วันหยุดประเพณีสะสม" };
export class YearEndError extends Error { constructor(public code: "not_open" | "deadline" | "bad_days" | "over_limit" | "nothing_left" | "duplicate" | "not_found" | "bad_status" | "forbidden" | "no_rate" | "bad_type", message: string) { super(message); } }
const round2 = (n: number) => Math.round(n * 100) / 100;
const bkkToday = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

export type Rule = { leaveType: YearEndType; carryEnabled: boolean; maxCarryDays: number; cashEnabled: boolean; maxCashDays: number; deadline: string | null };
export function listRules(): Rule[] {
  const rows = getDb().prepare("SELECT * FROM leave_yearend_rules").all() as Array<{ leave_type: string; carry_enabled: number; max_carry_days: number; cash_enabled: number; max_cash_days: number; deadline: string | null }>;
  return YEAREND_TYPES.map((t) => { const r = rows.find((x) => x.leave_type === t); return { leaveType: t, carryEnabled: r?.carry_enabled === 1, maxCarryDays: r?.max_carry_days ?? 0, cashEnabled: r?.cash_enabled === 1, maxCashDays: r?.max_cash_days ?? 0, deadline: r?.deadline ?? null }; });
}
export function saveRule(r: Rule, userId: number): void {
  if (!YEAREND_TYPES.includes(r.leaveType)) throw new YearEndError("bad_type", "ประเภทการลาไม่ถูกต้อง");
  if (!(r.maxCarryDays >= 0 && r.maxCarryDays <= 365 && r.maxCashDays >= 0 && r.maxCashDays <= 365)) throw new YearEndError("bad_days", "จำนวนวันไม่ถูกต้อง");
  if (r.deadline && !/^\d{4}-\d{2}-\d{2}$/.test(r.deadline)) throw new YearEndError("bad_days", "วันที่หมดเขตไม่ถูกต้อง");
  getDb().prepare(`INSERT INTO leave_yearend_rules (leave_type, carry_enabled, max_carry_days, cash_enabled, max_cash_days, deadline, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(leave_type) DO UPDATE SET carry_enabled = excluded.carry_enabled, max_carry_days = excluded.max_carry_days, cash_enabled = excluded.cash_enabled, max_cash_days = excluded.max_cash_days, deadline = excluded.deadline, updated_by = excluded.updated_by, updated_at = datetime('now')`)
    .run(r.leaveType, r.carryEnabled ? 1 : 0, round2(r.maxCarryDays), r.cashEnabled ? 1 : 0, round2(r.maxCashDays), r.deadline || null, userId);
}

/** Days of `year` still unused before any year-end choice (pending and approved choices are excluded from "used", so the person decides from the true remainder). */
export function daysLeftOf(userId: number, type: YearEndType, year: number): number {
  const lt = getAllLeaveTypes().find((t) => t.code === type);
  if (!lt) return 0;
  const nowYear = Number(bkkToday().slice(0, 4));
  const quota = getEffectiveQuotaDays(userId, lt, { year, asOf: year < nowYear ? `${year}-12-31` : bkkToday() });
  if (quota == null) return 0;
  return Math.max(0, round2(quota - getLeaveHoursUsedThisYear(userId, type as LeaveType, String(year), { excludeYearEnd: true }) / 8));
}

export type Choice = { id: number; userId: number; name: string; leaveType: YearEndType; fromYear: number; carryDays: number; cashDays: number; status: "pending" | "approved" | "rejected" | "cancelled"; requestedAt: string; decidedByName: string | null; decisionNote: string; rate: number | null; cashAmount: number | null; paidAt: string | null };
const SEL = `SELECT c.*, COALESCE(u.title_prefix,'') || u.display_name AS name, d.display_name AS dname FROM leave_yearend_choices c JOIN users u ON u.id = c.user_id LEFT JOIN users d ON d.id = c.decided_by`;
type Row = { id: number; user_id: number; name: string; leave_type: YearEndType; from_year: number; carry_days: number; cash_days: number; status: Choice["status"]; requested_at: string; dname: string | null; decision_note: string; rate_per_day: number | null; cash_amount: number | null; paid_at: string | null };
const toChoice = (r: Row): Choice => ({ id: r.id, userId: r.user_id, name: r.name, leaveType: r.leave_type, fromYear: r.from_year, carryDays: r.carry_days, cashDays: r.cash_days, status: r.status, requestedAt: r.requested_at, decidedByName: r.dname, decisionNote: r.decision_note, rate: r.rate_per_day, cashAmount: r.cash_amount, paidAt: r.paid_at });
export const listMine = (userId: number): Choice[] => (getDb().prepare(`${SEL} WHERE c.user_id = ? ORDER BY c.id DESC`).all(userId) as Row[]).map(toChoice);
export const listAll = (fromYear: number): Choice[] => (getDb().prepare(`${SEL} WHERE c.from_year = ? ORDER BY CASE c.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, c.id DESC`).all(fromYear) as Row[]).map(toChoice);

export type MyOffer = { leaveType: YearEndType; fromYear: number; daysLeft: number; rule: Rule; open: boolean; choice: Choice | null };
/** What a person can decide now: last year's unused days of each type the owner opened, within its deadline. */
export function myOffers(userId: number, today = bkkToday()): MyOffer[] {
  const fromYear = Number(today.slice(0, 4)) - 1;
  const mine = listMine(userId).filter((c) => c.fromYear === fromYear && (c.status === "pending" || c.status === "approved"));
  return listRules().filter((r) => r.carryEnabled || r.cashEnabled).map((rule) => {
    const choice = mine.find((c) => c.leaveType === rule.leaveType) ?? null;
    const daysLeft = choice ? round2(daysLeftOf(userId, rule.leaveType, fromYear)) : daysLeftOf(userId, rule.leaveType, fromYear);
    return { leaveType: rule.leaveType, fromYear, daysLeft, rule, open: !choice && daysLeft > 0 && (!rule.deadline || today <= rule.deadline), choice };
  });
}

export function requestChoice(userId: number, type: YearEndType, carryDays: number, cashDays: number, today = bkkToday()): number {
  const rule = listRules().find((r) => r.leaveType === type);
  if (!rule || !(rule.carryEnabled || rule.cashEnabled)) throw new YearEndError("not_open", "ประเภทนี้ยังไม่เปิดให้เลือก");
  if (rule.deadline && today > rule.deadline) throw new YearEndError("deadline", "พ้นกำหนดการเลือกแล้ว");
  const fromYear = Number(today.slice(0, 4)) - 1;
  const half = (n: number) => Number.isFinite(n) && n >= 0 && Math.abs(n * 2 - Math.round(n * 2)) < 1e-9;
  if (!half(carryDays) || !half(cashDays) || carryDays + cashDays <= 0) throw new YearEndError("bad_days", "ระบุจำนวนวันเป็นทวีคูณของ 0.5 และมากกว่า 0");
  if (carryDays > 0 && !rule.carryEnabled) throw new YearEndError("not_open", "ประเภทนี้ไม่เปิดให้สะสม");
  if (cashDays > 0 && !rule.cashEnabled) throw new YearEndError("not_open", "ประเภทนี้ไม่เปิดให้รับเป็นเงิน");
  if ((rule.maxCarryDays > 0 && carryDays > rule.maxCarryDays) || (rule.maxCashDays > 0 && cashDays > rule.maxCashDays)) throw new YearEndError("over_limit", "เกินจำนวนวันสูงสุดที่บริษัทกำหนด");
  const left = daysLeftOf(userId, type, fromYear);
  if (left <= 0) throw new YearEndError("nothing_left", "ไม่มีวันคงเหลือของปีที่ผ่านมา");
  if (carryDays + cashDays > left + 1e-9) throw new YearEndError("over_limit", `เลือกได้ไม่เกินวันคงเหลือ ${left} วัน`);
  if (getDb().prepare("SELECT 1 FROM leave_yearend_choices WHERE user_id = ? AND leave_type = ? AND from_year = ? AND status IN ('pending','approved')").get(userId, type, fromYear)) throw new YearEndError("duplicate", "เลือกไปแล้ว");
  return Number(getDb().prepare("INSERT INTO leave_yearend_choices (user_id, leave_type, from_year, carry_days, cash_days) VALUES (?, ?, ?, ?, ?)").run(userId, type, fromYear, carryDays, cashDays).lastInsertRowid);
}
/** The person takes back a request that is still waiting. */
export function cancelChoice(id: number, userId: number): void {
  const r = getDb().prepare("SELECT user_id, status FROM leave_yearend_choices WHERE id = ?").get(id) as { user_id: number; status: string } | undefined;
  if (!r) throw new YearEndError("not_found", "ไม่พบรายการ");
  if (r.user_id !== userId) throw new YearEndError("forbidden", "ยกเลิกได้เฉพาะเจ้าของรายการ");
  if (r.status !== "pending") throw new YearEndError("bad_status", "รายการนี้ดำเนินการไปแล้ว");
  getDb().prepare("UPDATE leave_yearend_choices SET status = 'cancelled' WHERE id = ?").run(id);
}

/** Pay per day for taking leave as money: full-time monthly salary / 30, part-time hourly rate x 8 (the rate the payroll already uses). */
export function dayRateOf(userId: number): number | null {
  const u = getDb().prepare("SELECT employment_type, monthly_salary, hourly_rate FROM users WHERE id = ?").get(userId) as { employment_type: string | null; monthly_salary: number | null; hourly_rate: number | null } | undefined;
  if (!u) return null;
  if (u.employment_type === "pt") return u.hourly_rate && u.hourly_rate > 0 ? round2(u.hourly_rate * 8) : null;
  return u.monthly_salary && u.monthly_salary > 0 ? round2(u.monthly_salary / 30) : null;
}
/** A manager (not the person themself, unless the system owner) approves or rejects. Approval fixes the day rate and amount for any cash days. */
export function decide(id: number, approve: boolean, note: string, byUserId: number, isOwner = false): void {
  const db = getDb();
  const c = db.prepare("SELECT * FROM leave_yearend_choices WHERE id = ?").get(id) as { user_id: number; status: string; cash_days: number } | undefined;
  if (!c) throw new YearEndError("not_found", "ไม่พบรายการ");
  if (c.status !== "pending") throw new YearEndError("bad_status", "รายการนี้ดำเนินการไปแล้ว");
  if (c.user_id === byUserId && !isOwner) throw new YearEndError("forbidden", "อนุมัติรายการของตัวเองไม่ได้");
  if (!approve) {
    if ((note ?? "").trim().length < 3) throw new YearEndError("bad_days", "ระบุเหตุผลที่ไม่อนุมัติ");
    db.prepare("UPDATE leave_yearend_choices SET status = 'rejected', decided_by = ?, decided_at = datetime('now'), decision_note = ? WHERE id = ?").run(byUserId, note.trim().slice(0, 300), id);
    return;
  }
  let rate: number | null = null, amount: number | null = null;
  if (c.cash_days > 0) {
    rate = dayRateOf(c.user_id);
    if (rate == null) throw new YearEndError("no_rate", "ยังไม่มีเงินเดือนหรืออัตรารายชั่วโมงของพนักงานคนนี้ คำนวณเงินไม่ได้");
    amount = round2(rate * c.cash_days);
  }
  db.prepare("UPDATE leave_yearend_choices SET status = 'approved', decided_by = ?, decided_at = datetime('now'), decision_note = ?, rate_per_day = ?, cash_amount = ? WHERE id = ?").run(byUserId, (note ?? "").trim().slice(0, 300), rate, amount, id);
}
/** The admin paid the money (outside the payroll run in round 1). */
export function markPaid(id: number, byUserId: number): void {
  const r = getDb().prepare("SELECT status, cash_amount, paid_at FROM leave_yearend_choices WHERE id = ?").get(id) as { status: string; cash_amount: number | null; paid_at: string | null } | undefined;
  if (!r) throw new YearEndError("not_found", "ไม่พบรายการ");
  if (r.status !== "approved" || !(r.cash_amount && r.cash_amount > 0)) throw new YearEndError("bad_status", "รายการนี้ไม่มียอดเงินให้จ่าย");
  getDb().prepare("UPDATE leave_yearend_choices SET paid_at = datetime('now'), paid_by = ? WHERE id = ?").run(byUserId, id);
}
