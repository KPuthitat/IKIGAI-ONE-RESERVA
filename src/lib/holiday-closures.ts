import { getDb } from "./db";

// Same table as the RESERVA closed dates (branch_closed_dates), so a closure here also stops bookings / forecast.
// Days a branch is closed for everyone (owner 2027-01-02). Only a day that is ALSO a non-workday public holiday uses up the traditional-holiday
// quota (1 day each); weekends and other company-given days do not. Computed live from the table — nothing is written per person.

export class ClosureError extends Error { constructor(public code: "bad_date" | "bad_branch", message: string) { super(message); } }
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const realDay = (d: string) => ISO.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

/** Holiday-quota days a person has used through branch closures in `year`: closure days of a branch they belong to, on or after their hire date, that are non-workday public holidays. */
export function closureHolidayDaysUsed(userId: number, year: string): number {
  const r = getDb().prepare(`SELECT COUNT(DISTINCT c.date) AS n
      FROM branch_closed_dates c
      JOIN user_branches ub ON ub.branch_id = c.branch_id AND ub.user_id = ?
      JOIN public_holidays h ON h.date = c.date AND h.is_workday = 0
      JOIN users u ON u.id = ?
      WHERE substr(c.date, 1, 4) = ? AND (u.hire_date IS NULL OR u.hire_date <= c.date)`).get(userId, userId, year) as { n: number };
  return r.n;
}

export type Closure = { branchId: number; branchName: string; date: string; reason: string; deductsHoliday: boolean };
export function listClosures(year: string): Closure[] {
  const rows = getDb().prepare(`SELECT c.branch_id, b.name AS branch_name, c.date, '' AS reason, (h.date IS NOT NULL) AS deducts
      FROM branch_closed_dates c JOIN branches b ON b.id = c.branch_id LEFT JOIN public_holidays h ON h.date = c.date AND h.is_workday = 0
      WHERE substr(c.date, 1, 4) = ? ORDER BY c.date, b.name COLLATE NOCASE`).all(year) as Array<{ branch_id: number; branch_name: string; date: string; reason: string; deducts: number }>;
  return rows.map((r) => ({ branchId: r.branch_id, branchName: r.branch_name, date: r.date, reason: r.reason, deductsHoliday: r.deducts === 1 }));
}
export function addClosure(branchId: number, date: string, _reason: string, userId: number): void {
  if (!realDay(date)) throw new ClosureError("bad_date", "วันที่ไม่ถูกต้อง");
  if (!getDb().prepare("SELECT 1 FROM branches WHERE id = ?").get(branchId)) throw new ClosureError("bad_branch", "ไม่พบสาขา");
  getDb().prepare("INSERT OR IGNORE INTO branch_closed_dates (branch_id, date, created_by) VALUES (?, ?, ?)").run(branchId, date, userId);
}
export function removeClosure(branchId: number, date: string): void {
  getDb().prepare("DELETE FROM branch_closed_dates WHERE branch_id = ? AND date = ?").run(branchId, date);
}
