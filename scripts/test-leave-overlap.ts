// A person cannot file a second leave for a date that already has one; cancelling an approved leave refreshes the draft pay line (owner 2027-01-02).
// Run: node --import tsx scripts/test-leave-overlap.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-leave-overlap.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const { leaveOverlap } = await import("../src/lib/leave-overlap");
  const { refreshAfterLeaveCancel } = await import("../src/lib/leave-realloc");
  const { computePayrollPeriod } = await import("../src/lib/payroll-compute");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employment_type,track_attendance,monthly_salary,hire_date) VALUES ('ft','x','ft','staff','active','ft',1,15000,'2020-01-01')").run().lastInsertRowid);
  const D = "2027-03-10";
  const ins = (days: number, hours: number | null, status = "approved") => Number(db.prepare("INSERT INTO leave_requests (user_id,type,date_from,date_to,days,hours,status) VALUES (?,?,?,?,?,?,?)").run(u, "unpaid", D, D, days, hours, status).lastInsertRowid);
  const a = ins(0.25, 2);
  ok("a full day on top of a 2-hour leave is refused (1.25 days)", leaveOverlap(u, D, D, 1, null) !== null);
  ok("even another 2 hours on the same date is refused (no second leave on a day)", leaveOverlap(u, D, D, 0.25, 2) !== null);
  ok("a different date is fine", leaveOverlap(u, "2027-03-11", "2027-03-11", 1, null) === null);
  ok("a range that touches the date is checked too", leaveOverlap(u, "2027-03-09", "2027-03-11", 3, null) !== null);
  ok("a request being revised is not counted against itself", leaveOverlap(u, D, D, 1, null, a) === null);
  const pid = Number(db.prepare("INSERT INTO payroll_periods (cycle,period_start,period_end,pay_date,status,branch_id,target,data_source) VALUES ('monthly','2027-03-01','2027-03-31','2027-04-05','draft',NULL,'ft','auto')").run().lastInsertRowid);
  const b = ins(1, null);   // the duplicate that was filed later and approved
  computePayrollPeriod(db, pid);
  const ded = () => (db.prepare("SELECT unpaid_leave_deduction AS d FROM payroll_lines WHERE period_id = ? AND user_id = ?").get(pid, u) as { d: number }).d;
  ok("both counted: 1.25 days = 625", ded() === 625);
  db.prepare("UPDATE leave_requests SET status = 'cancelled' WHERE id = ?").run(b);
  refreshAfterLeaveCancel(b);
  ok("after cancelling the full-day duplicate the line is recomputed: 0.25 day = 125", ded() === 125);
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
