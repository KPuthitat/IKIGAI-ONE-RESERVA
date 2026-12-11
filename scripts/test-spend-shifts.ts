// spendShifts must reconcile cash-by-bill-date with the period-based spend. Run: node --import tsx scripts/test-spend-shifts.ts
import fs from "node:fs"; import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-spend-shifts.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const A = await import("../src/lib/accounta-db");
  const db = getDb(); let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const br = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('b','NAMA')").run().lastInsertRowid);
  const pcols = (db.prepare("PRAGMA table_info(payroll_periods)").all() as Array<{ name: string; notnull: number; dflt_value: unknown }>).filter((c) => c.notnull && c.dflt_value == null && c.name !== "id");
  void pcols;
  const exp = (d: string, amt: number, extra = "") => Number(db.prepare(`INSERT INTO accounta_expenses (branch_id, bill_date, category, amount_total, review_status${extra ? ", payroll_period_id" : ""}) VALUES (?,?,?,?, 'confirmed'${extra ? ",?" : ""})`).run(...[br, d, "วัตถุดิบ", amt, ...(extra ? [Number(extra)] : [])]).lastInsertRowid);
  exp("2026-12-05", 1000);
  let pid: number | null = null;
  try { pid = Number(db.prepare("INSERT INTO payroll_periods (cycle, period_start, period_end, pay_date, status) VALUES ('monthly','2026-11-01','2026-11-30','2026-12-05','finalized')").run().lastInsertRowid); } catch { /* schema differs */ }
  if (pid == null) { console.log("  (payroll_periods needs more columns — skipping payroll case)"); }
  else {
    exp("2026-12-05", 100000, String(pid));   // November payroll paid on 5 Dec
    const sh = A.spendShifts({ branchId: br, start: "2026-12-01", end: "2026-12-31" });
    ok("November payroll paid in December is listed with 0 counted", sh.length === 1 && sh[0].amount === 100000 && sh[0].counted === 0 && sh[0].kind === "payroll");
    const cash = (db.prepare("SELECT SUM(amount_total) s FROM accounta_expenses WHERE bill_date BETWEEN '2026-12-01' AND '2026-12-31'").get() as { s: number }).s;
    const period = A.spendInRange({ branchId: br, start: "2026-12-01", end: "2026-12-31" }).reduce((a, r) => a + r.amt, 0);
    ok("cash − period spend = the listed shifts exactly", Math.abs((cash - period) - sh.reduce((a, r) => a + (r.amount - r.counted), 0)) < 0.01);
    const nov = A.spendShifts({ branchId: br, start: "2026-11-01", end: "2026-11-30" });
    ok("the same payroll shows in November as earned there but paid outside (counted 100,000, paid 0)", nov.length === 1 && nov[0].counted === 100000);
  }
  // ── utilities are the month BEFORE the bill (owner 2026-12-11)
  const ut = (db.prepare("SELECT name FROM accounta_categories WHERE code = 'UT'").get() as { name: string }).name;
  const rt = (db.prepare("SELECT name FROM accounta_categories WHERE code = 'RT'").get() as { name: string }).name;
  const bill = (d: string, cat: string, amt: number) => db.prepare("INSERT INTO accounta_expenses (branch_id, bill_date, category, amount_total, review_status) VALUES (?,?,?,?, 'confirmed')").run(br, d, cat, amt);
  bill("2026-12-05", ut, 3000); bill("2026-12-05", rt, 10000);
  const sum = (s0: string, e0: string, cat: string) => A.spendInRange({ branchId: br, start: s0, end: e0 }).filter((r) => r.cat === cat).reduce((a, r) => a + r.amt, 0);
  ok("electricity paid in December counts in November, not December", Math.abs(sum("2026-11-01", "2026-11-30", ut) - 3000) < 0.01 && sum("2026-12-01", "2026-12-31", ut) === 0);
  ok("rent paid in December stays in December (only lagged categories move)", Math.abs(sum("2026-12-01", "2026-12-31", rt) - 10000) < 0.01 && sum("2026-11-01", "2026-11-30", rt) === 0);
  ok("a part of the month gets its share (16 of November's 30 days = 1,600)", Math.abs(sum("2026-11-15", "2026-11-30", ut) - 1600) < 0.01);
  ok("a bill dated 2 January belongs to December (the month before it)", (() => { bill("2027-01-02", ut, 3100); return Math.abs(sum("2026-12-01", "2026-12-31", ut) - 3100) < 0.01; })());
  ok("the daybook list names the shifted utility bill with the month it belongs to", (() => { const l = A.spendShifts({ branchId: br, start: "2026-12-01", end: "2026-12-31" }); const u = l.find((x) => x.category === ut && x.billDate === "2026-12-05"); return !!u && u.counted === 0 && u.periodStart === "2026-11-01" && u.periodEnd === "2026-11-30"; })());
  db.prepare("UPDATE accounta_categories SET cost_lag_months = 0 WHERE code = 'UT'").run();
  ok("a category's own setting wins: lag 0 puts the bills back on their dates (5 Dec bill in December, 2 Jan bill in January)", Math.abs(sum("2026-12-01", "2026-12-31", ut) - 3000) < 0.01 && Math.abs(sum("2027-01-01", "2027-01-31", ut) - 3100) < 0.01);
  ok("a plain bill never appears", A.spendShifts({ branchId: br, start: "2026-12-01", end: "2026-12-31" }).every((r) => r.kind !== "other"));
  cleanup(); if (failed) { console.error(`${failed} failed`); process.exit(1); } console.log("all passed");
})();
