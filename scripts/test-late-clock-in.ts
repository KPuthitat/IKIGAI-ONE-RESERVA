// A fresh clock-IN after the rostered shift ended is refused (owner 2026-12-04, 0-min grace).
// Run:  node --import tsx scripts/test-late-clock-in.ts

import fs from "node:fs";
import path from "node:path";

const TMP = path.join(process.cwd(), "data", "test-late-clock-in.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup();
fs.mkdirSync(path.dirname(TMP), { recursive: true });
process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const { workShiftLastEndIso, shiftEndIso, isPastShiftEnd } = await import("../src/lib/roster");
  const db = getDb();
  let passed = 0, failed = 0;
  const ok = (n: string, c: boolean) => { if (c) { passed++; console.log(`  ✓ ${n}`); } else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const bkk = (iso: string | null) => iso ? new Date(new Date(iso).getTime() + 7 * 3600e3).toISOString().slice(0, 16).replace("T", " ") : null;

  const branchId = (db.prepare("SELECT id FROM branches ORDER BY id LIMIT 1").get() as { id: number } | undefined)?.id
    ?? Number(db.prepare("INSERT INTO branches (name) VALUES ('T')").run().lastInsertRowid);
  const user = (n: string) => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES (?,?,?,'staff','active')").run(n, "x", n).lastInsertRowid);
  const shift = (code: string, st: string, en: string, kind = "work") => Number(db.prepare(
    "INSERT INTO shift_codes (branch_id,code,name,start_time,end_time,kind) VALUES (?,?,?,?,?,?)").run(branchId, code, code, st, en, kind).lastInsertRowid);
  // One roster position per assignment (unique per branch/date/position).
  const assign = (uid: number, sc: number, d: string) => {
    const pos = Number(db.prepare("INSERT INTO roster_positions (branch_id,title,active) VALUES (?,?,1)").run(branchId, `p${uid}-${sc}`).lastInsertRowid);
    db.prepare("INSERT INTO roster_assignments (branch_id,assignment_date,position_id,user_id,shift_code_id) VALUES (?,?,?,?,?)").run(branchId, d, pos, uid, sc);
  };

  const D = "2026-11-12";
  console.log("\npure: shiftEndIso");
  ok("11:00–21:00 ends 21:00 same day", bkk(shiftEndIso(D, "11:00", "21:00")) === "2026-11-12 21:00");
  ok("20:00–04:00 crosses midnight → 04:00 next day", bkk(shiftEndIso(D, "20:00", "04:00")) === "2026-11-13 04:00");

  console.log("\nroster lookup:");
  const day = shift("D", "11:00", "21:00");
  const night = shift("N", "20:00", "04:00");
  const lunch = shift("L", "11:00", "14:00");
  const dinner = shift("E", "17:00", "21:00");
  const off = shift("OFF", "00:00", "00:00", "off");
  const a = user("a"); assign(a, day, D);
  ok("single shift → its end", bkk(workShiftLastEndIso(a, branchId, D)) === "2026-11-12 21:00");
  const b = user("b"); assign(b, night, D);
  ok("night shift → next-day end", bkk(workShiftLastEndIso(b, branchId, D)) === "2026-11-13 04:00");
  const c = user("c"); assign(c, lunch, D); assign(c, dinner, D);
  ok("split shifts → the LAST end (a 15:00 clock-in for the 2nd shift stays allowed)", bkk(workShiftLastEndIso(c, branchId, D)) === "2026-11-12 21:00");
  const d = user("d");
  ok("no shift → null (guard does not apply)", workShiftLastEndIso(d, branchId, D) === null);
  const e = user("e"); assign(e, off, D);
  ok("day-off code → null", workShiftLastEndIso(e, branchId, D) === null);
  const f = user("f"); assign(f, day, D);
  db.prepare("INSERT INTO shift_swap_overrides (user_id,branch_id,work_date,sched_in,sched_out) VALUES (?,?,?,?,?)").run(f, branchId, D, "08:00", "17:00");
  ok("confirmed swap replaces the window", bkk(workShiftLastEndIso(f, branchId, D)) === "2026-11-12 17:00");

  console.log("\n0-minute grace (now >= end → refused):");
  const endIso = workShiftLastEndIso(a, branchId, D)!;
  const end = new Date(endIso).getTime();
  ok("20:59 → allowed", !isPastShiftEnd(end - 60_000, endIso));
  ok("21:00 exactly → refused", isPastShiftEnd(end, endIso));
  ok("21:01 (the 12 Nov case) → refused", isPastShiftEnd(end + 60_000, endIso));
  ok("no shift today (null end) → never refused", !isPastShiftEnd(end + 3_600_000, null));
  const nightEnd = workShiftLastEndIso(b, branchId, D)!;
  ok("night shift: 23:00 same day (before 04:00 end) → allowed", !isPastShiftEnd(new Date(`${D}T23:00:00+07:00`).getTime(), nightEnd));

  db.close?.();
  cleanup();
  console.log(`\n${failed === 0 ? "all late-clock-in checks passed" : `${failed} FAILED`} (${passed} passed)`);
  process.exit(failed === 0 ? 0 : 1);
})();
