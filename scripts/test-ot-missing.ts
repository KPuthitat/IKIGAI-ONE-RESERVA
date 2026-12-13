// Days worked past the shift end without an overtime request (owner 2026-12-13). Run: node --import tsx scripts/test-ot-missing.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-ot-missing.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const M = await import("../src/lib/ot-missing");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const branch = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('nama','NAMA')").run().lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employment_type) VALUES ('s','x','s','staff','active','pt')").run().lastInsertRowid);
  const pos = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'ครัว')").run(branch).lastInsertRowid);
  const shift = Number(db.prepare("INSERT INTO shift_codes (branch_id, code, start_time, end_time) VALUES (?, 'D', '09:00', '18:00')").run(branch).lastInsertRowid);
  const days = ["2027-03-08", "2027-03-09", "2027-03-10"];
  for (const d of days) db.prepare("INSERT INTO roster_assignments (branch_id, assignment_date, position_id, user_id, shift_code_id) VALUES (?,?,?,?,?)").run(branch, d, pos, u, shift);
  const out = (d: string, hhmm: string) => db.prepare("INSERT INTO time_entries (user_id, branch_id, type, ts) VALUES (?,?,'out',?)").run(u, branch, new Date(`${d}T${hhmm}:00+07:00`).toISOString());
  out(days[0], "18:40");   // late, no request
  out(days[1], "18:03");   // inside the 5-minute grace
  out(days[2], "19:30");   // late, but has a request
  db.prepare("INSERT INTO ot_requests (user_id, branch_id, work_date, requested_until, status) VALUES (?,?,?,?, 'approved')").run(u, branch, days[2], "19:30");
  const r = M.daysWithoutOtRequest(db, { userId: u, branchId: branch, today: "2027-03-11" });
  ok("only the late day without a request is listed", r.length === 1 && r[0].date === days[0] && r[0].actualOut === "18:40" && r[0].shiftEnd === "18:00");
  db.prepare("UPDATE ot_requests SET status = 'rejected' WHERE work_date = ?").run(days[2]);
  ok("a rejected request lets the day be asked again", M.daysWithoutOtRequest(db, { userId: u, branchId: branch, today: "2027-03-11" }).length === 2);
  cleanup();
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log("all passed");
})();
