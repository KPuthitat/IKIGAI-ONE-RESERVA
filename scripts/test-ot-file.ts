// One OT form (owner 2026-12-09). Run: node --import tsx scripts/test-ot-file.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-ot-file.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const F = await import("../src/lib/ot-file");
  const T = await import("../src/lib/ot-timing");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  const branch = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('nama','NAMA')").run().lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employment_type) VALUES ('s','x','s','staff','active','pt')").run().lastInsertRowid);
  const pos = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'ครัว')").run(branch).lastInsertRowid);
  const shift = Number(db.prepare("INSERT INTO shift_codes (branch_id, code, start_time, end_time, break_start, break_end) VALUES (?, 'D', '09:00', '18:00', '14:00', '16:00')").run(branch).lastInsertRowid);
  const D0 = "2027-03-09", D1 = "2027-03-10", D2 = "2027-03-12";   // yesterday, today, future
  for (const d of [D0, D1, D2]) db.prepare("INSERT INTO roster_assignments (branch_id, assignment_date, position_id, user_id, shift_code_id) VALUES (?,?,?,?,?)").run(branch, d, pos, u, shift);
  const iso = (s: string) => new Date(s).toISOString();
  const punch = (s: string, type: "in" | "out") => db.prepare("INSERT INTO time_entries (user_id, branch_id, type, ts) VALUES (?,?,?,?)").run(u, branch, type, iso(s));
  punch("2027-03-09T08:30:00+07:00", "in"); punch("2027-03-09T20:00:00+07:00", "out");
  punch("2027-03-10T08:30:00+07:00", "in");
  const realNow = Date.now;
  const at = (s: string) => { Date.now = () => new Date(s).getTime(); };
  const file = (kind: "before" | "after" | "break", date: string, o: { from?: string; until?: string; reason?: string } = {}) =>
    F.fileOtRequest(db, { userId: u, branchId: branch, kind, workDate: date, from: o.from ?? null, until: o.until ?? null, reason: o.reason ?? null });
  const err = (r: { ok: boolean; error?: string }) => (r.ok ? "ok" : r.error);

  // pure timing rule
  const tm = (kind: "before" | "after" | "break", workDate: string, nowMinutes: number, until: string | null = null) =>
    T.otTiming({ kind, workDate, todayBkk: "2027-03-10", nowMinutes, from: "08:00", until, shiftStart: "09:00", breakStart: "14:00" });
  ok("a past day is always backdated, a future day always advance", tm("after", "2027-03-09", 0) === "backdated" && tm("after", "2027-03-12", 1400) === "advance");
  ok("today after-shift: until still ahead → advance; until already passed → backdated", tm("after", "2027-03-10", 17 * 60, "20:00") === "advance" && tm("after", "2027-03-10", 21 * 60, "20:00") === "backdated");
  ok("today before-shift: before the shift starts → advance; once it started → backdated", tm("before", "2027-03-10", 8 * 60) === "advance" && tm("before", "2027-03-10", 9 * 60 + 5) === "backdated");
  ok("today break: before the break → advance; after it started → backdated", tm("break", "2027-03-10", 13 * 60) === "advance" && tm("break", "2027-03-10", 14 * 60) === "backdated");

  at("2027-03-10T10:00:00+07:00");
  const adv = file("after", D1, { until: "20:00" });
  ok("after-shift for later today: accepted as advance with no reason, stamped with a cost", adv.ok && adv.timing === "advance" && adv.estCost != null);
  ok("an 'after' time not past the shift end gives no OT", err(file("after", D1, { until: "17:30" })) === "no_ot");
  ok("before-shift for tomorrow-ish (future date) is advance", (() => { const r = file("before", D2, { from: "07:30" }); return r.ok && r.timing === "advance"; })());
  const row = db.prepare("SELECT requested_until, requested_from, early_status, is_backdated FROM ot_requests WHERE user_id=? AND work_date=?").get(u, D2) as { requested_until: string; requested_from: string; early_status: string; is_backdated: number };
  ok("an early-only request has no late segment ('') and a pending early segment", row.requested_until === "" && row.requested_from === "07:30" && row.early_status === "pending" && row.is_backdated === 0);

  at("2027-03-10T21:00:00+07:00");
  ok("today, the end time has passed → backdated, reason required", err(file("after", D1, { until: "20:00" })) === "reason_required");
  const late = file("after", D1, { until: "20:00", reason: "ลูกค้าเยอะ ปิดร้านช้า" });
  ok("with a reason it is accepted, flagged backdated", late.ok && late.timing === "backdated" && (db.prepare("SELECT is_backdated b, backdate_reason r FROM ot_requests WHERE user_id=? AND work_date=?").get(u, D1) as { b: number; r: string }).b === 1);

  at("2027-03-10T10:00:00+07:00");
  ok("yesterday with a reason, within 24h of the clock-out (20:00) → accepted", file("after", D0, { until: "21:00", reason: "ลืมกดขอ ทำจริง" }).ok);
  at("2027-03-10T20:30:00+07:00");
  ok("yesterday more than 24h after the clock-out is still accepted (no time limit, owner 2026-12-11)", file("before", D0, { from: "07:00", reason: "ลืมกดขอ ทำจริง" }).ok);
  ok("two days back with no clock-in that day → not_worked", err(file("after", "2027-03-08", { until: "21:00", reason: "เหตุผลยาวพอ" })) === "not_worked");
  punch("2027-03-08T08:00:00+07:00", "in"); punch("2027-03-08T18:00:00+07:00", "out");
  ok("two days back WITH a clock-in and a reason → accepted, however old", file("after", "2027-03-08", { until: "21:00", reason: "เหตุผลยาวพอ" }).ok);
  ok("more than 30 days ahead → too_far", err(file("after", "2027-05-01", { until: "21:00" })) === "too_far");

  at("2027-03-10T15:00:00+07:00");
  ok("break after it started → backdated, reason required", err(file("break", D1)) === "reason_required");
  ok("break with a reason → accepted as backdated", (() => { const r = file("break", D1, { reason: "ลูกค้าเยอะ ไม่ได้พัก" }); return r.ok && r.timing === "backdated"; })());
  ok("break for a future day is refused", err(file("break", D2)) === "break_date");

  Date.now = realNow;
  cleanup();
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log("one OT form: all passed");
})();
