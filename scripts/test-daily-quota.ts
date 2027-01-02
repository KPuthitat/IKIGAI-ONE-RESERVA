// Daily material-purchase quota warning helper. Run: node --import tsx scripts/test-daily-quota.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-daily-quota.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const Q = await import("../src/lib/purchase-quota");
  const db = getDb(); let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บ')").run().lastInsertRowid);
  const br = Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('t','T',?)").run(co).lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('a','x','A','admin','active')").run().lastInsertRowid);
  const pr = (no: string, total: number, status: string, created: string) => Number(db.prepare("INSERT INTO purchase_requests (pr_no, branch_id, kind, category, title, total, status, requested_by, created_at) VALUES (?,?,'opex','วัตถุดิบ','t',?,?,?,?)").run(no, br, total, status, u, created).lastInsertRowid);
  pr("PR-1", 1000, "draft", "2027-01-05 03:00:00");          // 10:00 Bangkok on the 5th
  pr("PR-2", 500, "submitted", "2027-01-05 20:00:00");       // 03:00 Bangkok on the 6th (UTC evening → next Bangkok day)
  pr("PR-3", 300, "cancelled", "2027-01-05 04:00:00");       // released: not counted
  const d5 = Q.prCommitmentsOnDay(br, "2027-01-05", "วัตถุดิบ"), d6 = Q.prCommitmentsOnDay(br, "2027-01-06", "วัตถุดิบ");
  ok("a day counts the PRs keyed that Bangkok day, cancelled ones excluded", d5.total === 1000 && d5.count === 1);
  ok("a PR keyed late in the UTC evening belongs to the next Bangkok day", d6.total === 500 && d6.count === 1);
  ok("another category or day counts nothing", Q.prCommitmentsOnDay(br, "2027-01-05", "อื่น").total === 0 && Q.prCommitmentsOnDay(br, "2027-01-07", "วัตถุดิบ").total === 0);
  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall daily quota checks passed");
})();
