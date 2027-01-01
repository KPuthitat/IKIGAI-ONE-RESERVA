// ประวัติการปรับเงินเดือน (owner 2026-12-04): who earned what, from when. Record only — payroll reads the current users.* value as before.

import { getDb } from "./db";
import { recomputeLine } from "./payroll-compute";

export type SalaryKind = "monthly" | "hourly";
export type SalaryChange = {
  id: number; userId: number; kind: SalaryKind; oldAmount: number | null; newAmount: number; effectiveDate: string; reason: string | null;
  source: "edit" | "manual"; recordedByName: string | null; recordedAt: string; changePct: number | null;
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const todayBkk = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

export class SalaryHistoryError extends Error {
  constructor(public code: "invalid_date" | "invalid_amount" | "not_found" | "no_change" | "not_latest") { super(code); }
}
export const SALARY_HISTORY_ERROR_TH: Record<SalaryHistoryError["code"], string> = {
  invalid_date: "วันที่มีผลไม่ถูกต้อง หรือเป็นวันในอนาคต", not_latest: "ใช้ได้เฉพาะรายการล่าสุดของประเภทนี้เท่านั้น (รายการเก่ากว่าจะทำให้ค่าย้อนกลับ)", invalid_amount: "จำนวนเงินไม่ถูกต้อง", not_found: "ไม่พบพนักงาน", no_change: "จำนวนเงินใหม่เท่ากับเดิม ไม่ต้องบันทึกการปรับ"
};

type Row = { id: number; user_id: number; kind: SalaryKind; old_amount: number | null; new_amount: number; effective_date: string; reason: string | null; source: "edit" | "manual"; by_name: string | null; recorded_at: string };

/** Newest effective date first (then newest record). */
export function listSalaryHistory(userId: number): SalaryChange[] {
  return (getDb().prepare(`
    SELECT h.id, h.user_id, h.kind, h.old_amount, h.new_amount, h.effective_date, h.reason, h.source, h.recorded_at,
           (SELECT TRIM(COALESCE(title_prefix,'') || ' ' || display_name) FROM users WHERE id = h.recorded_by) AS by_name
      FROM salary_history h WHERE h.user_id = ? ORDER BY h.effective_date DESC, h.id DESC`).all(userId) as Row[]).map((r) => ({
    id: r.id, userId: r.user_id, kind: r.kind, oldAmount: r.old_amount, newAmount: r.new_amount, effectiveDate: r.effective_date, reason: r.reason, source: r.source,
    recordedByName: r.by_name, recordedAt: r.recorded_at,
    changePct: r.old_amount != null && r.old_amount > 0 ? round2(((r.new_amount - r.old_amount) / r.old_amount) * 100) : null
  }));
}

/** Called by the employee editor when the pay rate was changed there. Same amounts → nothing is recorded. Returns the new row id (or null). */
export function recordSalaryChange(args: { userId: number; kind: SalaryKind; oldAmount: number | null; newAmount: number | null; effectiveDate?: string | null; reason?: string | null; byUserId: number }): number | null {
  if (args.newAmount == null) return null;                                  // clearing a rate is not a salary adjustment
  const nu = round2(args.newAmount), old = args.oldAmount == null ? null : round2(args.oldAmount);
  if (old === nu) return null;
  const date = args.effectiveDate && YMD.test(args.effectiveDate) ? args.effectiveDate : todayBkk();
  return Number(getDb().prepare("INSERT INTO salary_history (user_id, kind, old_amount, new_amount, effective_date, reason, source, recorded_by) VALUES (?,?,?,?,?,?, 'edit', ?)")
    .run(args.userId, args.kind, old, nu, date, args.reason?.trim().slice(0, 300) || null, args.byUserId).lastInsertRowid);
}

/** A past adjustment typed in by hand (history only — the current salary is not touched). */
export function addManualSalaryChange(args: { userId: number; kind: SalaryKind; oldAmount: number | null; newAmount: number; effectiveDate: string; reason?: string | null; byUserId: number }): number {
  const db = getDb();
  if (!db.prepare("SELECT 1 FROM users WHERE id = ?").get(args.userId)) throw new SalaryHistoryError("not_found");
  if (!YMD.test(args.effectiveDate) || Number.isNaN(Date.parse(`${args.effectiveDate}T00:00:00Z`))) throw new SalaryHistoryError("invalid_date");
  if (!Number.isFinite(args.newAmount) || args.newAmount <= 0 || args.newAmount > 10_000_000 || (args.oldAmount != null && (!Number.isFinite(args.oldAmount) || args.oldAmount < 0))) throw new SalaryHistoryError("invalid_amount");
  if (args.oldAmount != null && round2(args.oldAmount) === round2(args.newAmount)) throw new SalaryHistoryError("no_change");
  return Number(db.prepare("INSERT INTO salary_history (user_id, kind, old_amount, new_amount, effective_date, reason, source, recorded_by) VALUES (?,?,?,?,?,?, 'manual', ?)")
    .run(args.userId, args.kind, args.oldAmount == null ? null : round2(args.oldAmount), round2(args.newAmount), args.effectiveDate, args.reason?.trim().slice(0, 300) || null, args.byUserId).lastInsertRowid);
}

export function deleteSalaryChange(id: number, userId: number): boolean {
  return getDb().prepare("DELETE FROM salary_history WHERE id = ? AND user_id = ? AND source = 'manual'").run(id, userId).changes > 0;
}

/** Make a recorded adjustment the person's CURRENT pay rate (owner 2027-01-02: the history showed 12,000 → 13,500 from 1 Dec but the salary box and the December pay still used the old rate).
 *  Only the newest record of its kind may be applied (an older one would roll the pay back). The draft pay lines that end on/after the effective date are recomputed at once;
 *  finalized periods are never touched. Returns the periods that were refreshed. */
export function applySalaryChange(rowId: number, userId: number): { amount: number; kind: SalaryKind; recomputedPeriods: number[] } {
  const db = getDb();
  const r = db.prepare("SELECT id, kind, new_amount, effective_date FROM salary_history WHERE id = ? AND user_id = ?").get(rowId, userId) as { id: number; kind: SalaryKind; new_amount: number; effective_date: string } | undefined;
  if (!r) throw new SalaryHistoryError("not_found");
  const newest = db.prepare("SELECT id FROM salary_history WHERE user_id = ? AND kind = ? ORDER BY effective_date DESC, id DESC LIMIT 1").get(userId, r.kind) as { id: number };
  if (newest.id !== r.id) throw new SalaryHistoryError("not_latest");
  if (r.effective_date > todayBkk()) throw new SalaryHistoryError("invalid_date");   // a future adjustment is applied on its day
  const col = r.kind === "monthly" ? "monthly_salary" : "hourly_rate";
  const periods = (db.prepare("SELECT id FROM payroll_periods WHERE status = 'draft' AND period_end >= ?").all(r.effective_date) as Array<{ id: number }>)
    .filter((pp) => db.prepare("SELECT 1 FROM payroll_lines WHERE period_id = ? AND user_id = ?").get(pp.id, userId));
  db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).run(r.new_amount, userId);
  for (const pp of periods) recomputeLine(db, pp.id, userId);
  return { amount: r.new_amount, kind: r.kind, recomputedPeriods: periods.map((pp) => pp.id) };
}
