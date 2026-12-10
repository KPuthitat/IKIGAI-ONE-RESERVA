// The month's COG / COL budget left for a PR (owner 2026-12-10):
//   budget = forecast sales × goal %  −  month to date;  forecast = MTD income ÷ MTD selling days × the month's selling days
// Run: node --import tsx scripts/test-pr-month-budget.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-pr-month-budget.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const P = await import("../src/lib/purchasing");
  const B = await import("../src/lib/budget-plan");
  const db = getDb();
  db.prepare("INSERT OR REPLACE INTO purchasing_settings (key, value) VALUES ('quotes_required', '0')").run();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const near = (a: number, b: number) => Math.abs(a - b) < 0.02;

  // "today" = 2027-03-10 (a Wednesday) — the whole test runs on that clock
  const realNow = Date.now; Date.now = () => new Date("2027-03-10T12:00:00+07:00").getTime();
  const br = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('b','NAMA')").run().lastInsertRowid);
  const cats = db.prepare("SELECT code, name FROM accounta_categories WHERE active = 1").all() as Array<{ code: string | null; name: string }>;
  const gd = cats.find((c) => c.code === "GD")!, lb = cats.find((c) => c.code === "LB")!, other = cats.find((c) => c.code && !["GD", "LB", "WHT", "SSO"].includes(c.code) && B.planKeyOfCategory(c) !== null && B.planKeyOfCategory(c) !== "COG" && B.planKeyOfCategory(c) !== "COL")!;
  const income = (d: string, amt: number) => db.prepare("INSERT INTO accounta_income (branch_id, income_date, channel, amount, is_revenue, source) VALUES (?,?, 'เงินสด', ?, 1, 'manual')").run(br, d, amt);
  const spend = (d: string, cat: string, amt: number) => db.prepare("INSERT INTO accounta_expenses (branch_id, bill_date, category, amount_total, review_status) VALUES (?,?,?,?, 'confirmed')").run(br, d, cat, amt);

  // sales: 10 selling days so far (1st–10th, no closed day), 10,000 a day → 100,000 MTD → 10,000 a day → forecast 31 days = 310,000
  for (let d = 1; d <= 10; d++) income(`2027-03-${String(d).padStart(2, "0")}`, 10000);
  B.setPlanPct(br, "2027", "COG", 30); B.setPlanPct(br, "2027", "COL", 20);
  spend("2027-03-04", gd.name, 40000); spend("2027-03-08", gd.name, 12000);   // COG MTD 52,000
  spend("2027-02-20", gd.name, 99999);                                          // last month: not counted
  spend("2027-03-09", other.name, 5000);

  const c = P.monthlyUsageOf(br, gd.name, "2027-03")!;
  ok("COG: forecast = MTD income ÷ MTD selling days × the month's selling days (100,000 ÷ 10 × 31 = 310,000)", !!c && near(c.calc!.forecast, 310000) && c.calc!.forecastSource === "forecast");
  ok("COG budget = forecast × goal % (310,000 × 30% = 93,000)", near(c.budget, 93000) && c.calc!.pct === 30);
  ok("COG used = the month's spend so far only (52,000 — not February, not other categories)", near(c.actual, 52000));
  ok("COG left = budget − MTD (93,000 − 52,000 = 41,000)", near(c.remaining, 41000) && c.scope === "month" && c.ym === "2027-03");

  // open PRs of the month are held against it too
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('u','x','u','admin','active')").run().lastInsertRowid);
  const pr = (cat: string, total: number, status: string, date = "2027-03-12") => db.prepare("INSERT INTO purchase_requests (pr_no, branch_id, kind, category, title, subtotal, vat_amount, total, requested_by, status, needed_date) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(`PR-T-${Math.random().toString(36).slice(2, 7)}`, br, "opex", cat, "t", total, 0, total, u, status, date);
  pr(gd.name, 6000, "approved"); pr(gd.name, 9999, "draft"); pr(gd.name, 7000, "approved", "2027-04-02");
  const c2 = P.monthlyUsageOf(br, gd.name, "2027-03")!;
  ok("an approved PR of the month is held (6,000); a draft and next month's PR are not", near(c2.committed, 6000) && near(c2.remaining, 35000));

  const l = P.monthlyUsageOf(br, lb.name, "2027-03")!;
  ok("COL has its own goal %: 310,000 × 20% = 62,000, nothing spent yet", !!l && near(l.budget, 62000) && near(l.actual, 0) && near(l.remaining, 62000));

  ok("any other category keeps its yearly budget (no monthly figure)", P.monthlyUsageOf(br, other.name, "2027-03") === null);
  // closed days are not selling days: closing Sundays (0) → 27 selling days in March 2027, 9 of them elapsed (Sunday the 7th is out) → 100,000 ÷ 9 × 27 = 300,000
  db.prepare("UPDATE branches SET closed_weekdays = '[0]' WHERE id = ?").run(br);
  const cs = P.monthlyUsageOf(br, gd.name, "2027-03")!;
  ok("a closed weekday is not a working day: 100,000 ÷ 9 elapsed × 27 working days = 300,000", near(cs.calc!.forecast, 300000) && near(cs.budget, 90000));
  db.prepare("UPDATE branches SET closed_weekdays = '[]' WHERE id = ?").run(br);
  ok("a past month uses the sales it really had", (() => { const feb = P.monthlyUsageOf(br, gd.name, "2027-02"); return feb === null || feb.calc!.forecastSource === "actual"; })());

  // the PR's budget impact uses the month figure for COG / COL
  const id = Number(pr(gd.name, 10000, "draft").lastInsertRowid);
  const impact = P.budgetImpact(P.getPr(id)!);
  ok("a COG PR's impact is measured against the month (left after this PR = 41,000 − 6,000 − 10,000 = 25,000)", impact.usage.scope === "month" && near(impact.afterRemaining, 25000) && !impact.over);
  const big = Number(pr(gd.name, 50000, "draft").lastInsertRowid);
  ok("a PR bigger than what is left of the month is over budget", P.budgetImpact(P.getPr(big)!).over === true);
  const oid = Number(pr(other.name, 100, "draft").lastInsertRowid);
  ok("a PR of another category is still measured against its yearly budget", P.budgetImpact(P.getPr(oid)!).usage.scope !== "month");

  // a month with no sales yet falls back to the target
  const br2 = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('b2','HYPO')").run().lastInsertRowid);
  db.prepare("INSERT INTO budget_plan_pct (branch_id, scope, key, pct) VALUES (?,?,?,?)").run(br2, "2027", "COG", 30);
  ok("no sales and no target yet → no monthly figure (nothing to forecast from)", P.monthlyUsageOf(br2, gd.name, "2027-03") === null);

  Date.now = realNow;
  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall PR month budget checks passed");
})();
