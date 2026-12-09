// Backdated break-skip (owner 2026-12-09). Run: node --import tsx scripts/test-break-skip-backdate.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-break-skip-backdate.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const K = await import("../src/lib/break-skip");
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
  ok("more than 24h after the clock-out → too_late", (file(D1, "ลืมกดขอ ทำช่วงพักจริง") as { error?: string }).error === "too_late");

  at("2027-03-10T10:00:00+07:00");
  ok("two days back is not allowed", (file("2027-03-08", "เหตุผลยาวพอ") as { error?: string }).error === "not_today");
  Date.now = realNow;
  cleanup();
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log("break-skip backdate: all passed");
})();
