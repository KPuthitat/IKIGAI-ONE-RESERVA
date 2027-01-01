// A break-skip day: the daily table's OT must equal the pay run's OT (owner 2027-01-02). Run: node --import tsx scripts/test-leave-running-balance.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-leave-running-balance.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const { buildLineBreakdown } = await import("../src/lib/payroll-breakdown");
  const { computePayrollPeriod } = await import("../src/lib/payroll-compute");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employment_type,track_attendance,monthly_salary) VALUES ('ft','x','ft','staff','active','ft',1,15000)").run().lastInsertRowid);
  db.prepare("INSERT INTO leave_requests (user_id,type,date_from,date_to,days,status) VALUES (?,?,?,?,?,'approved')").run(u, "annual", "2027-03-02", "2027-03-03", 2);
  const pid = Number(db.prepare("INSERT INTO payroll_periods (cycle,period_start,period_end,pay_date,status,branch_id,target,data_source) VALUES ('monthly','2027-03-01','2027-03-31','2027-04-05','draft',NULL,'ft','auto')").run().lastInsertRowid);
  computePayrollPeriod(db, pid);
  const bd = buildLineBreakdown(db, pid, u)!;
  const n = (d: string) => bd.days.find((x) => x.date === d)?.pairs[0]?.leaveNote ?? "";
  const left = (t: string) => Number(/คงเหลือ ([\d.]+)/.exec(t)?.[1] ?? NaN);
  ok("both days of the 2-day request have a note", n("2027-03-02") !== "" && n("2027-03-03") !== "");
  ok("the first day shows one more day left than the second", left(n("2027-03-02")) === left(n("2027-03-03")) + 1);
  db.prepare("INSERT INTO leave_requests (user_id,type,date_from,date_to,days,status) VALUES (?,?,?,?,?,'approved')").run(u, "unpaid", "2027-03-10", "2027-03-10", 1);
  computePayrollPeriod(db, pid);
  const bd2 = buildLineBreakdown(db, pid, u)!;
  ok("the deduction is explained: 1 unpaid day = 500 and the request is listed", bd2.unpaidDeduction.amount === 500 && bd2.unpaidDeduction.days === 1 && bd2.unpaidDeduction.requests.length === 1 && bd2.unpaidDeduction.requests[0].from === "2027-03-10");
  ok("the first period had no deduction", bd.unpaidDeduction.amount === 0 && bd.unpaidDeduction.requests.length === 0);
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
