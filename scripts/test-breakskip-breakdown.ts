// A break-skip day: the daily table's OT must equal the pay run's OT (owner 2027-01-02). Run: node --import tsx scripts/test-breakskip-breakdown.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-breakskip-breakdown.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const { buildLineBreakdown } = await import("../src/lib/payroll-breakdown");
  const { computePayrollPeriod } = await import("../src/lib/payroll-compute");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const iso = (d: string, hhmm: string) => new Date(`${d}T${hhmm}:00+07:00`).toISOString();
  const br = Number(db.prepare("INSERT INTO branches (slug,name) VALUES ('bs','NAMA')").run().lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employment_type,track_attendance,monthly_salary) VALUES ('ft','x','ft','staff','active','ft',1,15000)").run().lastInsertRowid);
  db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?, ?)").run(u, br);
  const sh = Number(db.prepare("INSERT INTO shift_codes (branch_id,code,name,start_time,end_time,break_start,break_end) VALUES (?,?,?,?,?,?,?)").run(br, "FD-11", "FD-11", "11:00", "20:00", "12:00", "13:00").lastInsertRowid);
  const pos = Number(db.prepare("INSERT INTO roster_positions (branch_id,title) VALUES (?,?)").run(br, "P1").lastInsertRowid);
  const D = "2027-03-10";
  db.prepare("INSERT INTO roster_assignments (branch_id,assignment_date,position_id,user_id,shift_code_id) VALUES (?,?,?,?,?)").run(br, D, pos, u, sh);
  for (const [t, h] of [["in", "11:00"], ["out", "20:00"]] as const) db.prepare("INSERT INTO time_entries (user_id,type,ts,branch_id) VALUES (?,?,?,?)").run(u, t, iso(D, h), br);
  db.prepare("INSERT INTO break_skip_requests (user_id, branch_id, work_date, status) VALUES (?,?,?,'approved')").run(u, br, D);
  const pid = Number(db.prepare("INSERT INTO payroll_periods (cycle,period_start,period_end,pay_date,status,branch_id,target,data_source) VALUES ('monthly','2027-03-01','2027-03-31','2027-04-05','draft',NULL,'ft','auto')").run().lastInsertRowid);
  computePayrollPeriod(db, pid);
  const line = db.prepare("SELECT ot_pay FROM payroll_lines WHERE period_id = ? AND user_id = ?").get(pid, u) as { ot_pay: number };
  const bd = buildLineBreakdown(db, pid, u)!;
  const day = bd.days.find((d) => d.date === D)!;
  ok("the pay run pays the skipped break as 1h OT (100)", line.ot_pay === 100);
  ok("the daily table shows the same OT (60 min, 100 baht)", day.otMinutes === 60 && day.otPay === 100);
  ok("the day says how much of the lunch break was worked (60 min) so it can be shown as OT", day.breakSkipMin === 60);
  ok("no gap between the saved OT and the table", bd.otGap === 0);
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
