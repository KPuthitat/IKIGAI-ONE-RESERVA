// Leave balance shown next to a leave day in the payroll day breakdown. Run: node --import tsx scripts/test-leave-balance.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-leave-balance.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const L = await import("../src/lib/leave");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const b = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('nama','NAMA')").run().lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,hire_date) VALUES ('a','x','a','staff','active','2020-01-01')").run().lastInsertRowid);
  db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?, ?)").run(u, b);
  const lr = db.prepare("INSERT INTO leave_requests (user_id, type, date_from, date_to, days, status, ref_no) VALUES (?, ?, ?, ?, ?, 'approved', ?)");
  const cols = (db.prepare("PRAGMA table_info(leave_requests)").all() as Array<{ name: string }>).map((c) => c.name);
  ok("leave_requests has the columns used here", ["type", "date_from", "date_to", "days", "status", "ref_no"].every((c) => cols.includes(c)));
  lr.run(u, "sick", "2026-12-04", "2026-12-04", 1, "L1");
  lr.run(u, "holiday", "2026-12-08", "2026-12-08", 1, "L2");
  const sick = L.leaveBalanceForYear(u, "sick", "2026")!;
  ok("sick: 1 day used of the type's quota, the rest remaining", sick.used === 1 && sick.quota != null && sick.remaining === sick.quota - 1);
  const hol = L.leaveBalanceForYear(u, "holiday", "2026")!;
  ok("holiday: a past year is fully accrued (13 days), 1 used, 12 left", hol.quota === 13 && hol.used === 1 && hol.remaining === 12);
  ok("another year has none used", L.leaveBalanceForYear(u, "sick", "2025")!.used === 0);
  ok("an unknown type gives nothing", L.leaveBalanceForYear(u, "nope", "2026") === null);
  // running balance: each annual leave day shows what was left right after THAT day
  lr.run(u, "annual", "2026-11-03", "2026-11-03", 1, "A1");
  lr.run(u, "annual", "2026-12-08", "2026-12-08", 1, "A2");
  lr.run(u, "annual", "2026-12-22", "2026-12-22", 1, "A3");
  const end = L.leaveBalanceForYear(u, "annual", "2026")!;
  const at1 = L.leaveBalanceForYear(u, "annual", "2026", "2026-11-03")!, at2 = L.leaveBalanceForYear(u, "annual", "2026", "2026-12-08")!, at3 = L.leaveBalanceForYear(u, "annual", "2026", "2026-12-22")!;
  ok("year-end balance: 3 of the annual quota used", end.used === 3 && end.remaining === (end.quota as number) - 3);
  ok("running balance falls with each leave: after the 1st/2nd/3rd day 1/2/3 used", at1.used === 1 && at2.used === 2 && at3.used === 3);
  ok("the last leave of the year shows the year-end figure", at3.remaining === end.remaining && at2.remaining === (end.quota as number) - 2);
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
