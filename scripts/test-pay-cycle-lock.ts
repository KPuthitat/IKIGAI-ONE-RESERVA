// Backdated OT / break must not go past the pay cycle (owner 2026-12-11). Run: node --import tsx scripts/test-pay-cycle-lock.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-pay-cycle-lock.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const C = await import("../src/lib/pay-cycle-lock");
  const O = await import("../src/lib/ot-file");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บริษัททดสอบ')").run().lastInsertRowid);
  const br = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('b','NAMA',?)").run(co).lastInsertRowid);
  const mk = (u: string, et: string, pc: string | null) => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employment_type,pay_cycle) VALUES (?,?,?,?,?,?,?)").run(u, "x", u, "staff", "active", et, pc).lastInsertRowid);
  const pt = mk("pt", "pt", null), ft = mk("ft", "ft", "monthly");
  const chk = (u: number, w: string, today: string) => C.payCycleCheck(db, { userId: u, branchId: br, workDate: w, today });

  // part-time: weekly Mon–Sun, paid the Monday after (company default weekday = Monday)
  const w = chk(pt, "2027-03-10", "2027-03-12");            // Wed 10 Mar → week 8–14, paid Mon 15
  ok("PT weekly: the week is Mon 8 – Sun 14 and it is paid on Mon 15", w.cycle === "weekly" && w.periodStart === "2027-03-08" && w.periodEnd === "2027-03-14" && w.payDate === "2027-03-15");
  ok("PT: still open until the pay date itself", !chk(pt, "2027-03-10", "2027-03-15").closed);
  ok("PT: closed the day after the pay date (no retroactive pay)", chk(pt, "2027-03-10", "2027-03-16").closed);
  ok("PT: a Sunday belongs to the week that ends on it", chk(pt, "2027-03-14", "x").periodStart === "2027-03-08" && chk(pt, "2027-03-14", "x").payDate === "2027-03-15");
  ok("a request for today or the future is never closed", !chk(pt, "2027-03-20", "2027-03-20").closed && !chk(pt, "2027-03-25", "2027-03-20").closed);

  db.prepare("UPDATE companies SET pay_cycle_weekday = 4 WHERE id = ?").run(co);   // pays on Thursday
  ok("the company's pay weekday is respected (Thursday → 18 Mar)", chk(pt, "2027-03-10", "x").payDate === "2027-03-18" && !chk(pt, "2027-03-10", "2027-03-18").closed && chk(pt, "2027-03-10", "2027-03-19").closed);
  db.prepare("UPDATE companies SET pay_cycle_weekday = 1 WHERE id = ?").run(co);

  // full-time: calendar month, paid on the 5th of the next month
  const f = chk(ft, "2027-02-20", "2027-03-01");
  ok("FT monthly: February is paid on 5 March", f.cycle === "monthly" && f.periodStart === "2027-02-01" && f.periodEnd === "2027-02-28" && f.payDate === "2027-03-05" && !f.closed);
  ok("FT: open on the 5th, closed from the 6th", !chk(ft, "2027-02-20", "2027-03-05").closed && chk(ft, "2027-02-20", "2027-03-06").closed);
  ok("FT: December rolls to 5 January of the next year", chk(ft, "2026-12-15", "x").payDate === "2027-01-05");

  // a real payroll round: finalized/paid closes at once; its pay date overrides the computed one
  db.prepare("INSERT INTO payroll_periods (cycle, period_start, period_end, pay_date, status) VALUES ('weekly','2027-03-08','2027-03-14','2027-03-20','draft')").run();
  ok("a real round's pay date overrides the computed one (20 Mar)", chk(pt, "2027-03-10", "x").payDate === "2027-03-20" && !chk(pt, "2027-03-10", "2027-03-19").closed);
  db.prepare("UPDATE payroll_periods SET status = 'finalized'").run();
  ok("a finalized round closes the day immediately, even before its pay date", chk(pt, "2027-03-10", "2027-03-11").closed);
  db.prepare("UPDATE payroll_periods SET status = 'cancelled'").run();
  ok("a cancelled round is ignored", chk(pt, "2027-03-10", "2027-03-11").payDate === "2027-03-15" && !chk(pt, "2027-03-10", "2027-03-11").closed);

  // the OT form refuses it with a clear message (and break requests too)
  const realNow = Date.now;
  Date.now = () => new Date("2027-03-20T10:00:00+07:00").getTime();
  const r = O.fileOtRequest(db, { userId: pt, branchId: br, kind: "after", workDate: "2027-03-10", until: "21:00", reason: "ลืมกดขอ ทำจริง" });
  ok("a past-cycle OT request is refused as pay_cycle_closed with the pay date in the message", !r.ok && r.error === "pay_cycle_closed" && /เกินรอบจ่าย/.test(r.message ?? "") && /15 มีนาคม 2570/.test(r.message ?? ""));
  const rb = O.fileOtRequest(db, { userId: pt, branchId: br, kind: "break", workDate: "2027-03-10", reason: "ลืมกดขอ ทำจริง" });
  ok("a past-cycle break request is refused too", !rb.ok && rb.error === "pay_cycle_closed");
  Date.now = realNow;

  cleanup();
  if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
  console.log("\nall passed");
})();
