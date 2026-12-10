// Daily OT quota + executive approval beyond it (owner 2026-12-10). Run: node --import tsx scripts/test-ot-quota.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-ot-quota.db");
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
  const mk = (u: string, role: string, et: string | null, extra: Record<string, unknown> = {}) => {
    const cols = ["username", "password_hash", "display_name", "role", "status", "employment_type", ...Object.keys(extra)];
    const id = Number(db.prepare(`INSERT INTO users (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(u, "x", u, role, "active", et, ...Object.values(extra)).lastInsertRowid);
    db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?,?)").run(id, branch);
    return id;
  };
  const pt = mk("pt1", "staff", "pt", { hourly_rate: 60 }), pt2 = mk("pt2", "staff", "pt", { hourly_rate: 60 });
  const admin = mk("branchadmin", "admin", null), exec = mk("exec1", "admin", null, { is_c_level: 1 }), owner = mk("owner", "super_admin", null);
  const pos = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'ครัว')").run(branch).lastInsertRowid);
  const pos2 = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'บริการ')").run(branch).lastInsertRowid);
  const shift = Number(db.prepare("INSERT INTO shift_codes (branch_id, code, start_time, end_time) VALUES (?, 'D', '09:00', '17:00')").run(branch).lastInsertRowid);
  const ym = "2027-03", D = (n: number) => `${ym}-${String(n).padStart(2, "0")}`, today = "2027-02-10";
  for (const [u, ps] of [[pt, pos], [pt2, pos2]] as Array<[number, number]>) for (let d = 1; d <= 31; d++) db.prepare("INSERT INTO roster_assignments (branch_id, assignment_date, position_id, user_id, shift_code_id) VALUES (?,?,?,?,?)").run(branch, D(d), ps, u, shift);

  const none = Q.otDayQuota(branch, D(5), today);
  ok("no sales target and no COL% → no quota to measure against", none.quota === null && none.envelope === null);

  S.setMonthlyTarget(branch, 100000);
  B.setPlanPct(branch, "2027", "COL", 40);   // labour budget 40,000; two part-timers rostered 31 days × 7h × 60 = 26,040
  const e0 = Q.otDayQuota(branch, D(5), today);
  ok("the OT envelope = labour budget − the roster's base labour", e0.envelope != null && e0.envelope > 0 && e0.envelope < 40000);
  ok("with no forecast the envelope is shared equally over the month's days", e0.quota != null && Math.abs(e0.quota * 31 - (e0.envelope as number)) < 1);
  ok("nothing asked yet: the whole day's quota is left", e0.used === 0 && e0.left === e0.quota);

  const realNow = Date.now; Date.now = () => new Date(`${today}T10:00:00+07:00`).getTime();   // "today" is 2027-02-10
  // a small request within the day's quota
  const settingsOk = F.fileOtRequest(db, { userId: pt, branchId: branch, kind: "after", workDate: D(5), until: "18:00" });
  ok("one hour of OT fits the day's quota → not flagged", settingsOk.ok && settingsOk.overQuota === null && (db.prepare("SELECT over_quota q FROM ot_requests WHERE user_id=? AND work_date=?").get(pt, D(5)) as { q: number }).q === 0);
  const e1 = Q.otDayQuota(branch, D(5), today, pt2);
  ok("what is already asked on the day is counted for the next person", e1.used > 0 && e1.left! < e1.quota!);

  // a big request beyond the day's quota
  const big = F.fileOtRequest(db, { userId: pt2, branchId: branch, kind: "after", workDate: D(5), until: "23:00" });
  const row = db.prepare("SELECT over_quota q, over_quota_kind k FROM ot_requests WHERE user_id=? AND work_date=?").get(pt2, D(5)) as { q: number; k: string };
  ok("six hours on the same day goes beyond the day's quota → flagged (day or month)", big.ok && big.overQuota != null && row.q === 1 && (row.k === "day" || row.k === "month"));

  // who may approve it
  ok("a branch admin is not an executive → cannot approve beyond the quota", !Q.canApproveOverQuota(admin, branch));
  ok("an executive, and the system owner, can", Q.canApproveOverQuota(exec, branch) && Q.canApproveOverQuota(owner, branch));
  ok("a plain staff member cannot", !Q.canApproveOverQuota(pt, branch));

  // re-filing the same request does not double count itself
  const again = Q.classifyOtQuota(branch, D(5), 100, today, pt);
  ok("a request's own earlier estimate is not counted twice when it is re-filed", Q.otDayQuota(branch, D(5), today, pt).used < Q.otDayQuota(branch, D(5), today, 0).used);
  void again;

  Date.now = realNow;
  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall OT quota checks passed");
})();
