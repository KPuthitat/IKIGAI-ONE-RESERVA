// "รวมกอง" with a chosen set of branches (owner 2026-12-01). Run: node --import tsx scripts/test-svc-pool-branches.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-svc-pool-branches.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const SC = await import("../src/lib/service-charge");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const near = (a: number, b: number) => Math.abs(a - b) < 0.011;

  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('C')").run().lastInsertRowid);
  const br = (slug: string) => Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES (?,?,?)").run(slug, slug.toUpperCase(), co).lastInsertRowid);
  const N = br("n"), H = br("h"), K = br("k");
  const admin = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('adm','x','adm','super_admin','active')").run().lastInsertRowid);
  const mk = (u: string, branch: number) => { const id = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,receives_service_charge,is_test_account,hire_date) VALUES (?,?,?,'staff','active',1,0,'2026-01-01')").run(u, "x", u).lastInsertRowid); db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?,?)").run(id, branch); return id; };
  const a = mk("a", N), b = mk("b", H), d = mk("d", K);
  const date = "2026-11-10";
  for (const [uid, branch] of [[a, N], [b, H], [d, K]] as const) {
    const sc = Number(db.prepare("INSERT INTO shift_codes (branch_id, code, name, start_time, end_time, kind) VALUES (?, 'M', 'เช้า', '09:00', '18:00', 'work')").run(branch).lastInsertRowid);
    const pos = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'p')").run(branch).lastInsertRowid);
    db.prepare("INSERT INTO roster_assignments (branch_id, position_id, user_id, assignment_date, shift_code_id) VALUES (?,?,?,?,?)").run(branch, pos, uid, date, sc);
    const ts = (t: string) => new Date(`${date}T${t}:00+07:00`).toISOString();
    db.prepare("INSERT INTO time_entries (user_id, branch_id, ts, type) VALUES (?,?,?,'in')").run(uid, branch, ts("09:00"));
    db.prepare("INSERT INTO time_entries (user_id, branch_id, ts, type) VALUES (?,?,?,'out')").run(uid, branch, ts("18:00"));
  }
  db.prepare("INSERT INTO daily_service_charge (branch_id, date, amount_baht, entered_by_user_id, entered_at) VALUES (?,?,?,?,?)").run(N, date, 1000, admin, new Date().toISOString());
  const gross = (s: ReturnType<typeof SC.computeCompanySvcSummaryShared>, uid: number) => s.rows.find((r) => r.userId === uid)?.dailyBreakdown.reduce((t, x) => t + x.share, 0) ?? 0;

  SC.setSharedSvcMonth({ companyId: co, yearMonth: "2026-11", shared: true, userId: admin });
  ok("no selection stores NULL = every branch (original behaviour)", SC.sharedPoolBranchIds(co, "2026-11") === null);
  let s = SC.computeCompanySvcSummaryShared(co, "2026-11");
  ok("all branches pooled: the 600 staff pool is split by hours across A, B and D (200 each)", near(gross(s, a), 200) && near(gross(s, b), 200) && near(gross(s, d), 200));

  SC.setSharedSvcMonth({ companyId: co, yearMonth: "2026-11", shared: true, userId: admin, branchIds: [N, H] });
  ok("a chosen subset is stored", JSON.stringify(SC.sharedPoolBranchIds(co, "2026-11")) === JSON.stringify([N, H].sort((x, y) => x - y)));
  s = SC.computeCompanySvcSummaryShared(co, "2026-11");
  ok("only N and H pool: A and B get 300 each", near(gross(s, a), 300) && near(gross(s, b), 300));
  ok("K is left out: its worker (no pool of its own) gets nothing", near(gross(s, d), 0));
  ok("the shares still add up to the staff pool", near(s.rows.reduce((t, r) => t + gross(s, r.userId), 0), 600));

  SC.setSharedSvcMonth({ companyId: co, yearMonth: "2026-11", shared: true, userId: admin, branchIds: [N, H, K] });
  ok("selecting every branch goes back to NULL", SC.sharedPoolBranchIds(co, "2026-11") === null);
  SC.setSharedSvcMonth({ companyId: co, yearMonth: "2026-11", shared: false, userId: admin });
  ok("turning off removes the row", !SC.isSharedSvcMonth(co, "2026-11"));

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall pool-branch checks passed");
})();
