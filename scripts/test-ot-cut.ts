// "ถ้างบจ้างเกิน โอทีจะโดนตัด" (owner 2026-12-11). Run: node --import tsx scripts/test-ot-cut.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-ot-cut.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const Q = await import("../src/lib/ot-quota");
  const F = await import("../src/lib/ot-file");
  const B = await import("../src/lib/budget-plan");
  const S = await import("../src/lib/salesa-db");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const branch = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('nama','NAMA')").run().lastInsertRowid);
  const mk = (u: string, role: string, extra: Record<string, unknown> = {}) => {
    const cols = ["username", "password_hash", "display_name", "role", "status", "employment_type", ...Object.keys(extra)];
    const id = Number(db.prepare(`INSERT INTO users (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(u, "x", u, role, "active", "pt", ...Object.values(extra)).lastInsertRowid);
    db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?,?)").run(id, branch);
    return id;
  };
  const pt = mk("pt1", "staff", { hourly_rate: 60 }), exec = mk("exec1", "admin", { is_c_level: 1, hourly_rate: 60 });
  const pos = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'ครัว')").run(branch).lastInsertRowid);
  const pos2 = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'บริการ')").run(branch).lastInsertRowid);
  const shift = Number(db.prepare("INSERT INTO shift_codes (branch_id, code, start_time, end_time) VALUES (?, 'D', '09:00', '17:00')").run(branch).lastInsertRowid);
  const ym = "2027-03", D = (n: number) => `${ym}-${String(n).padStart(2, "0")}`, today = "2027-02-10";
  for (const [u, ps] of [[pt, pos], [exec, pos2]] as Array<[number, number]>) for (let d = 1; d <= 31; d++) db.prepare("INSERT INTO roster_assignments (branch_id, assignment_date, position_id, user_id, shift_code_id) VALUES (?,?,?,?,?)").run(branch, D(d), ps, u, shift);
  const realNow = Date.now; Date.now = () => new Date(`${today}T10:00:00+07:00`).getTime();

  const est = (u: number, until: string) => (F.fileOtRequest(db, { userId: u, branchId: branch, kind: "after", workDate: D(5), until }), (db.prepare("SELECT est_cost c FROM ot_requests WHERE user_id=? AND work_date=?").get(u, D(5)) as { c: number } | undefined)?.c ?? 0);

  ok("no labour budget set → nothing to cut against, the request is filed", F.fileOtRequest(db, { userId: pt, branchId: branch, kind: "after", workDate: D(5), until: "18:00" }).ok);
  db.prepare("DELETE FROM ot_requests").run();

  S.setMonthlyTarget(branch, 100000);
  B.setPlanPct(branch, "2027", "COL", 28.2);   // base labour (2 staff × 31 days × 7 h × 60 = 26,040) leaves only a little headroom
  const bud = (await import("../src/lib/ot-budget")).otBudget(branch, ym, today);
  ok("the month has only a little headroom left", bud.headroom != null && bud.headroom > 0 && bud.headroom < 400);

  const small = est(pt, "18:00");
  ok("an hour of OT that still fits the month's labour budget is accepted", small > 0 && small <= (bud.headroom as number));
  db.prepare("DELETE FROM ot_requests").run();
  const r = F.fileOtRequest(db, { userId: pt, branchId: branch, kind: "after", workDate: D(6), until: "23:00" });
  ok("six hours that would take the month past its labour budget are NOT refused — the quota is advice (owner 2026-12-12)", r.ok === true);
  ok("…the request is filed and flagged as over the quota so the approver sees it", (db.prepare("SELECT COUNT(*) n FROM ot_requests WHERE user_id = ? AND work_date = ?").get(pt, D(6)) as { n: number }).n === 1 && r.ok && r.overQuota != null);
  db.prepare("DELETE FROM ot_requests").run();
  const r2 = F.fileOtRequest(db, { userId: exec, branchId: branch, kind: "after", workDate: D(6), until: "23:00" });
  ok("an executive files it the same way (it then needs executive approval)", r2.ok && r2.overQuota != null);
  ok("a request that fits is not cut while an earlier own request for the same day is being replaced", (() => { db.prepare("DELETE FROM ot_requests").run(); const a = F.fileOtRequest(db, { userId: pt, branchId: branch, kind: "after", workDate: D(7), until: "18:00" }); const b = F.fileOtRequest(db, { userId: pt, branchId: branch, kind: "after", workDate: D(7), until: "18:00" }); return a.ok && b.ok; })());

  // ── the system releases OT by places (owner 2026-12-11)
  db.prepare("DELETE FROM ot_requests").run();
  B.setPlanPct(branch, "2027", "COL", 40);   // plenty of room: ~26,000 baht of OT envelope
  const open = Q.otReleaseForDay(branch, D(10), today, pt);
  ok("with room the day is open: some people are released and all places are free", open.state === "open" && (open.slots ?? 0) > 0 && open.taken === 0 && open.left === open.slots);
  F.fileOtRequest(db, { userId: exec, branchId: branch, kind: "after", workDate: D(10), until: "18:00" });
  const one = Q.otReleaseForDay(branch, D(10), today, pt);
  ok("a request already filed takes one place for the next person (first come, first served)", one.taken === 1 && one.left === (one.slots as number) - 1);
  ok("a person's own request is not counted against them", Q.otReleaseForDay(branch, D(10), today, exec).taken === 0);
  B.setPlanPct(branch, "2027", "COL", 28.0);   // below the base labour → the month is over
  ok("when the month's labour budget is gone the state is 'cut'", Q.otReleaseForDay(branch, D(10), today, pt).state === "cut");
  B.setPlanPct(branch, "2027", "COL", 28.2);   // a little room again: the day is out of places but the month is not over
  ok("when only the day is used up (a little room, no whole place) the state is 'full'", Q.otReleaseForDay(branch, D(10), today, pt).state === "full");
  Date.now = realNow;
  cleanup();
  if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
  console.log("\nall passed");
})();
