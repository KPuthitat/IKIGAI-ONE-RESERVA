// Roster announce/lock policy (owner 2026-12-19). Run: node --import tsx scripts/test-roster-lock.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-roster-lock.db");
for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) fs.rmSync(f, { force: true });
fs.mkdirSync(path.dirname(TMP), { recursive: true });
process.env.DATABASE_PATH = TMP;

(async () => {
let fails = 0;
const ok = (n: string, c: boolean) => { console.log(`${c ? "ok  " : "FAIL"} ${n}`); if (!c) fails++; };

const { getDb } = await import("../src/lib/db");
const { getMonthState, publishMonth, unlockMonth, relockMonth, editBlocked, markPendingEdit, removalBlocked, unpublishedWithAssignments, rosterAnnounceItems, isPublished } = await import("../src/lib/roster-lock");
const db = getDb();
const b = (db.prepare("SELECT id FROM branches LIMIT 1").get() as { id: number }).id;
const u = db.prepare("INSERT INTO users (username, display_name, role, status, password_hash) VALUES ('rl_t1','T1','staff','active','x')").run().lastInsertRowid as number;
db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'P')").run(b);
db.prepare("INSERT INTO shift_codes (branch_id, code, start_time, end_time, kind) VALUES (?, 'ZZ', '09:00', '18:00', 'work')").run(b);
const pos = db.prepare("SELECT id FROM roster_positions WHERE branch_id = ? LIMIT 1").get(b) as { id: number } | undefined;
const sc = db.prepare("SELECT id FROM shift_codes WHERE branch_id = ? AND kind = 'work' LIMIT 1").get(b) as { id: number } | undefined;
ok("seed has a position and a work shift", !!pos && !!sc);
const YM = "2027-03";

ok("empty month cannot be published", (publishMonth(b, YM, u) as { error?: string }).error === "empty_month");
db.prepare("INSERT INTO roster_assignments (branch_id, assignment_date, position_id, user_id, shift_code_id, created_by, created_at) VALUES (?,?,?,?,?,?,?)")
  .run(b, `${YM}-05`, pos!.id, u, sc!.id, u, new Date().toISOString());
ok("draft month with assignments is 'unpublished'", unpublishedWithAssignments(b, YM));
ok("draft is freely editable", editBlocked(b, YM) === null);
ok("draft: removal not restricted", removalBlocked(b, u, `${YM}-05`) === null);
ok("announce reminder lists the draft month (current month)", rosterAnnounceItems(b, `${YM}-10`).length === 1);

ok("publish works", publishMonth(b, YM, u).ok === true);
ok("publish twice refused", (publishMonth(b, YM, u) as { error?: string }).error === "already_published");
ok("published = locked", getMonthState(b, YM).status === "locked" && editBlocked(b, YM) === "roster_locked");
ok("clock-in guard sees it as published", !unpublishedWithAssignments(b, YM) && isPublished(b, YM));
ok("removal without leave refused", removalBlocked(b, u, `${YM}-05`) === "remove_needs_leave");

ok("unlock needs a reason", (unlockMonth(b, YM, u, " ") as { error?: string }).error === "reason_required");
ok("unlock works", unlockMonth(b, YM, u, "แก้ตารางตามแผนใหม่").ok === true);
ok("unlocked = editable", getMonthState(b, YM).status === "unlocked" && editBlocked(b, YM) === null);
markPendingEdit(b, YM);
ok("edit flags รอประกาศแก้ไข", getMonthState(b, YM).pending_edit);
ok("digest reminds pending edit", rosterAnnounceItems(b, `${YM}-10`).some((r) => r.detail === "รอประกาศแก้ไข"));
relockMonth(b, YM);
ok("announce re-locks and clears flag", getMonthState(b, YM).status === "locked" && !getMonthState(b, YM).pending_edit);

db.prepare("INSERT INTO leave_requests (user_id, branch_id, type, date_from, date_to, days, status) VALUES (?,?,?,?,?, 1, 'approved')").run(u, b, "sick", `${YM}-05`, `${YM}-05`);
ok("removal allowed with approved leave", removalBlocked(b, u, `${YM}-05`) === null);
db.prepare("UPDATE users SET status = 'resigned' WHERE id = ?").run(u);
ok("removal allowed for a resigned person", removalBlocked(b, u, `${YM}-06`) === null);

ok("next-month reminder from the 20th", rosterAnnounceItems(b, "2027-02-20").some((r) => r.name.includes("มีนาคม")) === false && rosterAnnounceItems(b, "2027-04-20").some((r) => r.name.includes("พฤษภาคม")));
ok("no next-month reminder before the 20th", !rosterAnnounceItems(b, "2027-04-19").some((r) => r.name.includes("พฤษภาคม")));

console.log(fails ? `\n${fails} FAILED` : "\nall passed");
for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) fs.rmSync(f, { force: true });
process.exit(fails ? 1 : 0);
})();
