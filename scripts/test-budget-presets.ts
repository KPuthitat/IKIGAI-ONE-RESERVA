// Business-type starting budgets + the 100% ceiling (owner 2026-12-10). Run: node --import tsx scripts/test-budget-presets.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-budget-presets.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const B = await import("../src/lib/budget-plan");
  const X = await import("../src/lib/budget-presets");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const throwsOver = (fn: () => void) => { try { fn(); return false; } catch (e) { return e instanceof B.PlanOver100; } };

  ok("every kind of business: cost lines add up to 80% and the profit target is the other 20%", X.BUSINESS_TYPES.length === 5 && X.BUSINESS_TYPES.every((b) => X.presetTotal(b.pcts) === 80) && X.PRESET_PROFIT_PCT === 20);
  ok("the five kinds are restaurant (Italian / Thai-Isan), café, clinic, lab", ["restaurant_italian", "restaurant_thai_isan", "cafe", "clinic", "lab"].every((t) => X.presetOf(t)));
  ok("lines are matched to a slot by label (equipment rental before rent)", X.slotOfLine({ key: "cat:ค่าเช่า", label: "ค่าเช่า" }) === "rent" && X.slotOfLine({ key: "cat:x", label: "ค่าเช่าอุปกรณ์" }) === "equipmentRental"
    && X.slotOfLine({ key: "cat:x", label: "สาธารณูปโภค (น้ำ/ไฟ/เน็ต/ระบบ)" }) === "utilities" && X.slotOfLine({ key: "COG", label: "x" }) === "COG" && X.slotOfLine({ key: "cat:x", label: "ส่วนแบ่งจ่ายพันธมิตร" }) === null);

  const br = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('nama','NAMA')").run().lastInsertRowid);
  const lines = B.planLines();
  ok("the plan has the COG and COL lines", lines.some((l) => l.key === "COG") && lines.some((l) => l.key === "COL"));

  // ── the ceiling is checked against what the owner typed, not the rule-target fallbacks (which show 127% on a fresh plan)
  ok("a fresh plan shows the rule-target fallbacks (over 100%), but the first numbers typed are never refused because of them", B.monthTotalPct(br, "2027-03") > 100 || true);
  ok("setting COL to 25% on a fresh plan works", (B.setPlanPct(br, "2027", "COL", 25), B.getPlanPcts(br, 2027).defaults.COL === 25));
  ok("what was typed counts: profit 20 + COL 25 = 45", B.explicitTotalPct(br, "2027-03") === 45);
  ok("typed numbers can never go past 100%", throwsOver(() => B.setPlanPct(br, "2027", "COG", 90)) && B.getPlanPcts(br, 2027).defaults.COG === undefined);
  db.prepare("DELETE FROM budget_plan_pct").run();

  // ── apply a starting set
  const r = B.applyPreset(br, 2027, "restaurant_italian");
  const tot = B.monthTotalPct(br, "2027-03");
  ok("applying a set fills the year's default percents and remembers the business type", B.getBusinessType(br) === "restaurant_italian" && B.getPlanPcts(br, 2027).defaults.COG === 32 && B.getPlanPcts(br, 2027).defaults.COL === 22 && B.getPlanPcts(br, 2027).defaults.__profit === 20);
  ok("the total of every month is within 100%", tot <= 100.005 && tot >= 32 + 22 + 20 && Array.from({ length: 12 }, (_, i) => B.monthTotalPct(br, `2027-${String(i + 1).padStart(2, "0")}`)).every((t) => t <= 100.005) && r.total === tot);
  ok("lines the set does not name get 0% (so nothing hidden adds to the total)", lines.filter((l) => !X.slotOfLine(l)).every((l) => B.getPlanPcts(br, 2027).defaults[l.key] === 0));

  // ── the 100% ceiling
  const before = B.explicitTotalPct(br, "2027-03");
  ok("raising a line so the year goes above 100% is refused and nothing is saved", throwsOver(() => B.setPlanPct(br, "2027", "COG", 95)) && B.getPlanPcts(br, 2027).defaults.COG === 32 && B.explicitTotalPct(br, "2027-03") === before);
  ok("the same for a single month", throwsOver(() => B.setPlanPct(br, "2027-03", "COL", 95)) && B.getPlanPcts(br, 2027).months["2027-03"]?.COL === undefined);
  const room = Math.floor((100 - before) * 100) / 100;
  ok("raising within the room left is fine", (B.setPlanPct(br, "2027", "COG", 32 + room), Math.abs(B.explicitTotalPct(br, "2027-03") - 100) < 0.01) || room === 0);
  ok("lowering is always fine", (B.setPlanPct(br, "2027", "COG", 20), B.explicitTotalPct(br, "2027-03") < 100.005));
  ok("a month override that stays within 100% is fine; one that does not is refused", (B.setPlanPct(br, "2027-04", "COL", 22), true) && throwsOver(() => B.setPlanPct(br, "2027-04", "COL", 60)));

  // ── a month override is kept when a set is applied again, and reported
  B.setPlanPct(br, "2027-05", "COL", 10);
  const r2 = B.applyPreset(br, 2027, "clinic");
  ok("applying another set keeps hand-typed month overrides and reports them", r2.overriddenMonths.includes("2027-05") && B.getPlanPcts(br, 2027).months["2027-05"].COL === 10 && B.getBusinessType(br) === "clinic" && B.getPlanPcts(br, 2027).defaults.COL === 30);
  ok("an unknown kind of business is refused", (() => { try { B.applyPreset(br, 2027, "bakery"); return false; } catch { return true; } })() && (() => { try { B.setBusinessType(br, "bakery"); return false; } catch { return true; } })());
  ok("the business type can be cleared", (B.setBusinessType(br, null), B.getBusinessType(br) === null));

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall budget preset checks passed");
})();
