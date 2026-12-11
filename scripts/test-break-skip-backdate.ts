// Backdated break-skip (owner 2026-12-09). Run: node --import tsx scripts/test-break-skip-backdate.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-break-skip-backdate.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const K = await import("../src/lib/break-skip");
  const PC = await import("../src/lib/payroll-compute");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  const branch = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('nama','NAMA')").run().lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employment_type) VALUES ('s','x','s','staff','active','pt')").run().lastInsertRowid);
  const pos = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'ครัว')").run(branch).lastInsertRowid);
  const shift = Number(db.prepare("INSERT INTO shift_codes (branch_id, code, start_time, end_time, break_start, break_end) VALUES (?, 'D', '09:00', '18:00', '14:00', '16:00')").run(branch).lastInsertRowid);
  const D1 = "2027-03-09", D2 = "2027-03-10";           // yesterday, today
  for (const d of [D1, D2]) db.prepare("INSERT INTO roster_assignments (branch_id, assignment_date, position_id, user_id, shift_code_id) VALUES (?,?,?,?,?)").run(branch, d, pos, u, shift);
  const punch = (iso: string, type: "in" | "out") => db.prepare("INSERT INTO time_entries (user_id, branch_id, type, ts) VALUES (?,?,?,?)").run(u, branch, type, iso);
  db.prepare("DELETE FROM time_entries").run();
  const iso = (s: string) => new Date(s).toISOString();
  punch(iso("2027-03-09T09:00:00+07:00"), "in"); punch(iso("2027-03-09T18:00:00+07:00"), "out");
  punch(iso("2027-03-10T09:00:00+07:00"), "in");

  const realNow = Date.now;
  const at = (s: string) => { Date.now = () => new Date(s).getTime(); };
  const file = (d: string, reason: string | null) => K.createBreakSkipRequest(db, { userId: u, workDate: d, branchId: branch, reason });

  at("2027-03-10T11:00:00+07:00");
  const normal = file(D2, null);
  ok("before the break starts: no reason needed, not flagged", "id" in normal && (db.prepare("SELECT is_backdated b FROM break_skip_requests WHERE id=?").get((normal as { id: number }).id) as { b: number }).b === 0);

  at("2027-03-10T15:00:00+07:00");
  ok("after the break started (still at work): reason required", (file(D2, null) as { error?: string }).error === "reason_required");
  const late = file(D2, "ลูกค้าเยอะ ไม่ได้พัก");
  ok("after the break started with a reason → accepted and flagged backdated", "id" in late && (db.prepare("SELECT is_backdated b FROM break_skip_requests WHERE user_id=? AND work_date=?").get(u, D2) as { b: number }).b === 1);

  at("2027-03-10T10:00:00+07:00");
  ok("yesterday, 16h after clock-out, with reason → accepted", "id" in file(D1, "ลืมกดขอ ทำช่วงพักจริง"));
  ok("yesterday without a reason → refused", (file(D1, "ก") as { error?: string }).error === "reason_required");

  at("2027-03-10T18:01:00+07:00");
  db.prepare("DELETE FROM break_skip_requests").run();
  ok("more than 24h after the clock-out is still accepted (no time limit, owner 2026-12-11)", "id" in file(D1, "ลืมกดขอ ทำช่วงพักจริง"));

  at("2027-03-10T10:00:00+07:00");
  db.prepare("INSERT INTO roster_assignments (branch_id, assignment_date, position_id, user_id, shift_code_id) VALUES (?,?,?,?,?)").run(branch, "2027-03-08", pos, u, shift);
  ok("two days back without a clock-in → not_worked", (file("2027-03-08", "เหตุผลยาวพอ") as { error?: string }).error === "not_worked");
  punch(iso("2027-03-08T09:00:00+07:00"), "in"); punch(iso("2027-03-08T18:00:00+07:00"), "out");
  ok("two days back WITH a clock-in and a reason → accepted, however old", "id" in file("2027-03-08", "เหตุผลยาวพอ"));
  ok("a future day is never allowed", (file("2027-03-11", "เหตุผลยาวพอ") as { error?: string }).error === "not_today");
  // ── only part of the break worked (owner 2026-12-10): the range must sit inside the break window (14:00–16:00)
  at("2027-03-10T10:00:00+07:00");
  db.prepare("DELETE FROM break_skip_requests").run();
  const range = (from: string | null, until: string | null) => K.createBreakSkipRequest(db, { userId: u, workDate: D2, branchId: branch, reason: null, from, until });
  ok("a range inside the break is accepted and stored", "id" in range("14:00", "15:00") && (() => { const r = db.prepare("SELECT from_time f, until_time t FROM break_skip_requests WHERE user_id=? AND work_date=?").get(u, D2) as { f: string; t: string }; return r.f === "14:00" && r.t === "15:00"; })());
  ok("a range that starts before the break, ends after it, or is backwards is refused", (range("13:00", "15:00") as { error?: string }).error === "bad_range" && (range("15:00", "17:00") as { error?: string }).error === "bad_range" && (range("15:00", "14:30") as { error?: string }).error === "bad_range");
  ok("only one end of the range is refused", (range("14:00", null) as { error?: string }).error === "bad_range" && (range(null, "15:00") as { error?: string }).error === "bad_range");
  ok("no range = the whole break (columns stay empty)", "id" in range(null, null) && (() => { const r = db.prepare("SELECT from_time f, until_time t FROM break_skip_requests WHERE user_id=? AND work_date=?").get(u, D2) as { f: string | null; t: string | null }; return r.f === null && r.t === null; })());
  ok("re-filing a day replaces the range", (range("14:30", "15:30"), (db.prepare("SELECT from_time f FROM break_skip_requests WHERE user_id=? AND work_date=?").get(u, D2) as { f: string }).f === "14:30"));

  // ── payroll reads it: only approved rows, with the part worked (the SQL the pay engine runs)
  db.prepare("DELETE FROM break_skip_requests").run();
  db.prepare("INSERT INTO break_skip_requests (user_id, branch_id, work_date, status, from_time, until_time) VALUES (?,?,?,?,?,?)").run(u, branch, D1, "approved", "14:00", "15:00");
  db.prepare("INSERT INTO break_skip_requests (user_id, branch_id, work_date, status) VALUES (?,?,?,?)").run(u, branch, D2, "approved");
  db.prepare("INSERT INTO break_skip_requests (user_id, branch_id, work_date, status, from_time, until_time) VALUES (?,?,?,?,?,?)").run(u, branch, "2027-03-11", "pending", "14:00", "15:00");
  const rowsAll = PC.approvedBreakSkipRows(db, "2027-03-01", "2027-03-31"), rowsOne = PC.approvedBreakSkipRows(db, "2027-03-01", "2027-03-31", u);
  ok("payroll gets approved requests only (a pending one is not read)", rowsAll.length === 2 && rowsOne.length === 2 && !rowsAll.some((r) => r.work_date === "2027-03-11"));
  ok("…with the part of the break worked as minutes (60) or none = the whole break", PC.breakSkipPartMinutes(rowsAll.find((r) => r.work_date === D1)!.from_time, rowsAll.find((r) => r.work_date === D1)!.until_time) === 60 && PC.breakSkipPartMinutes(rowsAll.find((r) => r.work_date === D2)!.from_time, rowsAll.find((r) => r.work_date === D2)!.until_time) === null);
  ok("a bad or backwards range counts as the whole break (null)", PC.breakSkipPartMinutes("15:00", "14:00") === null && PC.breakSkipPartMinutes("x", "14:00") === null && PC.breakSkipPartMinutes(null, null) === null);

  Date.now = realNow;
  cleanup();
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log("break-skip backdate: all passed");
})();
