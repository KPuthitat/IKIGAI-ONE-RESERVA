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

/** One row per (PR, category): what part of the PR's value belongs to each ACCOUNTA category (owner 2026-12-19).
 *  A PR can mix categories (COG and office supplies on one PO), so every figure that holds money against a category must read the
 *  LINES, never the PR's header category. A line's category is its own, else its stock item's current one, else the PR's.
 *  The PR total (VAT included) is shared out by line amount. A PR with no lines counts wholly under its header category.
 *  Use as a sub-select:  FROM (${PR_SHARE_SQL}) s  — columns: pr_id, branch_id, status, needed_date, created_at, category, share. */
export const PR_SHARE_SQL = `
  SELECT pr.id AS pr_id, pr.branch_id AS branch_id, pr.status AS status, pr.needed_date AS needed_date, pr.created_at AS created_at,
         COALESCE(NULLIF(TRIM(i.category), ''), NULLIF(TRIM(ii.accounta_category), ''), pr.category) AS category,
         CASE WHEN t.sum_amount > 0 THEN pr.total * i.amount / t.sum_amount ELSE 0 END AS share
    FROM purchase_requests pr
    JOIN purchase_request_items i ON i.pr_id = pr.id
    JOIN (SELECT pr_id, SUM(amount) AS sum_amount FROM purchase_request_items GROUP BY pr_id) t ON t.pr_id = pr.id
    LEFT JOIN inventa_items ii ON ii.id = i.inventa_item_id
  UNION ALL
  SELECT pr.id, pr.branch_id, pr.status, pr.needed_date, pr.created_at, pr.category, pr.total
    FROM purchase_requests pr
   WHERE NOT EXISTS (SELECT 1 FROM purchase_request_items x WHERE x.pr_id = pr.id)`;

/** The categories of one PR with their share of its value (highest first). */
export function prCategoryParts(prId: number): Array<{ category: string; share: number }> {
  const rows = getDb().prepare(`SELECT category, SUM(share) AS share FROM (${PR_SHARE_SQL}) WHERE pr_id = ? GROUP BY category ORDER BY share DESC`).all(prId) as Array<{ category: string; share: number }>;
  return rows.map((r) => ({ category: r.category, share: round2(r.share) }));
}

/** PRs keyed in `ym` for the material category, deducted from the quota as soon as they exist (owner 2026-12-05).
 *  Only the lines of that category count (owner 2026-12-19). Once a PR has linked bills, the bills of that category replace its estimate. */
export function prCommitments(branchId: number, ym: string, category: string): PrCommitment {
  const rows = getDb().prepare(
    `SELECT s.pr_id AS id, SUM(s.share) AS total,
            (SELECT COALESCE(SUM(e.amount_total), 0)
               FROM purchase_orders po
               JOIN purchase_order_bills pb ON pb.po_id = po.id
               JOIN accounta_expenses e ON e.id = pb.expense_id
              WHERE po.pr_id = s.pr_id AND e.category = ?) AS billed,
            (SELECT COUNT(*)
               FROM purchase_orders po
               JOIN purchase_order_bills pb ON pb.po_id = po.id
              WHERE po.pr_id = s.pr_id) AS bills
       FROM (${PR_SHARE_SQL}) s
      WHERE s.branch_id = ? AND s.category = ? AND s.status NOT IN (${RELEASED.map(() => "?").join(",")})
        AND substr(s.created_at, 1, 7) = ?
      GROUP BY s.pr_id`
  ).all(category, branchId, category, ...RELEASED, ym) as Array<{ id: number; total: number; billed: number; bills: number }>;
  let total = 0;
  for (const r of rows) total += r.bills > 0 ? r.billed : r.total;
  return { total: round2(total), count: rows.length };
}

/** PRs keyed on one Bangkok calendar day for the material category (released PRs excluded) — what the DAILY quota warning counts (owner 2027-01-02). */
export function prCommitmentsOnDay(branchId: number, day: string, category: string): PrCommitment {
  const r = getDb().prepare(
    `SELECT COALESCE(SUM(s.share), 0) AS total, COUNT(DISTINCT s.pr_id) AS n FROM (${PR_SHARE_SQL}) s
      WHERE s.branch_id = ? AND s.category = ? AND s.status NOT IN (${RELEASED.map(() => "?").join(",")}) AND date(s.created_at, '+7 hours') = ?`
  ).get(branchId, category, ...RELEASED, day) as { total: number; n: number };
  return { total: round2(r.total), count: r.n };
}

/** Confirmed bills of the material category in `ym` that are NOT already inside a live PR (such a bill is counted through its PR). */
export function unlinkedBillsSpent(branchId: number, ym: string, category: string): number {
  const r = getDb().prepare(
    `SELECT COALESCE(SUM(amount_total), 0) AS s FROM accounta_expenses
      WHERE review_status = 'confirmed' AND branch_id = ? AND substr(bill_date,1,7) = ? AND category = ?
        AND id NOT IN (SELECT pb.expense_id FROM purchase_order_bills pb
                         JOIN purchase_orders po ON po.id = pb.po_id
                         JOIN purchase_requests pr ON pr.id = po.pr_id
                        WHERE pr.status NOT IN (${RELEASED.map(() => "?").join(",")}))`
  ).get(branchId, ym, category, ...RELEASED) as { s: number };
  return round2(r.s);
}

/** A stock item moved to another ACCOUNTA category: the lines of PRs that are still open follow it, so budgets and quotas read the new
 *  category at once (owner 2026-12-19). Lines already received/closed are posted accounting and are left alone; a line whose category was
 *  chosen by hand (neither the old category nor empty) is left alone too. Returns the number of lines moved. */
export function followItemCategory(itemId: number, from: string | null, to: string | null): number {
  const f = (from ?? "").trim(), t = (to ?? "").trim() || null;
  if (f === (t ?? "")) return 0;
  const r = getDb().prepare(
    `UPDATE purchase_request_items SET category = ?
      WHERE inventa_item_id = ? AND (category IS NULL OR TRIM(category) = '' OR category = ?)
        AND pr_id IN (SELECT id FROM purchase_requests WHERE status IN ('draft','submitted','approved','ordered'))`
  ).run(t, itemId, f);
  return r.changes;
}
