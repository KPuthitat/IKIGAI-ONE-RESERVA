// Monthly purchase quota building blocks (owner 2026-12-05).
//
//   forecast  = average daily sales since the 1st × selling days of the whole month
//   quota     = forecast × (COG% + reserve%)           — the reserve is x% of the forecast
//   remaining = quota − PRs keyed this month − confirmed GD bills not already inside a PR
//
// Selling days = calendar days minus the weekly closed weekdays and the dates ticked as closed for that month.
// Only imports db, so accounta-db can use it without an import cycle.

import { getDb } from "./db";

const round2 = (n: number) => Math.round(n * 100) / 100;

export function daysInMonthOf(ym: string): number {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** All selling dates (YYYY-MM-DD) of a month. */
export function sellingDatesOf(ym: string, closedWeekdays: number[], closedDates: Iterable<string>): string[] {
  const closed = new Set(closedDates);
  const wk = new Set(closedWeekdays);
  const out: string[] = [];
  const n = daysInMonthOf(ym);
  for (let d = 1; d <= n; d++) {
    const iso = `${ym}-${String(d).padStart(2, "0")}`;
    if (closed.has(iso)) continue;
    if (wk.has(new Date(`${iso}T00:00:00Z`).getUTCDay())) continue;
    out.push(iso);
  }
  return out;
}

export type RunRateForecast = {
  sellingDaysTotal: number;       // วันขายทั้งเดือน
  elapsedSellingDays: number;     // วันขายตั้งแต่ต้นเดือนถึงวันนี้
  avgDaily: number | null;        // ยอดขายเฉลี่ยต่อวันขาย (null = ยังไม่มียอด)
  forecast: number | null;        // avgDaily × sellingDaysTotal
};

/** Pure: run-rate forecast. Needs sales so far (through `date`, inclusive) and at least one elapsed selling day. */
export function computeRunRateForecast(
  date: string, salesToDate: number, closedWeekdays: number[], closedDates: Iterable<string>
): RunRateForecast {
  const ym = date.slice(0, 7);
  const dates = sellingDatesOf(ym, closedWeekdays, closedDates);
  const elapsed = dates.filter((d) => d <= date).length;
  if (!(salesToDate > 0) || elapsed === 0) return { sellingDaysTotal: dates.length, elapsedSellingDays: elapsed, avgDaily: null, forecast: null };
  const avg = salesToDate / elapsed;
  return { sellingDaysTotal: dates.length, elapsedSellingDays: elapsed, avgDaily: round2(avg), forecast: round2(avg * dates.length) };
}

export function listClosedDates(branchId: number, ym: string): string[] {
  return (getDb().prepare("SELECT date FROM branch_closed_dates WHERE branch_id = ? AND substr(date,1,7) = ? ORDER BY date").all(branchId, ym) as Array<{ date: string }>).map((r) => r.date);
}

/** Replace the closed dates of one month (only dates inside that month are kept). */
export function setClosedDates(branchId: number, ym: string, dates: string[], userId: number | null): string[] {
  const db = getDb();
  const clean = [...new Set(dates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d.slice(0, 7) === ym))].sort();
  db.transaction(() => {
    db.prepare("DELETE FROM branch_closed_dates WHERE branch_id = ? AND substr(date,1,7) = ?").run(branchId, ym);
    const ins = db.prepare("INSERT INTO branch_closed_dates (branch_id, date, created_by) VALUES (?,?,?)");
    for (const d of clean) ins.run(branchId, d, userId);
  })();
  return clean;
}

export function closedWeekdaysOf(branchId: number): number[] {
  const r = getDb().prepare("SELECT closed_weekdays FROM branches WHERE id = ?").get(branchId) as { closed_weekdays: string | null } | undefined;
  try { const a = JSON.parse(r?.closed_weekdays ?? "[]"); return Array.isArray(a) ? a.filter((x) => Number.isInteger(x) && x >= 0 && x <= 6) : []; } catch { return []; }
}

/** PR statuses that no longer hold money. */
const RELEASED = ["rejected", "cancelled"];

export type PrCommitment = { total: number; count: number };

/** PRs keyed in `ym` for the material category, deducted from the quota as soon as they exist (owner 2026-12-05).
 *  A PR whose PO already has linked bills counts at the bills' real total instead of its estimate. */
export function prCommitments(branchId: number, ym: string, category: string): PrCommitment {
  const rows = getDb().prepare(
    `SELECT pr.id, pr.total,
            (SELECT COALESCE(SUM(e.amount_total), 0)
               FROM purchase_orders po
               JOIN purchase_order_bills pb ON pb.po_id = po.id
               JOIN accounta_expenses e ON e.id = pb.expense_id
              WHERE po.pr_id = pr.id) AS billed
       FROM purchase_requests pr
      WHERE pr.branch_id = ? AND pr.category = ? AND pr.status NOT IN (${RELEASED.map(() => "?").join(",")})
        AND substr(pr.created_at, 1, 7) = ?`
  ).all(branchId, category, ...RELEASED, ym) as Array<{ id: number; total: number; billed: number }>;
  let total = 0;
  for (const r of rows) total += r.billed > 0 ? r.billed : r.total;
  return { total: round2(total), count: rows.length };
}

/** Confirmed bills of the material category in `ym` that are NOT already inside a live PR of that category (such a bill is counted through its PR). */
export function unlinkedBillsSpent(branchId: number, ym: string, category: string): number {
  const r = getDb().prepare(
    `SELECT COALESCE(SUM(amount_total), 0) AS s FROM accounta_expenses
      WHERE review_status = 'confirmed' AND branch_id = ? AND substr(bill_date,1,7) = ? AND category = ?
        AND id NOT IN (SELECT pb.expense_id FROM purchase_order_bills pb
                         JOIN purchase_orders po ON po.id = pb.po_id
                         JOIN purchase_requests pr ON pr.id = po.pr_id
                        WHERE pr.category = ? AND pr.status NOT IN (${RELEASED.map(() => "?").join(",")}))`
  ).get(branchId, ym, category, category, ...RELEASED) as { s: number };
  return round2(r.s);
}
