// Monthly purchase quota (owner 2026-12-05): forecast = average daily sales since the 1st × selling days;
// quota = forecast × (COG% + reserve%); PRs keyed are deducted at once; no double counting with bills.
// Run:  node --import tsx scripts/test-purchase-quota.ts

import fs from "node:fs";
import path from "node:path";

const TMP = path.join(process.cwd(), "data", "test-purchase-quota.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup();
fs.mkdirSync(path.dirname(TMP), { recursive: true });
process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const PQ = await import("../src/lib/purchase-quota");
  const { materialPurchaseQuota } = await import("../src/lib/accounta-db");
  const db = getDb();
  let passed = 0, failed = 0;
  const ok = (n: string, c: boolean) => { if (c) { passed++; console.log(`  ✓ ${n}`); } else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  console.log("\nowner's example (3 days × 10,000, 30-day month, COG 40%):");
  const ex = PQ.computeRunRateForecast("2026-11-03", 30000, [], []);
  ok("average 10,000/day × 30 selling days = forecast 300,000", ex.avgDaily === 10000 && ex.sellingDaysTotal === 30 && ex.forecast === 300000);
  ok("quota at 40% = 120,000", Math.round(ex.forecast! * 0.40) === 120000);
  ok("with a 5% reserve of the forecast the quota is 135,000", Math.round(ex.forecast! * 0.40 + ex.forecast! * 0.05) === 135000);

  console.log("\nselling days:");
  ok("a closed date is not a selling day", PQ.sellingDatesOf("2026-11", [], ["2026-11-10"]).length === 29);
  ok("closed weekdays are removed (Nov 2026 has 5 Mondays)", PQ.sellingDatesOf("2026-11", [1], []).length === 25);
  ok("weekday + date closures stack, no double removal of the same day", PQ.sellingDatesOf("2026-11", [1], ["2026-11-02", "2026-11-10"]).length === 24);
  const closedEarly = PQ.computeRunRateForecast("2026-11-04", 30000, [], ["2026-11-02"]);
  ok("a closed day already passed does not dilute the average (3 elapsed selling days)", closedEarly.elapsedSellingDays === 3 && closedEarly.avgDaily === 10000 && closedEarly.sellingDaysTotal === 29 && closedEarly.forecast === 290000);
  const none = PQ.computeRunRateForecast("2026-11-01", 0, [], []);
  ok("no sales yet → no forecast", none.forecast === null && none.avgDaily === null);

  console.log("\nclosed dates storage:");
  const branch = (db.prepare("SELECT id FROM branches ORDER BY id LIMIT 1").get() as { id: number } | undefined)?.id
    ?? Number(db.prepare("INSERT INTO branches (name, slug) VALUES ('B1','b1-test')").run().lastInsertRowid);
  PQ.setClosedDates(branch, "2026-11", ["2026-11-10", "2026-11-25", "2026-12-01", "bad"], null);
  ok("only valid dates inside the month are kept", PQ.listClosedDates(branch, "2026-11").join() === "2026-11-10,2026-11-25");
  PQ.setClosedDates(branch, "2026-11", ["2026-11-10"], null);
  ok("saving replaces the month's list", PQ.listClosedDates(branch, "2026-11").join() === "2026-11-10");
  ok("another month is untouched", PQ.listClosedDates(branch, "2026-12").length === 0);

  console.log("\nend to end (materialPurchaseQuota):");
  db.prepare("INSERT OR IGNORE INTO accounta_categories (code, name) VALUES ('GD', 'ต้นทุนสินค้า/วัตถุดิบ')").run();
  const GD = (db.prepare("SELECT name FROM accounta_categories WHERE code = 'GD'").get() as { name: string }).name;
  db.prepare("UPDATE branches SET material_quota_enabled = 1, material_budget_pct = 40, material_budget_pct2 = NULL, material_reserve_pct = 5, closed_weekdays = NULL WHERE id = ?").run(branch);
  PQ.setClosedDates(branch, "2026-11", [], null);
  const user = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('u','x','u','admin','active')").run().lastInsertRowid);
  const bill = (amount: number, date: string, cat = GD) => Number(db.prepare(
    "INSERT INTO accounta_expenses (branch_id, bill_date, category, amount_total, review_status) VALUES (?,?,?,?, 'confirmed')").run(branch, date, cat, amount).lastInsertRowid);
  let prSeq = 0;
  const pr = (total: number, status = "submitted", cat = GD, created = "2026-11-03 10:00:00") => Number(db.prepare(
    `INSERT INTO purchase_requests (pr_no, branch_id, kind, category, title, status, total, requested_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`).run(`PR-T${++prSeq}`, branch, "opex", cat, "t", status, total, user, created).lastInsertRowid);

  const q0 = materialPurchaseQuota(branch, "2026-11-03", null, 30000, null)!;
  ok("forecast 300,000 → budget 135,000 (40% + 5% reserve)", q0.xUsed === 300000 && q0.xBasis === "forecast" && q0.baseBudget === 120000 && q0.reserveAmount === 15000 && q0.monthBudget === 135000);
  ok("nothing spent yet → remaining = whole quota", q0.spentThisMonth === 0 && q0.remainingBudget === 135000);
  ok("avg + selling-day fields are exposed", q0.avgDaily === 10000 && q0.sellingDaysTotal === 30 && q0.elapsedSellingDays === 3);

  pr(20000);
  const q1 = materialPurchaseQuota(branch, "2026-11-03", null, 30000, null)!;
  ok("a PR keyed is deducted at once (draft→submitted)", q1.prCommitted === 20000 && q1.prCount === 1 && q1.remainingBudget === 115000);

  pr(5000, "draft");
  ok("a draft PR counts too (keyed = deducted)", materialPurchaseQuota(branch, "2026-11-03", null, 30000, null)!.prCommitted === 25000);
  pr(7000, "rejected"); pr(9000, "cancelled");
  ok("rejected / cancelled PRs release the money", materialPurchaseQuota(branch, "2026-11-03", null, 30000, null)!.prCommitted === 25000);
  pr(4000, "submitted", "ค่าใช้จ่ายอื่น");
  ok("a PR of another category is not part of the material quota", materialPurchaseQuota(branch, "2026-11-03", null, 30000, null)!.prCommitted === 25000);
  pr(3000, "submitted", GD, "2026-10-30 10:00:00");
  ok("a PR keyed in another month does not count this month", materialPurchaseQuota(branch, "2026-11-03", null, 30000, null)!.prCommitted === 25000);

  bill(1000, "2026-11-02");
  const q2 = materialPurchaseQuota(branch, "2026-11-03", null, 30000, null)!;
  ok("a standalone confirmed GD bill is still deducted", q2.billsSpent === 1000 && q2.spentThisMonth === 26000 && q2.remainingBudget === 109000);

  // A bill linked to a PO of a live PR must not be counted twice: it replaces the PR's estimate.
  const prA = pr(10000, "ordered");
  const poA = Number(db.prepare("INSERT INTO purchase_orders (po_no, pr_id, total) VALUES ('PO-T1', ?, 10000)").run(prA).lastInsertRowid);
  const linked = bill(9000, "2026-11-04");
  db.prepare("INSERT INTO purchase_order_bills (po_id, expense_id) VALUES (?, ?)").run(poA, linked);
  const q3 = materialPurchaseQuota(branch, "2026-11-03", null, 30000, null)!;
  ok("a linked bill is not double counted: the PR counts at the bill's real 9,000", q3.billsSpent === 1000 && q3.prCommitted === 25000 + 9000);
  ok("remaining = 135,000 − 34,000 − 1,000", q3.remainingBudget === 100000);

  db.prepare("UPDATE purchase_requests SET status = 'cancelled' WHERE id = ?").run(prA);
  const q4 = materialPurchaseQuota(branch, "2026-11-03", null, 30000, null)!;
  ok("cancelling the PR hands its linked bill back to the bill side (never lost)", q4.billsSpent === 10000 && q4.prCommitted === 25000);

  console.log("\nover quota:");
  pr(200000);
  const q5 = materialPurchaseQuota(branch, "2026-11-03", null, 30000, null)!;
  ok("remaining goes negative when PRs exceed the quota", q5.remainingBudget < 0);

  console.log("\nno sales yet (day 1):");
  const q6 = materialPurchaseQuota(branch, "2026-11-01", null, 0, { target: 250000, targetSource: "analytica", hasForecast: false, days: [] })!;
  ok("falls back to the monthly target as the base", q6.xBasis === "target" && q6.xUsed === 250000 && q6.monthBudget === 112500);

  console.log("\nPR impact (warn + reason, never a block):");
  const P = await import("../src/lib/purchasing");
  const now = (cat: string, status: string, total: number) => Number(db.prepare(
    `INSERT INTO purchase_requests (pr_no, branch_id, kind, category, title, status, total, requested_by, created_at)
     VALUES (?,?,?,?,?,?,?,?, datetime('now'))`).run(`PR-N${++prSeq}`, branch, "opex", cat, "t", status, total, user).lastInsertRowid);
  const live = P.getPr(now(GD, "draft", 5000))!;
  const qi = P.quotaImpact(live);
  ok("a live material PR of this month gets a quota impact", qi != null && qi.spent >= 5000);
  ok("no sales/target yet → quota 0 → the PR is over the quota", qi!.over === true && P.budgetImpact(live).over === true && P.budgetImpact(live).quota?.over === true);
  ok("a PR of another category has no quota impact", P.quotaImpact(P.getPr(now("ค่าใช้จ่ายอื่น", "draft", 100))!) === null);
  ok("a cancelled PR has none either", P.quotaImpact(P.getPr(now(GD, "cancelled", 100))!) === null);
  db.prepare("UPDATE branches SET material_quota_enabled = 0 WHERE id = ?").run(branch);
  ok("branch with the quota off → none", P.quotaImpact(live) === null);
  db.prepare("UPDATE branches SET material_quota_enabled = 1 WHERE id = ?").run(branch);
  const old = P.getPr(Number(db.prepare(
    `INSERT INTO purchase_requests (pr_no, branch_id, kind, category, title, status, total, requested_by, created_at)
     VALUES (?,?,?,?,?,?,?,?, '2026-01-05 10:00:00')`).run(`PR-O1`, branch, "opex", GD, "t", "draft", 100, user).lastInsertRowid))!;
  ok("a PR keyed in an earlier month is not judged against this month's quota", P.quotaImpact(old) === null);

  db.close?.();
  cleanup();
  console.log(`\n${failed === 0 ? "all purchase-quota checks passed" : `${failed} FAILED`} (${passed} passed)`);
  process.exit(failed === 0 ? 0 : 1);
})();
