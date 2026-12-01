// 50 ทวิ figures. Run: node --import tsx scripts/test-wht-cert-data.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-wht-cert-data.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const W = await import("../src/lib/wht-cert-data");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const near = (a: number, b: number) => Math.abs(a - b) < 0.011;

  const co = Number(db.prepare("INSERT INTO companies (name_th, tax_id, address) VALUES ('บริษัท ก จำกัด','0105500000000','1 ถนนก กรุงเทพ')").run().lastInsertRowid);
  const co2 = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บริษัท ข จำกัด')").run().lastInsertRowid);
  const b1 = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('a','A',?)").run(co).lastInsertRowid);
  const b2 = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('b','B',?)").run(co2).lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employee_code,title_prefix,national_id,house_address,house_province,house_postcode,receives_service_charge,is_test_account,hire_date) VALUES ('u','x','สมชาย ใจดี','staff','active','E1','นาย','1100000000000','11/1 หมู่ 1','นนทบุรี','11000',1,0,'2026-01-01')").run().lastInsertRowid);
  const noaddr = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employee_code,receives_service_charge,is_test_account) VALUES ('n','x','ไม่มีที่อยู่','staff','active','E2',1,0)").run().lastInsertRowid);
  for (const x of [u, noaddr]) db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?,?)").run(x, b1);

  const period = (cycle: string, start: string, pay: string, status: string, branch: number) => Number(db.prepare("INSERT INTO payroll_periods (cycle, period_start, period_end, pay_date, status, branch_id) VALUES (?,?,?,?,?,?)").run(cycle, start, start, pay, status, branch).lastInsertRowid);
  const line = (pid: number, uid: number, v: { base: number; ot?: number; svc?: number; tax: number; sso: number; special?: number }) =>
    db.prepare("INSERT INTO payroll_lines (period_id, user_id, display_name, base_pay, ot_pay, service_charge, other_additions, gross_pay, sso_amount, tax_amount, net_pay, special_payment) VALUES (?,?,?,?,?,?,0,?,?,?,0,?)")
      .run(pid, uid, "x", v.base, v.ot ?? 0, v.svc ?? 0, v.base + (v.ot ?? 0) + (v.svc ?? 0), v.sso, v.tax, v.special ?? 0);
  line(period("monthly", "2026-01-01", "2026-01-31", "paid", b1), u, { base: 20000, ot: 500, svc: 999, tax: 400, sso: 750 });   // monthly: the line's own service charge is ignored (paid via SVC payout)
  line(period("weekly", "2026-02-02", "2026-02-07", "paid", b1), u, { base: 3000, svc: 200, tax: 0, sso: 150 });               // weekly: service charge rides in the round
  line(period("monthly", "2026-03-01", "2026-03-31", "finalized", b1), u, { base: 99999, tax: 9999, sso: 750 });               // not paid yet → excluded
  line(period("monthly", "2025-12-01", "2025-12-31", "paid", b1), u, { base: 77777, tax: 777, sso: 750 });                      // other year → excluded
  line(period("monthly", "2026-01-01", "2026-01-31", "paid", b2), u, { base: 5000, tax: 50, sso: 0 });                          // paid by ANOTHER company → not on this certificate

  const c = W.buildWhtCert(u, co, 2026, { today: "2027-01-05" })!;
  ok("salary = every PAID round of this company in the year (monthly 20,500 + weekly 3,200 incl. its service charge)", near(c.salary.paid, 23700) && near(c.salary.tax, 400));
  ok("social security adds up", near(c.sso, 900));
  ok("unpaid rounds, other years and other companies are left out", c.parts.length === 2);
  ok("form data: payer, payee with the profile address, ภ.ง.ด.1ก, row 1, issue date in Thai", !!c.data && c.data.payer.name === "บริษัท ก จำกัด" && c.data.payee.taxId === "1100000000000" && c.data.payee.address === "11/1 หมู่ 1 นนทบุรี 11000" && c.data.form === "pnd1a" && c.data.rows[0].code === "1" && c.data.issued.year === "2570" && c.data.issued.month === "มกราคม");
  ok("the paid-dates text is a range", c.data!.rows[0].paidDates === "ม.ค. – ก.พ. 2569");
  ok("no warnings for a complete person", c.warnings.length === 0);

  const other = W.buildWhtCert(u, co2, 2026)!;
  ok("the other company issues its own certificate from its own money only", near(other.salary.paid, 5000) && near(other.salary.tax, 50));
  ok("a person with no payments gets no certificate", W.buildWhtCert(noaddr, co, 2026)!.data === null);
  db.prepare("INSERT INTO payroll_lines (period_id, user_id, display_name, base_pay, gross_pay, net_pay) SELECT id, ?, 'x', 100, 100, 100 FROM payroll_periods WHERE status='paid' AND branch_id=? AND pay_date='2026-01-31'").run(noaddr, b1);
  const w = W.buildWhtCert(noaddr, co, 2026)!;
  ok("missing national id and address are flagged", w.warnings.some((x) => x.includes("เลขบัตร")) && w.warnings.some((x) => x.includes("ที่อยู่")));
  ok("the company without a tax id / address is flagged", other.warnings.some((x) => x.includes("เลขประจำตัวผู้เสียภาษี")) && other.warnings.some((x) => x.includes("ที่อยู่")));

  console.log("service charge");
  const sh = Number(db.prepare("INSERT INTO shift_codes (branch_id, code, name, start_time, end_time, kind) VALUES (?, 'M', 'เช้า', '09:00', '18:00', 'work')").run(b1).lastInsertRowid);
  const pos = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'p')").run(b1).lastInsertRowid);
  const day = "2026-10-10";
  db.prepare("INSERT INTO roster_assignments (branch_id, position_id, user_id, assignment_date, shift_code_id) VALUES (?,?,?,?,?)").run(b1, pos, u, day, sh);
  const ts = (t: string) => new Date(`${day}T${t}:00+07:00`).toISOString();
  db.prepare("INSERT INTO time_entries (user_id, branch_id, ts, type) VALUES (?,?,?,'in')").run(u, b1, ts("09:00"));
  db.prepare("INSERT INTO time_entries (user_id, branch_id, ts, type) VALUES (?,?,?,'out')").run(u, b1, ts("18:00"));
  db.prepare("INSERT INTO daily_service_charge (branch_id, date, amount_baht, entered_by_user_id, entered_at) VALUES (?,?,?,?,?)").run(b1, day, 1000, u, new Date().toISOString());
  db.prepare("UPDATE users SET salary_tax_mode = 'wht' WHERE id = ?").run(u);
  db.prepare("INSERT INTO svc_payout_batches (branch_id, year_month, status) VALUES (?, '2026-10', 'finalized')").run(b1);
  let s = W.buildWhtCert(u, co, 2026)!;
  ok("a finalized-but-unpaid SVC batch is not counted and the admin is warned", s.svc.paid === 0 && s.warnings.some((x) => x.includes("2026-10")));
  db.prepare("UPDATE svc_payout_batches SET status = 'paid' WHERE branch_id = ? AND year_month = '2026-10'").run(b1);
  s = W.buildWhtCert(u, co, 2026)!;
  ok("a PAID batch whose transfer date (20 Nov) is in the year counts: 600 pool, 3 % withheld", near(s.svc.paid, 600) && near(s.svc.tax, 18) && s.data!.rows.some((r) => r.code === "6"));
  ok("the SVC of October is not in the next tax year", W.buildWhtCert(u, co, 2027)!.svc.paid === 0);

  console.log("release");
  ok("not released by default", !W.isWhtYearReleased(co, 2026) && W.releasedCertsForUser(u).length === 0);
  W.setWhtYearReleased(co, 2026, true, u);
  ok("after release the employee sees their own certificate (only where they were paid)", W.releasedCertsForUser(u).length === 1 && W.releasedCertsForUser(u)[0].companyId === co && W.releasedCertsForUser(noaddr).length === 1);
  W.setWhtYearReleased(co, 2026, false, u);
  ok("released can be switched off", !W.isWhtYearReleased(co, 2026));

  const list = W.listWhtCerts(co, 2026);
  ok("the admin list numbers the certificates and holds only people paid by the company", list.length === 2 && list[0].data!.sequenceNo === "1" && list[1].data!.sequenceNo === "2");

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall wht-cert data checks passed");
})();
