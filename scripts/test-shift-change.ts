// ขอเปลี่ยนกะในวัน (change_shift) — Run: node --import tsx scripts/test-shift-change.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-shift-change.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const S = await import("../src/lib/shift-requests");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  const b = Number(db.prepare("INSERT INTO branches (slug,name) VALUES ('nama','NAMA')").run().lastInsertRowid);
  const admin = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('a','x','a','admin','active')").run().lastInsertRowid);
  const emp = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employment_type) VALUES ('e','x','e','staff','active','pt')").run().lastInsertRowid);
  db.prepare("INSERT INTO user_branches (user_id,branch_id) VALUES (?,?)").run(emp, b);
  const pos = Number(db.prepare("INSERT INTO roster_positions (branch_id,title) VALUES (?, 'Front')").run(b).lastInsertRowid);
  const mk = (code: string, s: string, e: string) => Number(db.prepare("INSERT INTO shift_codes (branch_id,code,start_time,end_time) VALUES (?,?,?,?)").run(b, code, s, e).lastInsertRowid);
  const s11 = mk("11:00", "11:00", "20:00"), s16 = mk("16:00", "16:00", "01:00");
  db.prepare("INSERT INTO roster_assignments (branch_id,assignment_date,position_id,user_id,shift_code_id) VALUES (?,?,?,?,?)").run(b, "2026-12-30", pos, emp, s11);

  const cur = S.currentWorkAssignment(b, emp, "2026-12-30");
  ok("the rostered work shift is found", cur?.shift_code_id === s11 && cur?.position_id === pos);
  ok("a day with no shift has none", S.currentWorkAssignment(b, emp, "2026-12-31") === undefined);

  const r = S.createShiftRequest({ id: emp, activeBranchId: b }, { kind: "change_shift", work_date: "2026-12-30", off_date: null, note: null, position_id: pos, shift_code_id: s16, from_shift_code_id: s11 });
  const row = () => db.prepare("SELECT kind, status, shift_code_id, from_shift_code_id FROM shift_change_requests WHERE id = ?").get(r.id) as { kind: string; status: string; shift_code_id: number; from_shift_code_id: number };
  ok("the request is stored with from and to shifts", row().kind === "change_shift" && row().shift_code_id === s16 && row().from_shift_code_id === s11);
  ok("the roster is untouched while pending", S.currentWorkAssignment(b, emp, "2026-12-30")?.shift_code_id === s11);
  ok("it shows in the pending list with the from-shift code", S.listPendingShiftRequests(b)[0]?.from_shift_code === "11:00");
  ok("approving changes the shift on the roster, same position", S.decideShiftRequest(admin, r.id, "approved", null) === true
    && S.currentWorkAssignment(b, emp, "2026-12-30")?.shift_code_id === s16 && S.currentWorkAssignment(b, emp, "2026-12-30")?.position_id === pos);
  ok("…and the request is approved", row().status === "approved");

  // the day vanished from the roster before approval → approval is refused and the request stays pending
  const r2 = S.createShiftRequest({ id: emp, activeBranchId: b }, { kind: "change_shift", work_date: "2026-12-31", off_date: null, note: null, position_id: pos, shift_code_id: s11, from_shift_code_id: s16 });
  ok("approval is refused when the day is not on the roster", S.decideShiftRequest(admin, r2.id, "approved", null) === false
    && (db.prepare("SELECT status s FROM shift_change_requests WHERE id = ?").get(r2.id) as { s: string }).s === "pending");
  ok("rejecting needs no roster", S.decideShiftRequest(admin, r2.id, "rejected", "x") === true);

  // plain extra shifts still work after the table rebuild
  const r3 = S.createShiftRequest({ id: emp, activeBranchId: b }, { kind: "extra_shift", work_date: "2026-12-29", off_date: null, note: null, position_id: pos, shift_code_id: s11 });
  ok("extra-shift requests are unaffected", S.decideShiftRequest(admin, r3.id, "approved", null) === true && S.hasApprovedShiftRequestOn(emp, "2026-12-29"));

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall checks passed");
})();
