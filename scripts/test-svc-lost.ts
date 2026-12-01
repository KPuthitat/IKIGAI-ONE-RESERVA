// How much SVC did the leaked days cost? Run: node --import tsx scripts/test-svc-lost.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-svc-lost.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const L = await import("../src/lib/svc-leak-check");
  const SC = await import("../src/lib/service-charge");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const near = (a: number, b: number) => Math.abs(a - b) < 0.011;

  const hypo = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('hy','HYPO')").run().lastInsertRowid);
  const mk = (u: string, code: string) => { const id = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employee_code,receives_service_charge,is_test_account) VALUES (?,?,?,'staff','active',?,1,0)").run(u, "x", u, code).lastInsertRowid); db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?,?)").run(id, hypo); return id; };
  const a = mk("alice", "E1"), b = mk("bob", "E2");
  const work = Number(db.prepare("INSERT INTO shift_codes (branch_id, code, name, start_time, end_time, kind) VALUES (?, 'M', 'เช้า', '09:00', '18:00', 'work')").run(hypo).lastInsertRowid);
  const pos = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'หน้าร้าน')").run(hypo).lastInsertRowid);
  const pos2 = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'ครัว')").run(hypo).lastInsertRowid);
  const roster = (uid: number, date: string, p = pos) => db.prepare("INSERT INTO roster_assignments (branch_id, position_id, user_id, assignment_date, shift_code_id) VALUES (?,?,?,?,?)").run(hypo, p, uid, date, work);
  const clock = (uid: number, date: string, i: string, o: string | null) => { const ts = (t: string) => new Date(`${date}T${t}:00+07:00`).toISOString(); db.prepare("INSERT INTO time_entries (user_id, branch_id, ts, type) VALUES (?,?,?,'in')").run(uid, hypo, ts(i)); if (o) db.prepare("INSERT INTO time_entries (user_id, branch_id, ts, type) VALUES (?,?,?,'out')").run(uid, hypo, ts(o)); };
  const svc = (date: string, amt: number) => db.prepare("INSERT INTO daily_service_charge (branch_id, date, amount_baht, entered_by_user_id, entered_at) VALUES (?,?,?,?,?)").run(hypo, date, amt, a, new Date().toISOString());

  // 10 Nov: alice counted (9:00–18:00 = 540 − 60 break = 480 min), bob clocked in the same hours but was never rostered
  roster(a, "2026-11-10"); clock(a, "2026-11-10", "09:00", "18:00"); clock(b, "2026-11-10", "09:00", "18:00"); svc("2026-11-10", 1000);
  // 11 Nov: only bob, unrostered — nobody else counted, SVC 1000
  clock(b, "2026-11-11", "09:00", "18:00"); svc("2026-11-11", 1000);
  // 12 Nov: bob forgot to clock out; alice counted; SVC 500
  roster(a, "2026-11-12"); clock(a, "2026-11-12", "09:00", "18:00"); roster(b, "2026-11-12", pos2); clock(b, "2026-11-12", "09:00", null); svc("2026-11-12", 500);
  // 13 Nov: bob unrostered, no SVC entered that day
  clock(b, "2026-11-13", "09:00", "18:00");

  // sanity: the real calculation really does count alice only on the 10th
  const sum = SC.computeMonthlySvcSummary(hypo, "2026-11");
  ok("the calculation itself shares the 10th's pool with alice alone (600) and drops bob", near(sum.rows.find((r) => r.userId === a)!.dailyBreakdown.find((d) => d.date === "2026-11-10")!.share, 600) && !sum.rows.find((r) => r.userId === b)?.dailyBreakdown.some((d) => d.date === "2026-11-10"));

  const chk = L.svcLeakCheck(hypo, "2026-11", "2026-11-30");
  const lost = L.estimateLostSvc(chk);
  const bob = lost.find((p) => p.userId === b)!;
  const day = (date: string) => bob.days.find((d) => d.date === date)!;
  ok("bob is the one who lost SVC; alice lost nothing", !!bob && !lost.some((p) => p.userId === a));
  ok("with a colleague already counted the pool is shared in proportion: 1000 × 60 % × 480 ÷ (480 + 480) = 300", near(day("2026-11-10").amount, 300) && day("2026-11-10").minutes === 480 && !day("2026-11-10").assumed);
  ok("alone on the day he would have got the whole staff pool (600)", near(day("2026-11-11").amount, 600));
  ok("a missing clock-out assumes an 8-hour shift and says so: 500 × 60 % × 480 ÷ (480 + 480) = 150", day("2026-11-12").kind === "missing" && day("2026-11-12").assumed === true && near(day("2026-11-12").amount, 150));
  ok("a day with no SVC entered is worth 0 and carries the day's amount 0 so the page can say so", day("2026-11-13").amount === 0 && day("2026-11-13").dayAmount === 0);
  ok("the person's total is the sum of his days (300 + 600 + 150 = 1050)", near(bob.total, 1050) && bob.days.length === 4);
  ok("a pre-system (hand-entered) month is not estimated", L.estimateLostSvc({ ...chk, yearMonth: "2026-05" }).length === 0);

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall SVC lost-amount checks passed");
})();
