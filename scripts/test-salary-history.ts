// ประวัติการปรับเงินเดือน. Run: node --import tsx scripts/test-salary-history.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-salary-history.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const H = await import("../src/lib/salary-history");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const code = (fn: () => unknown): string | null => { try { fn(); return null; } catch (e) { return e instanceof H.SalaryHistoryError ? e.code : `other:${(e as Error).message}`; } };
  const mk = (u: string) => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES (?,?,?, 'staff','active')").run(u, "x", u).lastInsertRowid);
  const emp = mk("emp"), emp2 = mk("emp2"), hr = mk("hr");

  console.log("recording a change made in the editor");
  const first = H.recordSalaryChange({ userId: emp, kind: "monthly", oldAmount: null, newAmount: 15000, effectiveDate: "2026-01-01", reason: "เริ่มงาน", byUserId: hr });
  ok("the first pay rate is recorded as a start (no previous amount)", first != null && H.listSalaryHistory(emp)[0].oldAmount === null && H.listSalaryHistory(emp)[0].changePct === null);
  const raise = H.recordSalaryChange({ userId: emp, kind: "monthly", oldAmount: 15000, newAmount: 16500, effectiveDate: "2026-07-01", reason: "ปรับประจำปี", byUserId: hr });
  const top = H.listSalaryHistory(emp)[0];
  ok("a raise keeps previous → new, the effective date, reason, who and the percentage", raise != null && top.oldAmount === 15000 && top.newAmount === 16500 && top.effectiveDate === "2026-07-01" && top.reason === "ปรับประจำปี" && top.recordedByName === "hr" && top.changePct === 10);
  ok("the same amount records nothing", H.recordSalaryChange({ userId: emp, kind: "monthly", oldAmount: 16500, newAmount: 16500, effectiveDate: "2026-08-01", byUserId: hr }) === null && H.listSalaryHistory(emp).length === 2);
  ok("clearing a rate is not an adjustment", H.recordSalaryChange({ userId: emp, kind: "monthly", oldAmount: 16500, newAmount: null, byUserId: hr }) === null);
  const noDate = H.recordSalaryChange({ userId: emp, kind: "monthly", oldAmount: 16500, newAmount: 17000, byUserId: hr });
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  ok("a missing or malformed effective date falls back to today", H.listSalaryHistory(emp).find((r) => r.id === noDate)!.effectiveDate === today && H.recordSalaryChange({ userId: emp, kind: "monthly", oldAmount: 17000, newAmount: 17500, effectiveDate: "yesterday", byUserId: hr }) != null);
  ok("a decrease shows a negative percentage", (() => { H.recordSalaryChange({ userId: emp2, kind: "hourly", oldAmount: 100, newAmount: 90, effectiveDate: "2026-03-01", byUserId: hr }); return H.listSalaryHistory(emp2)[0].changePct === -10 && H.listSalaryHistory(emp2)[0].kind === "hourly"; })());

  console.log("list order");
  ok("newest effective date first", H.listSalaryHistory(emp).map((r) => r.effectiveDate).join() === [...H.listSalaryHistory(emp).map((r) => r.effectiveDate)].sort().reverse().join());
  ok("one person's history is not another's", H.listSalaryHistory(emp2).length === 1);

  console.log("past adjustments typed in by hand");
  const past = H.addManualSalaryChange({ userId: emp, kind: "monthly", oldAmount: 14000, newAmount: 15000, effectiveDate: "2025-07-01", reason: "ย้อนหลัง", byUserId: hr });
  ok("a past adjustment can be added and is marked as manual", H.listSalaryHistory(emp).find((r) => r.id === past)!.source === "manual");
  ok("the current salary of the person is not touched by history entries", (db.prepare("SELECT monthly_salary AS m FROM users WHERE id = ?").get(emp) as { m: number | null }).m === null);
  ok("bad date / amounts / unknown person are refused", code(() => H.addManualSalaryChange({ userId: emp, kind: "monthly", oldAmount: 1, newAmount: 2, effectiveDate: "2025-13-45", byUserId: hr })) === "invalid_date"
    && code(() => H.addManualSalaryChange({ userId: emp, kind: "monthly", oldAmount: 1, newAmount: 0, effectiveDate: "2025-01-01", byUserId: hr })) === "invalid_amount"
    && code(() => H.addManualSalaryChange({ userId: 999, kind: "monthly", oldAmount: 1, newAmount: 2, effectiveDate: "2025-01-01", byUserId: hr })) === "not_found"
    && code(() => H.addManualSalaryChange({ userId: emp, kind: "monthly", oldAmount: 5, newAmount: 5, effectiveDate: "2025-01-01", byUserId: hr })) === "no_change");
  ok("only hand-typed rows can be deleted; rows made by editing stay as the audit trail", H.deleteSalaryChange(first!, emp) === false && H.deleteSalaryChange(past, emp) === true && H.deleteSalaryChange(past, emp2) === false);

  console.log("applying a recorded adjustment as the current rate");
  const e3 = mk("emp3");
  db.prepare("UPDATE users SET monthly_salary = 12000 WHERE id = ?").run(e3);
  const oldRow = H.addManualSalaryChange({ userId: e3, kind: "monthly", oldAmount: 10000, newAmount: 12000, effectiveDate: "2026-06-01", byUserId: hr });
  const newRow = H.addManualSalaryChange({ userId: e3, kind: "monthly", oldAmount: 12000, newAmount: 13500, effectiveDate: "2026-12-01", byUserId: hr });
  ok("an older record cannot be applied (it would roll the pay back)", code(() => H.applySalaryChange(oldRow, e3)) === "not_latest");
  const fut = H.addManualSalaryChange({ userId: emp2, kind: "monthly", oldAmount: 1, newAmount: 2, effectiveDate: "2099-01-01", byUserId: hr });
  ok("a future-dated record is refused", code(() => H.applySalaryChange(fut, emp2)) === "invalid_date");
  ok("another person's row is not found", code(() => H.applySalaryChange(newRow, emp)) === "not_found");
  const r = H.applySalaryChange(newRow, e3);
  ok("the newest record becomes the current salary", r.amount === 13500 && (db.prepare("SELECT monthly_salary AS m FROM users WHERE id = ?").get(e3) as { m: number }).m === 13500);

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall salary-history checks passed");
})();
