// Approved ลาไม่รับค่าจ้าง is deducted in the payroll round (FT: salary/30 per day) unless it was allocated to another leave type. Run: node --import tsx scripts/test-unpaid-leave-payroll.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-unpaid-leave-payroll.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const { computePayrollPeriod, recomputeLine } = await import("../src/lib/payroll-compute");
  const { reallocateUnpaid } = await import("../src/lib/leave-realloc");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const admin = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('a','x','แอดมิน','admin','active')").run().lastInsertRowid);
  const ft = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employment_type,track_attendance,monthly_salary,pay_cycle,hire_date) VALUES ('f','x','พนักงาน','staff','active','ft',1,30000,'monthly','2024-01-01')").run().lastInsertRowid);
  const lv = (type: string, d: string) => Number(db.prepare("INSERT INTO leave_requests (user_id, type, date_from, date_to, days, status) VALUES (?, ?, ?, ?, 1, 'approved')").run(ft, type, d, d).lastInsertRowid);
  const unpaid = lv("unpaid", "2026-12-08");
  lv("sick", "2026-12-04");
  const pid = Number(db.prepare("INSERT INTO payroll_periods (cycle,period_start,period_end,pay_date,status,branch_id,target,data_source) VALUES ('monthly','2026-12-01','2026-12-31','2027-01-05','draft',NULL,'ft','auto')").run().lastInsertRowid);
  const row = () => db.prepare("SELECT unpaid_leave_days, unpaid_leave_deduction, leave_days, gross_pay FROM payroll_lines WHERE period_id = ? AND user_id = ?").get(pid, ft) as { unpaid_leave_days: number; unpaid_leave_deduction: number; leave_days: number; gross_pay: number } | undefined;

  computePayrollPeriod(db, pid);
  let r = row()!;
  ok("1 unpaid day deducts salary/30 = 1,000 and is counted once", r.unpaid_leave_days === 1 && r.unpaid_leave_deduction === 1000);
  ok("the paid sick day is not counted as unpaid; leave_days counts only paid leave", r.leave_days === 1);
  const gross1 = r.gross_pay;
  recomputeLine(db, pid, ft);
  r = row()!;
  ok("a single-line recompute keeps the deduction", r.unpaid_leave_deduction === 1000 && r.gross_pay === gross1);

  const res = reallocateUnpaid(unpaid, "annual", admin, "ยังเหลือพักร้อน");
  r = row()!;   // no "คำนวณใหม่" — the allocation recomputes the draft line itself
  ok("the result says from what to what, and how much deduction was lifted", res.fromLabel === "ลาไม่รับค่าจ้าง" && res.toLabel === "ลาพักร้อน" && res.deductionRestored === 1000 && res.recomputedPeriods.length === 1);
  ok("after allocating it to annual leave nothing is deducted and it counts as paid leave", r.unpaid_leave_days === 0 && r.unpaid_leave_deduction === 0 && r.leave_days === 2);
  ok("gross pay is 1,000 higher than while it was deducted", Math.abs(r.gross_pay - gross1 - 1000) < 1);
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
