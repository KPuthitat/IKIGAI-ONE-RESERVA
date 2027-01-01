// A break-skip day: the daily table's OT must equal the pay run's OT (owner 2027-01-02). Run: node --import tsx scripts/test-realloc-revert.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-realloc-revert.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const { reallocateUnpaid, revertRealloc, setLeaveHours, ReallocError } = await import("../src/lib/leave-realloc");
  const { leaveBalanceForYear } = await import("../src/lib/leave");
  const { computePayrollPeriod } = await import("../src/lib/payroll-compute");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const adm = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('adm','x','adm','admin','active')").run().lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employment_type,track_attendance,monthly_salary,hire_date) VALUES ('ft','x','ft','staff','active','ft',1,15000,'2020-01-01')").run().lastInsertRowid);
  const lid = Number(db.prepare("INSERT INTO leave_requests (user_id,type,date_from,date_to,days,status) VALUES (?,?,?,?,?,'approved')").run(u, "unpaid", "2027-03-10", "2027-03-10", 1).lastInsertRowid);
  const pid = Number(db.prepare("INSERT INTO payroll_periods (cycle,period_start,period_end,pay_date,status,branch_id,target,data_source) VALUES ('monthly','2027-03-01','2027-03-31','2027-04-05','draft',NULL,'ft','auto')").run().lastInsertRowid);
  computePayrollPeriod(db, pid);
  const ded = () => (db.prepare("SELECT unpaid_leave_deduction AS d FROM payroll_lines WHERE period_id = ? AND user_id = ?").get(pid, u) as { d: number }).d;
  ok("unpaid day: 500 deducted", ded() === 500);
  const types = ["annual", "personal"];
  let to = ""; for (const t of types) { try { reallocateUnpaid(lid, t, adm, ""); to = t; break; } catch { /* no balance for this type */ } }
  ok("moved onto a paid leave type", to !== "" && ded() === 0);
  const usedAfter = leaveBalanceForYear(u, to, "2027")!.used;
  const res = revertRealloc(lid, adm);
  ok("reverting puts the deduction back (500) on the draft line", ded() === 500 && res.toLabel === "ลาไม่รับค่าจ้าง");
  ok("the leave is unpaid again and the paid balance is given back", (db.prepare("SELECT type FROM leave_requests WHERE id = ?").get(lid) as { type: string }).type === "unpaid" && leaveBalanceForYear(u, to, "2027")!.used < usedAfter);
  let code = ""; try { revertRealloc(lid, adm); } catch (e) { code = (e as InstanceType<typeof ReallocError>).code; }
  ok("an unpaid leave that was never moved cannot be reverted", code === "not_unpaid");
  reallocateUnpaid(lid, to, adm, "");
  ok("it can be moved again after a revert", ded() === 0);
  revertRealloc(lid, adm);
  const h = setLeaveHours(lid, 2, adm);
  ok("the day is corrected to 2 hours (0.25 day)", h.days === 0.25 && (db.prepare("SELECT hours, days FROM leave_requests WHERE id = ?").get(lid) as { hours: number; days: number }).hours === 2);
  ok("the deduction follows the real hours: 2 hours = 15000/30/4 = 125", ded() === 125);
  let c2 = ""; try { setLeaveHours(lid, 9, adm); } catch (e) { c2 = (e as InstanceType<typeof ReallocError>).code; }
  ok("more than 8 hours is refused", c2 === "bad_type");
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
