// Leave + ตำแหน่งงานค่าตอบแทนพิเศษ (owner 2026-12-20): a duty day inside a leave needs a substitute or a supervisor request.
// Run: node --import tsx scripts/test-leave-duty-cover.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-leave-duty-cover.db");
const PHOTOS = fs.mkdtempSync(path.join(os.tmpdir(), "sd-photos-"));
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } try { fs.rmSync(PHOTOS, { recursive: true, force: true }); } catch { /* ignore */ } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP; process.env.SPECIAL_DUTY_PHOTO_DIR = PHOTOS;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const D = await import("../src/lib/special-duty");
  const R = await import("../src/lib/special-duty-rules");
  const H = await import("../src/lib/special-duty-roster");
  const F = await import("../src/lib/special-duty-fill");
  const roster = await import("../src/lib/roster");
  const L = await import("../src/lib/leave-duty-cover");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const NOW = "2026-11-05", YM = "2026-12";
  const date = (d: number) => `${YM}-${String(d).padStart(2, "0")}`;

  const nama = Number(db.prepare("INSERT INTO branches (slug,name) VALUES ('nama','NAMA')").run().lastInsertRowid);
  const shift = Number(db.prepare("INSERT INTO shift_codes (branch_id,code,name,start_time,end_time) VALUES (?,?,?,?,?)").run(nama, "M", "M", "09:00", "17:00").lastInsertRowid);
  const rps = [1, 2, 3].map((i) => Number(db.prepare("INSERT INTO roster_positions (branch_id,title) VALUES (?,?)").run(nama, `P${i}`).lastInsertRowid));
  const mk = (u: string) => { const id = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,department) VALUES (?,?,?,'staff','active','service')").run(u, "x", u).lastInsertRowid); db.prepare("INSERT INTO user_branches (user_id,branch_id) VALUES (?,?)").run(id, nama); return id; };
  const owner = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('o','x','O','super_admin','active')").run().lastInsertRowid);
  const holder = mk("holder"), sub = mk("sub"), other = mk("other");
  const up = (uid: number, d: number, pos: number) => roster.upsertAssignment({ branchId: nama, date: date(d), positionId: pos, userId: uid, shiftCodeId: shift, actingUserId: owner });
  for (let d = 1; d <= 31; d++) { up(holder, d, rps[0]); up(sub, d, rps[1]); up(other, d, rps[2]); }

  const toilet = D.savePosition({ branchId: nama, yearMonth: YM, slotNo: 1, name: "ล้างห้องน้ำ", actorId: owner, asOf: NOW });
  D.enableMonth({ branchId: nama, yearMonth: YM, actorId: owner, asOf: NOW });
  H.openBookingOnPublish({ branchId: nama, yearMonth: YM, actorId: owner, nowIso: "2026-11-20T03:00:00.000Z" });
  R.setUserBookings({ userId: holder, branchId: nama, yearMonth: YM, positionId: toilet.id, dates: [25, 26, 27].map(date), asOf: "2026-11-21" });
  F.closeBooking({ branchId: nama, yearMonth: YM, actorId: owner });
  const dayId = (d: number) => (db.prepare("SELECT id FROM special_duty_days WHERE position_id = ? AND duty_date = ?").get(toilet.id, date(d)) as { id: number }).id;

  ok("before the schedule is published nothing is asked", L.dutyDaysInLeave(holder, date(24), date(28)).length === 0);
  F.publishSchedule({ branchId: nama, yearMonth: YM, actorId: owner, allowUnfilled: true, asOf: "2026-11-28" });

  const days = L.dutyDaysInLeave(holder, date(24), date(28));
  ok("the three duty days inside the leave are listed", days.length === 3);
  ok("each lists substitutes, never the leaver", days.every((d) => d.candidates.length >= 1 && d.candidates.every((c) => c.id !== holder)));
  ok("a leave that misses the duty days is not asked", L.dutyDaysInLeave(holder, date(10), date(12)).length === 0);
  ok("someone else's leave is not asked", L.dutyDaysInLeave(other, date(24), date(28)).length === 0);
  ok("missing choices are detected", L.missingCover(holder, date(24), date(28), [{ day_id: dayId(25), user_id: sub }]).length === 2);
  ok("all days covered → nothing missing", L.missingCover(holder, date(24), date(28), [25, 26, 27].map((d) => ({ day_id: dayId(d), user_id: null }))).length === 0);

  const leave = Number(db.prepare("INSERT INTO leave_requests (user_id,type,date_from,date_to,days,reason,status,branch_id,ref_no) VALUES (?,?,?,?,?,?, 'pending', ?, 'L1')").run(holder, "sick", date(25), date(27), 3, "x", nama).lastInsertRowid);
  const failedDays = L.createCoverRequests({ leaveId: leave, userId: holder, leaveType: "sick", refNo: "L1", from: date(25), to: date(27),
    cover: [{ day_id: dayId(25), user_id: sub }, { day_id: dayId(26), user_id: null }, { day_id: dayId(27), user_id: sub }] });
  ok("three requests raised, none failed", failedDays.length === 0 && (db.prepare("SELECT COUNT(*) n FROM special_duty_change_requests WHERE leave_id = ? AND status = 'pending'").get(leave) as { n: number }).n === 3);

  L.onLeaveDecided(leave, "approved", owner);
  const perf = (d: number) => (db.prepare("SELECT performer_user_id p, status FROM special_duty_days WHERE id = ?").get(dayId(d)) as { p: number | null; status: string });
  ok("approving the leave puts the named substitute on days 25 and 27", perf(25).p === sub && perf(27).p === sub && perf(25).status === "covered");
  ok("the day nobody was named for stays with the holder, request pending for the supervisor", perf(26).p === null && (db.prepare("SELECT status FROM special_duty_change_requests WHERE leave_id = ? AND proposed_user_id IS NULL").get(leave) as { status: string }).status === "pending");
  ok("no absence strike for the holder", (db.prepare("SELECT SUM(absent_by_holder) s FROM special_duty_days WHERE position_id = ?").get(toilet.id) as { s: number }).s === 0);

  // a rejected / cancelled leave withdraws its requests
  const leave2 = Number(db.prepare("INSERT INTO leave_requests (user_id,type,date_from,date_to,days,reason,status,branch_id,ref_no) VALUES (?,?,?,?,?,?, 'pending', ?, 'L2')").run(holder, "personal", date(26), date(26), 1, "x", nama).lastInsertRowid);
  db.prepare("UPDATE special_duty_change_requests SET status = 'cancelled' WHERE leave_id = ?").run(leave);
  const f2 = L.createCoverRequests({ leaveId: leave2, userId: holder, leaveType: "personal", refNo: "L2", from: date(26), to: date(26), cover: [{ day_id: dayId(26), user_id: sub }] });
  ok("a second request for the day is raised once the first is withdrawn", f2.length === 0);
  L.onLeaveDecided(leave2, "rejected", owner);
  ok("rejecting the leave cancels its request and leaves the day alone", (db.prepare("SELECT status FROM special_duty_change_requests WHERE leave_id = ?").get(leave2) as { status: string }).status === "cancelled" && perf(26).p === null);

  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  cleanup();
  process.exit(failed ? 1 : 0);
})();
