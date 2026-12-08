// ACCOUNTA ratios: cost belongs to the period it was EARNED in (labour by days worked, service charge by its month), denominator = SALES only
// (owner 2026-12-08). Run:  node --import tsx scripts/test-accounta-ratios.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-accounta-ratios.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const A = await import("../src/lib/accounta-db");
  const db = getDb();
  let passed = 0, failed = 0;
  const ok = (n: string, c: boolean) => { if (c) { passed++; console.log(`  ✓ ${n}`); } else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const near = (a: number, b: number) => Math.abs(a - b) < 0.02;
  const B = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('a','A')").run().lastInsertRowid);
  const B2 = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('b','B')").run().lastInsertRowid);
  db.prepare("INSERT OR IGNORE INTO accounta_categories (code, name, sort_order) VALUES ('LB','เงินเดือน/ค่าจ้าง',10)").run();
  db.prepare("INSERT OR IGNORE INTO accounta_categories (code, name, sort_order) VALUES ('GD','ต้นทุนสินค้า/วัตถุดิบ',11)").run();
  const LBN = (db.prepare("SELECT name FROM accounta_categories WHERE code = 'LB'").get() as { name: string }).name;
  const GDN = (db.prepare("SELECT name FROM accounta_categories WHERE code = 'GD'").get() as { name: string }).name;
  const exp = (bill: string, cat: string, amt: number, extra: { period?: number; svc?: number; branch?: number; capex?: string } = {}) =>
    db.prepare("INSERT INTO accounta_expenses (branch_id, bill_date, category, amount_total, review_status, payroll_period_id, svc_payout_batch_id, capex_bucket, is_fixed) VALUES (?,?,?,?, 'confirmed', ?, ?, ?, 0)")
      .run(extra.branch ?? B, bill, cat, amt, extra.period ?? null, extra.svc ?? null, extra.capex ?? null);
  const period = (start: string, end: string, pay: string) => Number(db.prepare("INSERT INTO payroll_periods (cycle, target, period_start, period_end, pay_date, status) VALUES ('monthly','ft',?,?,?, 'finalized')").run(start, end, pay).lastInsertRowid);
  const sum = (rows: Array<{ cat: string; amt: number }>, cat: string) => rows.filter((r) => r.cat === cat).reduce((s, r) => s + r.amt, 0);

  console.log("\nlabour belongs to the days worked:");
  const pNov = period("2026-11-01", "2026-11-30", "2026-12-05");
  exp("2026-12-05", LBN, 30000, { period: pNov });
  const nov = A.spendInRange({ branchId: B, start: "2026-11-01", end: "2026-11-30" }), dec = A.spendInRange({ branchId: B, start: "2026-12-01", end: "2026-12-31" });
  ok("November wages paid on 5 Dec count in November (full)", near(sum(nov, LBN), 30000));
  ok("…and not in December", near(sum(dec, LBN), 0));
  const pSplit = period("2026-11-24", "2026-12-07", "2026-12-08");
  exp("2026-12-08", LBN, 14000, { period: pSplit });
  ok("a round across the month end is split by days (7 + 7)", near(sum(A.spendInRange({ branchId: B, start: "2026-11-01", end: "2026-11-30" }), LBN), 37000) && near(sum(A.spendInRange({ branchId: B, start: "2026-12-01", end: "2026-12-31" }), LBN), 7000));
  ok("a week range inside the round gets its days (3 of 14)", near(sum(A.spendInRange({ branchId: B, start: "2026-12-01", end: "2026-12-03" }), LBN), 3000));
  ok("the whole is never lost or doubled across the two months", near(sum(A.spendInRange({ branchId: B, start: "2026-11-01", end: "2026-12-31" }), LBN), 44000));

  console.log("\nservice charge belongs to the month it was earned:");
  const sb = Number(db.prepare("INSERT INTO svc_payout_batches (branch_id, year_month) VALUES (?, '2026-11')").run(B).lastInsertRowid);
  exp("2026-12-10", LBN, 3000, { svc: sb });
  ok("a Nov service-charge payout paid on 10 Dec is a November cost", near(sum(A.spendInRange({ branchId: B, start: "2026-11-01", end: "2026-11-30" }), LBN), 40000));

  console.log("\nordinary bills stay on their bill date; other branches and capex:");
  exp("2026-11-30", GDN, 10000); exp("2026-12-01", GDN, 5000);
  ok("COG by bill date", near(sum(A.spendInRange({ branchId: B, start: "2026-11-01", end: "2026-11-30" }), GDN), 10000) && near(sum(A.spendInRange({ branchId: B, start: "2026-12-01", end: "2026-12-31" }), GDN), 5000));
  exp("2026-11-10", GDN, 999, { branch: B2 });
  ok("another branch is not mixed in", near(sum(A.spendInRange({ branchId: B, start: "2026-11-01", end: "2026-11-30" }), GDN), 10000) && near(sum(A.spendInRange({ start: "2026-11-01", end: "2026-11-30" }), GDN), 10999));
  exp("2026-11-12", GDN, 777, { capex: "equipment" });
  ok("capex rows are flagged so break-even can leave them out", A.spendInRange({ branchId: B, start: "2026-11-01", end: "2026-11-30" }).some((r) => r.capex && near(r.amt, 777)));
  ok("expense total of the month = sum of its parts", near(A.expenseAccrualTotal("2026-11", B), 40000 + 10000 + 777));

  console.log("\ndenominator = sales only:");
  const inc = (d: string, amt: number, ch: string | null, rev: number, source = "manual", branch = B) =>
    db.prepare("INSERT INTO accounta_income (branch_id, income_date, channel, amount, is_revenue, source) VALUES (?,?,?,?,?,?)").run(branch, d, ch, amt, rev, source);
  inc("2026-11-01", 100000, "หน้าร้าน", 1); inc("2026-11-02", 50000, "Grab", 1);
  inc("2026-11-03", 200000, null, 0);                 // a loan: money-in, not sales
  inc("2026-11-04", 80000, null, 1, "shift_close"); inc("2026-11-04", 80000, "หน้าร้าน", 1);   // lump + channel row of the same day: count once
  db.prepare("INSERT INTO branch_daily_revenue (branch_id, date, revenue) VALUES (?,?,?)").run(B, "2026-11-05", 12345);   // pre-mirror day
  db.prepare("INSERT INTO branch_daily_revenue (branch_id, date, revenue) VALUES (?,?,?)").run(B, "2026-11-01", 55555);    // already a ledger day: ignored
  ok("sales = revenue rows only, lump superseded, bdr fallback only for days with no ledger row", near(A.salesRevenueInRange({ branchId: B, start: "2026-11-01", end: "2026-11-30" }), 100000 + 50000 + 80000 + 12345));
  ok("another month is empty", A.salesRevenueInRange({ branchId: B, start: "2026-12-01", end: "2026-12-31" }) === 0);
  const cb = A.categoryBudget("2026-11", B);
  ok("category budget revenue is the sales figure (loan excluded)", near(cb.revenue, 242345));
  const lb = cb.items.find((i) => i.name === LBN)!;
  ok("COL% = Nov-attributed labour ÷ Nov sales (40,000 ÷ 242,345)", near(lb.spent, 40000) && lb.pct != null && near(lb.pct, Math.round((40000 / 242345) * 10000) / 100));
  const d = A.ledgerDashboard(B, "month", "2026-11-15");
  ok("the ledger dashboard uses the same numerator and denominator", near(d.salesRevenue, 242345) && d.categories.some((c) => c.name === LBN && near(c.spent, 40000) && c.pct != null && near(c.pct, Math.round((40000 / 242345) * 10000) / 100)));

  console.log("\nthe 100% rule:");
  exp("2026-11-20", "ค่าสาธารณูปโภค", 8000);
  const cr = A.costRuleBreakdown({ branchId: B, start: "2026-11-01", end: "2026-11-30", sales: 242345 });
  const seg = (k: string) => cr.segs.find((x) => x.key === k)!;
  ok("COG = GD only, capex row left out (10,000)", near(seg("COG").amount, 10000));
  ok("COL = the labour category (40,000, attributed to Nov)", near(seg("COL").amount, 40000));
  ok("the capex row is reported as 'excluded' so the page can reconcile with total money out (777)", near(cr.excluded, 777));
  ok("another category stands alone", cr.segs.some((x) => x.kind === "other" && x.label === "ค่าสาธารณูปโภค" && near(x.amount, 8000)));
  ok("costs + profit = sales (100%)", near(cr.costTotal + cr.profit, 242345) && cr.profitPct != null && cr.costPct != null && near(cr.costPct + cr.profitPct, 100));
  ok("not a loss while costs < sales", cr.loss === false);
  const lossCase = A.costRuleBreakdown({ branchId: B, start: "2026-11-01", end: "2026-11-30", sales: 30000 });
  ok("costs above sales → loss, profit negative", lossCase.loss === true && lossCase.profit < 0);
  const noSales = A.costRuleBreakdown({ branchId: B, start: "2026-11-01", end: "2026-11-30", sales: 0 });
  ok("no sales → no percentages (no divide by zero)", noSales.costPct === null && noSales.segs.every((x) => x.pct === null));
  ok("the ledger carries the same rule", near(A.ledgerDashboard(B, "month", "2026-11-15").costRule.costTotal, cr.costTotal));

  console.log(`\n${passed} passed, ${failed} failed`);
  cleanup(); process.exit(failed ? 1 : 0);
})();
