// COL of the month ÷ the whole company's sales (owner 2026-12-08). Run:  node --import tsx scripts/test-col-share.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-col-share.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const C = await import("../src/lib/daily-col");
  const db = getDb();
  let passed = 0, failed = 0;
  const ok = (n: string, c: boolean) => { if (c) { passed++; console.log(`  ✓ ${n}`); } else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const b1 = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('a','A')").run().lastInsertRowid);
  const b2 = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('b','B')").run().lastInsertRowid);
  const day = (b: number, d: string, nett: number, has = 1) => db.prepare("INSERT INTO salesa_daily (branch_id, sale_date, nett, has_sales) VALUES (?,?,?,?)").run(b, d, nett, has);
  day(b1, "2026-10-01", 100000); day(b1, "2026-10-31", 50000); day(b2, "2026-10-15", 150000);
  day(b2, "2026-10-16", 999999, 0);   // a menu-only import is not sales
  day(b1, "2026-09-30", 777777); day(b1, "2026-11-01", 888888);   // other months
  ok("all branches' nett of the calendar month (has_sales only)", C.monthSalesNett("2026-10") === 300000);
  ok("another month is separate", C.monthSalesNett("2026-11") === 888888 && C.monthSalesNett("2026-09") === 777777);
  ok("a bad month → 0", C.monthSalesNett("oct") === 0);
  ok("COL share: 336,320.30 of 300,000 → 112.1%", C.colSharePct(336320.30, 300000) === 112.1);
  ok("COL share: 90,000 of 300,000 → 30.0%", C.colSharePct(90000, 300000) === 30);
  ok("no sales → null (no divide by zero)", C.colSharePct(1000, 0) === null);
  console.log(`\n${passed} passed, ${failed} failed`);
  cleanup(); process.exit(failed ? 1 : 0);
})();
