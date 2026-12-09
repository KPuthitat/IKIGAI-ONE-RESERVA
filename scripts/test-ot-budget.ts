// OT against the labour budget (owner 2026-12-09). Run: node --import tsx scripts/test-ot-budget.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-ot-budget.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const O = await import("../src/lib/ot-budget");
  const B = await import("../src/lib/budget-plan");
  const S = await import("../src/lib/salesa-db");
  const PC = await import("../src/lib/payroll-compute");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  const branch = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('nama','NAMA')").run().lastInsertRowid);
  const mk = (u: string, et: string, extra: Record<string, unknown>) => {
    const cols = ["username", "password_hash", "display_name", "role", "status", "employment_type", ...Object.keys(extra)];
    const id = Number(db.prepare(`INSERT INTO users (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(u, "x", u, "staff", "active", et, ...Object.values(extra)).lastInsertRowid);
    db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?,?)").run(id, branch);
    return id;
  };
  const ft = mk("ft1", "ft", { monthly_salary: 30000 }), pt = mk("pt1", "pt", { hourly_rate: 60 });
  const pos = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'ครัว')").run(branch).lastInsertRowid);
  const pos2 = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'บริการ')").run(branch).lastInsertRowid);
  const shift = Number(db.prepare("INSERT INTO shift_codes (branch_id, code, start_time, end_time) VALUES (?, 'D', '09:00', '17:00')").run(branch).lastInsertRowid);
  // a future month so every day is "ahead": FT rostered 20 days here, PT 10 days × 8 h
  const ym = "2027-03", today = "2027-02-10";
  for (let d = 1; d <= 20; d++) db.prepare("INSERT INTO roster_assignments (branch_id, assignment_date, position_id, user_id, shift_code_id) VALUES (?,?,?,?,?)").run(branch, `${ym}-${String(d).padStart(2, "0")}`, pos, ft, shift);
  for (let d = 1; d <= 10; d++) db.prepare("INSERT INTO roster_assignments (branch_id, assignment_date, position_id, user_id, shift_code_id) VALUES (?,?,?,?,?)").run(branch, `${ym}-${String(d).padStart(2, "0")}`, pos2, pt, shift);

  const settings = PC.loadPayrollSettings(db, branch);
  const none = O.otBudget(branch, ym, today);
  ok("no sales target and no sales → no budget and no headroom (the panel says why)", none.colBudget === null && none.headroom === null && none.basis.source === "none");

  S.setMonthlyTarget(branch, 500000);
  B.setPlanPct(branch, "2027", "COL", 30);
  const b = O.otBudget(branch, ym, today);
  ok("labour budget = COL% × the month's sales base (target for a future month): 30% × 500,000 = 150,000", b.colBudget === 150000 && b.colPct === 30 && b.basis.source === "target");
  ok("full-timer's salary counts fully when all their rostered days are at this branch", b.base.ft === 30000);
  ok("part-timer's cost = scheduled hours (8h minus the break rule) × the hourly rate", (() => { const g = 480, net = g >= settings.break_threshold_minutes ? g - settings.break_deduction_minutes : g; return Math.abs(b.base.pt - 10 * (net / 60) * 60) < 1; })());
  ok("headroom = budget − base labour − OT asked", b.headroom === Math.round((150000 - b.base.total - b.ot.total) * 100) / 100 && b.headroom! > 0);

  const e = O.estimateOt(pt, branch, `${ym}-05`, null, "19:00", settings);
  ok("OT estimate: 2 hours past the 17:00 shift end, priced by the company OT rule", e.minutes === 120 && e.cost === PC.computeOtPay(120, 60, settings) && e.basis === "roster");
  const eFt = O.estimateOt(ft, branch, `${ym}-05`, "07:30", "18:00", settings);
  ok("early start and late end add up (90 min before 09:00 + 60 min after 17:00)", eFt.minutes === 150);
  ok("no shift on that day → the default two hours is used and said so", (() => { const x = O.estimateOt(pt, branch, `${ym}-25`, null, "21:00", settings); return x.minutes === O.DEFAULT_OT_MINUTES && x.basis === "default"; })());

  // OT asked so far reduces the headroom
  db.prepare("INSERT INTO ot_requests (user_id, branch_id, work_date, requested_until, status) VALUES (?,?,?,?, 'approved')").run(pt, branch, `${ym}-05`, "19:00");
  db.prepare("INSERT INTO ot_requests (user_id, branch_id, work_date, requested_until, status) VALUES (?,?,?,?, 'pending')").run(ft, branch, `${ym}-06`, "19:00");
  db.prepare("INSERT INTO ot_requests (user_id, branch_id, work_date, requested_until, status) VALUES (?,?,?,?, 'rejected')").run(ft, branch, `${ym}-07`, "22:00");
  const b2 = O.otBudget(branch, ym, today);
  ok("approved and waiting OT are counted, a rejected one is not", b2.ot.requests === 2 && b2.ot.approved > 0 && b2.ot.pending > 0 && b2.ot.total === Math.round((b2.ot.approved + b2.ot.pending) * 100) / 100);
  ok("headroom shrinks by the OT asked; how many more requests it allows is a whole number", b2.headroom! < b.headroom! && Number.isInteger(b2.moreRequests));

  // a tiny budget makes the same request 'over'
  B.setPlanPct(branch, "2027", "COL", 6);   // 6% × 500,000 = 30,000 — the roster alone already costs more
  const b3 = O.otBudget(branch, ym, today);
  ok("when the roster already uses the whole labour budget the headroom is negative (any OT is over budget)", b3.headroom !== null && b3.headroom < 0 && b3.moreRequests === 0);

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall OT budget checks passed");
})();
