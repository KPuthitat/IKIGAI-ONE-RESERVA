// Budget plan by the 100% rule (owner 2026-12-09). Run: node --import tsx scripts/test-budget-plan.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-budget-plan.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const B = await import("../src/lib/budget-plan");
  const S = await import("../src/lib/salesa-db");
  const P = await import("../src/lib/purchasing");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const bad = (fn: () => unknown) => { try { fn(); return ""; } catch (e) { return e instanceof Error ? e.message : String(e); } };

  const b = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('b','NAMA')").run().lastInsertRowid);
  const lines = B.planLines();
  ok("the plan lines are COG, COL, then the other operating categories — never CapEx or loans", lines[0].key === "COG" && lines[1].key === "COL" && !lines.some((l) => /CapEx|เงินกู้/.test(l.label) && l.kind === "other"));

  const cats = db.prepare("SELECT code, name FROM accounta_categories WHERE active = 1").all() as Array<{ code: string | null; name: string }>;
  const gd = cats.find((c) => c.code === "GD")!, lb = cats.find((c) => c.code === "LB")!, cp = cats.find((c) => c.code === "CP");
  ok("categories map onto plan lines (GD→COG, LB→COL, CapEx outside the rule)", B.planKeyOfCategory(gd) === "COG" && B.planKeyOfCategory(lb) === "COL" && (!cp || B.planKeyOfCategory(cp) === null));

  ok("with nothing set, profit defaults to 20% and costs fall back to the 100% rule target", B.pctFor(B.getPlanPcts(b, 2026), lines, "2026-03", B.PROFIT_KEY).pct === 20 && B.pctFor(B.getPlanPcts(b, 2026), lines, "2026-03", B.PROFIT_KEY).source === "rule");

  B.setPlanPct(b, "2026", "COG", 30); B.setPlanPct(b, "2026-03", "COG", 35); B.setPlanPct(b, "2026", B.PROFIT_KEY, 18);
  const pl = B.getPlanPcts(b, 2026);
  ok("a year default applies to every month; a month override beats it", B.pctFor(pl, lines, "2026-02", "COG").pct === 30 && B.pctFor(pl, lines, "2026-03", "COG").pct === 35 && B.pctFor(pl, lines, "2026-03", "COG").source === "month" && B.pctFor(pl, lines, "2026-05", B.PROFIT_KEY).pct === 18);
  ok("a bad scope, key or percent is refused", bad(() => B.setPlanPct(b, "26", "COG", 10)) === "bad_scope" && bad(() => B.setPlanPct(b, "2026", "nope", 10)) === "bad_key" && bad(() => B.setPlanPct(b, "2026", "COG", 120)) === "bad_pct");
  ok("clearing a month override returns it to the year default", (B.setPlanPct(b, "2026-03", "COG", null), B.pctFor(B.getPlanPcts(b, 2026), lines, "2026-03", "COG").pct === 30));

  // sales base: future months follow the target (default + a month override)
  S.setMonthlyTarget(b, 600000); S.setMonthlyTargetFor(b, "2026-03", 700000);
  const today = "2026-01-15";
  ok("a future month's base is its sales target (month override, else the default)", B.salesBasis(b, "2026-03", today).basis === 700000 && B.salesBasis(b, "2026-03", today).source === "target" && B.salesBasis(b, "2026-04", today).basis === 600000);
  ok("a month with no target at all has no base", (S.setMonthlyTarget(b, null), B.salesBasis(b, "2027-02", today).source === "none") && (S.setMonthlyTarget(b, 600000), true));

  // the baht budget = percent × base, summed over the year
  B.setPlanPct(b, "2026-03", "COG", 35);
  ok("annual COG budget = Σ months (percent × sales base)", Math.abs((B.annualBudgetOfKey(b, 2026, "COG", today) ?? 0) - (11 * 0.30 * 600000 + 0.35 * 700000)) < 1);

  const t = B.planTable(b, 2026, today);
  const mar = t.months[2];
  ok("the plan table shows percent, baht and whether 100% is reached", mar.cells.COG.budget === Math.round(0.35 * 700000 * 100) / 100 && typeof mar.totalPct === "number" && Math.abs(mar.totalPct + mar.unallocatedPct - 100) < 0.01);
  ok("explicit percents are detected (they drive the OPEX budget)", B.hasExplicitPct(b, 2026, "COG") && !B.hasExplicitPct(b, 2026, "COL"));

  // OPEX budget table: COG row is derived from the plan
  const realToday = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  void realToday;
  const rows = P.usageTable(2026, [b]);
  const cogRow = rows.find((r) => r.category === gd.name);
  ok("the OPEX table marks COG as derived from the plan, with the plan's annual figure", !!cogRow && cogRow.derived === true && cogRow.budget === (B.annualBudgetOfKey(b, 2026, "COG", realToday) ?? -1));

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall budget plan checks passed");
})();
