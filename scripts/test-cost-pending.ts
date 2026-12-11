// COG / COL that are not in the books yet (owner 2026-12-11). Run: node --import tsx scripts/test-cost-pending.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-cost-pending.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const X = await import("../src/lib/cost-pending");
  const A = await import("../src/lib/accounta-db");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const near = (a: number, b: number) => Math.abs(a - b) < 0.02;

  // a freshly built test DB can lack columns that production already has (the status-CHECK rebuild); make sure it is there
  if (!(db.prepare("PRAGMA table_info(payroll_periods)").all() as Array<{ name: string }>).some((c) => c.name === "posted_at")) db.exec("ALTER TABLE payroll_periods ADD COLUMN posted_at TEXT");
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บ')").run().lastInsertRowid);
  const br = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('h','HYPO',?)").run(co).lastInsertRowid);
  const mk = (n: string, et: string, hr: number | null, sal: number | null) => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employment_type,hourly_rate,monthly_salary) VALUES (?,?,?,?,?,?,?,?)").run(n, "x", n, "staff", "active", et, hr, sal).lastInsertRowid);
  const pt = mk("pt", "pt", 60, null), ft = mk("ft", "ft", null, 30000), noRate = mk("norate", "pt", null, null);
  const cat = (code: string) => (db.prepare("SELECT name FROM accounta_categories WHERE code = ?").get(code) as { name: string }).name;
  const gd = cat("GD");
  const S = "2026-12-01", E = "2026-12-31", TODAY = "2026-12-11";
  const punch = (u: number, d: string, inT: string, outT: string) => { const i = (t: string) => new Date(`${d}T${t}:00+07:00`).toISOString(); db.prepare("INSERT INTO time_entries (user_id, branch_id, type, ts) VALUES (?,?,?,?)").run(u, br, "in", i(inT)); db.prepare("INSERT INTO time_entries (user_id, branch_id, type, ts) VALUES (?,?,?,?)").run(u, br, "out", i(outT)); };

  // COG: a confirmed bill is booked (not pending), a draft LINE bill and an approved PR are
  db.prepare("INSERT INTO accounta_expenses (branch_id, bill_date, category, amount_total, review_status) VALUES (?,?,?,?, 'confirmed')").run(br, "2026-12-03", gd, 40000);
  db.prepare("INSERT INTO accounta_expenses (branch_id, bill_date, category, amount_total, review_status) VALUES (?,?,?,?, 'draft')").run(br, "2026-12-04", gd, 5000);
  db.prepare("INSERT INTO accounta_expenses (branch_id, bill_date, category, amount_total, review_status) VALUES (?,?,?,?, 'draft')").run(br, "2026-12-04", "", 999);
  const pr = (st: string, total: number) => db.prepare("INSERT INTO purchase_requests (pr_no, branch_id, kind, category, title, status, total, requested_by, needed_date) VALUES (?,?,?,?,?,?,?,?,?)").run(`PR-${Math.random()}`, br, "opex", gd, "t", st, total, pt, "2026-12-08");
  pr("approved", 8000); pr("draft", 7777); pr("closed", 6666); pr("cancelled", 5555);
  const p0 = X.pendingCosts({ branchId: br, start: S, end: E, today: TODAY });
  ok("COG: a draft bill in GD counts (5,000); a draft with no category and a confirmed bill do not", near(p0.cog.find((x) => x.label.includes("รอตรวจ"))?.amount ?? 0, 5000));
  ok("COG: only open PRs are held (approved 8,000) — not draft / closed / cancelled", near(p0.cog.find((x) => x.label.includes("ผูกพัน"))?.amount ?? 0, 8000) && near(p0.cogTotal, 13000));

  // COL: part-timer 3 days × 8h × 60 = 1,440 ; full-timer 2 days = 2 × 30000/30 = 2,000 ; no-rate person flagged
  for (const d of ["2026-12-02", "2026-12-03", "2026-12-04"]) punch(pt, d, "09:00", "17:00");
  for (const d of ["2026-12-02", "2026-12-05"]) punch(ft, d, "09:00", "18:00");
  punch(noRate, "2026-12-06", "09:00", "17:00");
  const p1 = X.pendingCosts({ branchId: br, start: S, end: E, today: TODAY });
  const est = p1.col.find((x) => x.label.includes("ยังไม่มีรอบ"))?.amount ?? 0;
  ok("COL: days with no payroll round are estimated — PT hours × rate (1,440) + FT salary ÷ 30 per day (2,000)", near(est, 3440));
  ok("COL: a person with no rate on file is named, not guessed", p1.noRatePeople.join() === "norate" && p1.notRunDays === 6);
  ok("future days are not estimated", (() => { punch(pt, "2026-12-20", "09:00", "17:00"); return near(X.pendingCosts({ branchId: br, start: S, end: E, today: TODAY }).col.find((x) => x.label.includes("ยังไม่มีรอบ"))?.amount ?? 0, 3440); })());

  // a computed-but-unposted round: its lines count (net+tax+sso) and its days are no longer estimated
  const per = Number(db.prepare("INSERT INTO payroll_periods (cycle, period_start, period_end, pay_date, status, branch_id) VALUES ('weekly','2026-12-01','2026-12-07','2026-12-08','finalized',?)").run(br).lastInsertRowid);
  db.prepare("INSERT INTO payroll_lines (period_id, user_id, display_name, employment_type, net_pay, tax_amount, sso_amount, gross_pay) VALUES (?,?,?,?,?,?,?,?)").run(per, pt, "pt", "pt", 1300, 40, 100, 1440);
  const p2 = X.pendingCosts({ branchId: br, start: S, end: E, today: TODAY });
  const unposted = p2.col.find((x) => x.label.includes("ยังไม่ลงบัญชี"))?.amount ?? 0;
  const ov = 7 / 7;   // the round lies inside December
  ok("COL: an unposted round adds net + WHT + SSO of its lines (1,440)", near(unposted, 1440 * ov));
  ok("its days stop being estimated for that person (only FT 2,000 remains, no double count)", near(p2.col.find((x) => x.label.includes("ยังไม่มีรอบ"))?.amount ?? 0, 2000));
  db.prepare("UPDATE payroll_periods SET posted_at = '2026-12-09T00:00:00Z'").run();
  const p3 = X.pendingCosts({ branchId: br, start: S, end: E, today: TODAY });
  ok("once the round is POSTED it is in the books: not pending any more, and still not re-estimated", !p3.col.some((x) => x.label.includes("ยังไม่ลงบัญชี")) && near(p3.col.find((x) => x.label.includes("ยังไม่มีรอบ"))?.amount ?? 0, 2000));
  db.prepare("UPDATE payroll_periods SET status = 'cancelled', posted_at = NULL").run();
  ok("a cancelled round is ignored (its days are estimated again)", near(X.pendingCosts({ branchId: br, start: S, end: E, today: TODAY }).col.find((x) => x.label.includes("ยังไม่มีรอบ"))?.amount ?? 0, 3440));

  // wired into the 100% rule only when asked for
  const r = A.costRuleBreakdown({ branchId: br, start: S, end: E, sales: 100000, withPending: true });
  ok("costRuleBreakdown carries the pending pieces when asked, and not otherwise", !!r.pending && r.pending.cogTotal === 13000 && A.costRuleBreakdown({ branchId: br, start: S, end: E, sales: 100000 }).pending === undefined);
  // ── real-time labour in the budget numbers (actualByKey feeds the budget boxes, the month budget of COL PRs, the OT envelope)
  const BP = await import("../src/lib/budget-plan");
  const act = BP.actualByKey(br, "2026-12", TODAY);
  ok("the month's COL actual counts the labour of days already worked (time clock), not only posted payroll (PT 1,440 + FT 2,000 here)", Math.abs((act.COL ?? 0) - 3440) < 0.02);
  const per2 = per;   // re-open the round from before as a paid + posted one
  db.prepare("UPDATE payroll_periods SET status = 'paid', posted_at = '2026-12-09T00:00:00Z' WHERE id = ?").run(per2);
  const lb = (db.prepare("SELECT name FROM accounta_categories WHERE code = 'LB'").get() as { name: string }).name;
  db.prepare("INSERT INTO accounta_expenses (branch_id, bill_date, category, amount_total, review_status, payroll_period_id, is_fixed) VALUES (?,?,?,?, 'confirmed', ?, 1)").run(br, "2026-12-08", lb, 1440, per2);
  const act2 = BP.actualByKey(br, "2026-12", TODAY);
  ok("once the round is posted its days are covered: posted 1,440 + FT estimate 2,000 = 3,440 — nothing counted twice", Math.abs((act2.COL ?? 0) - 3440) < 0.02);
  ok("a month in the future has no accrual", (BP.actualByKey(br, "2027-02", TODAY).COL ?? 0) === 0);

  cleanup();
  if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
  console.log("\nall passed");
})();
