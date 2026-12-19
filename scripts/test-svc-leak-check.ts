// SVC leak check. Run: node --import tsx scripts/test-svc-leak-check.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-svc-leak.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const L = await import("../src/lib/svc-leak-check");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  const hypo = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('hy','HYPO')").run().lastInsertRowid);
  const nama = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('na','NAMA')").run().lastInsertRowid);
  const mk = (u: string, code: string) => {
    const id = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employee_code,receives_service_charge,is_test_account) VALUES (?,?,?,'staff','active',?,1,0)").run(u, "x", u, code).lastInsertRowid);
    db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?,?)").run(id, hypo); return id;
  };
  const a = mk("alice", "E1"), b = mk("bob", "E2"), c = mk("cara", "E3"), d = mk("dan", "E4");
  const work = Number(db.prepare("INSERT INTO shift_codes (branch_id, code, name, start_time, end_time, kind) VALUES (?, 'M', 'เช้า', '09:00', '18:00', 'work')").run(hypo).lastInsertRowid);
  const pos = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'หน้าร้าน')").run(hypo).lastInsertRowid);
  const roster = (uid: number, date: string, p = pos) => db.prepare("INSERT INTO roster_assignments (branch_id, position_id, user_id, assignment_date, shift_code_id) VALUES (?,?,?,?,?)").run(hypo, p, uid, date, work);
  const pos2 = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'ครัว')").run(hypo).lastInsertRowid);
  const clock = (uid: number, date: string, hhIn: string, hhOut: string | null) => {
    const ts = (t: string) => new Date(`${date}T${t}:00+07:00`).toISOString();
    db.prepare("INSERT INTO time_entries (user_id, branch_id, ts, type) VALUES (?,?,?,'in')").run(uid, hypo, ts(hhIn));
    if (hhOut) db.prepare("INSERT INTO time_entries (user_id, branch_id, ts, type) VALUES (?,?,?,'out')").run(uid, hypo, ts(hhOut));
  };
  const YM = "2026-11";
  roster(a, "2026-11-03"); clock(a, "2026-11-03", "09:00", "18:00");          // fine
  clock(b, "2026-11-04", "09:00", "18:00");                                   // clocked, nobody rostered him → leak
  db.prepare("INSERT INTO shift_change_requests (user_id, branch_id, kind, work_date, status) VALUES (?,?,'extra_shift','2026-11-05','approved')").run(c, hypo);
  clock(c, "2026-11-05", "09:00", "18:00");                                   // approved request, roster untouched
  roster(c, "2026-11-06", pos2); clock(c, "2026-11-06", "09:00", null);       // forgot to clock out
  // d: no roster, no clock at all

  const r = L.svcLeakCheck(hypo, YM, "2026-11-30");
  ok("a clock-in on a day with no shift is reported", r.unrostered.some((u) => u.userId === b && u.date === "2026-11-04" && u.clockIn === "09:00" && u.clockOut === "18:00"));
  ok("a rostered, clocked day is fine", !r.unrostered.some((u) => u.userId === a) && !r.missingPunch.some((u) => u.userId === a));
  ok("an approved extra-shift request with no roster row is flagged as such", r.unrosteredApproved.length === 1 && r.unrosteredApproved[0].userId === c && r.unrosteredApproved[0].date === "2026-11-05");
  ok("a missing clock-out is reported once and not also as unrostered", r.missingPunch.length === 1 && r.missingPunch[0].userId === c && r.missingPunch[0].kind === "no_out" && !r.unrostered.some((u) => u.date === "2026-11-06"));
  ok("people with no roster day at all are listed (bob, dan); those with any roster day are not", r.noRoster.map((p) => p.userId).sort().join() === [b, d].sort().join() || r.noRoster.map((p) => p.userId).sort().join() === [b, d].sort().join());
  ok("today's open clock-in is not a missing punch", L.svcLeakCheck(hypo, YM, "2026-11-06").missingPunch.length === 0);
  ok("next month: everyone is without a shift until the roster is entered", r.next.yearMonth === "2026-12" && r.next.assignments === 0 && r.next.noRoster.length === 4);
  roster(a, "2026-12-02"); roster(b, "2026-12-02", pos2);
  ok("entering next month's roster takes people off that list", L.svcLeakCheck(hypo, YM, "2026-11-30").next.noRoster.map((p) => p.userId).sort().join() === [c, d].sort().join() && L.svcLeakCheck(hypo, YM, "2026-11-30").next.assignments === 2);
  ok("a person elsewhere on the roster that day (branch transfer) is not a leak", (() => { roster(d, "2026-11-10"); db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?,?)").run(d, nama); const wn = Number(db.prepare("INSERT INTO shift_codes (branch_id, code, name, start_time, end_time, kind) VALUES (?, 'M', 'เช้า', '09:00', '18:00', 'work')").run(nama).lastInsertRowid); const pn = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'x')").run(nama).lastInsertRowid); db.prepare("INSERT INTO roster_assignments (branch_id, position_id, user_id, assignment_date, shift_code_id) VALUES (?,?,?,?,?)").run(nama, pn, d, "2026-11-12", wn); clock(d, "2026-11-12", "09:00", "18:00"); return !L.svcLeakCheck(hypo, YM, "2026-11-30").unrostered.some((u) => u.userId === d); })());
  ok("another branch's clock-ins are not mixed in", L.svcLeakCheck(nama, YM, "2026-11-30").unrostered.length === 0);

  ok("no certification filed → cert is null, nothing nearby", L.svcLeakCheck(hypo, YM, "2026-11-30").missingPunch.find((u) => u.userId === c)?.cert === null);
  db.prepare("INSERT INTO time_certifications (requested_by, reason, proposed_ts, original_ts, status, created_at, kind, entry_type, work_date, branch_id) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(c, "ลืมกด", "2026-11-06T09:00:00.000Z", "2026-11-06T09:00:00.000Z", "pending", "2026-11-07T00:00:00.000Z", "missing", "out", "2026-11-06", hypo);
  ok("a pending certification is shown as pending", L.svcLeakCheck(hypo, YM, "2026-11-30").missingPunch.find((u) => u.userId === c)?.cert === "pending");
  db.prepare("UPDATE time_certifications SET status = 'rejected' WHERE requested_by = ?").run(c);
  ok("a rejected certification is shown as rejected", L.svcLeakCheck(hypo, YM, "2026-11-30").missingPunch.find((u) => u.userId === c)?.cert === "rejected");

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall SVC leak check checks passed");
})();
