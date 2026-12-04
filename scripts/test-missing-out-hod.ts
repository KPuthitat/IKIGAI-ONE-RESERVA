// Manager is told once when a person stays blocked from clocking in on a 2nd day
// (owner 2026-12-04: 26 blocked attempts over 14 days, nobody knew).
// Run:  node --import tsx scripts/test-missing-out-hod.ts

import fs from "node:fs";
import path from "node:path";

const TMP = path.join(process.cwd(), "data", "test-missing-out-hod.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup();
fs.mkdirSync(path.dirname(TMP), { recursive: true });
process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const { repeatedBlockCandidates } = await import("../src/lib/missing-out");
  const db = getDb();
  let passed = 0, failed = 0;
  const ok = (n: string, c: boolean) => { if (c) { passed++; console.log(`  ✓ ${n}`); } else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  const branchId = (db.prepare("SELECT id FROM branches ORDER BY id LIMIT 1").get() as { id: number } | undefined)?.id
    ?? Number(db.prepare("INSERT INTO branches (name) VALUES ('T')").run().lastInsertRowid);
  const mgr = Number(db.prepare(
    "INSERT INTO users (username,password_hash,display_name,role,status,line_user_id) VALUES ('mgr','x','หัวหน้า','admin','active','Umgr')"
  ).run().lastInsertRowid);
  const mk = (name: string, status = "active") => Number(db.prepare(
    "INSERT INTO users (username,password_hash,display_name,role,status,reports_to_user_id) VALUES (?,?,?,'staff',?,?)"
  ).run(name, "x", name, status, mgr).lastInsertRowid);
  const lapse = (uid: number, date: string, detected: string, last: string | null, attempts: number, ack: string | null = null, notified: string | null = null) =>
    db.prepare(
      `INSERT INTO missing_out_lapses (user_id,branch_id,work_date,detected_at,blocked_attempts,last_blocked_at,acknowledged_at,hod_notified_at)
       VALUES (?,?,?,?,?,?,?,?)`
    ).run(uid, branchId, date, detected, attempts, last, ack, notified);

  const twoDays = mk("two-days");
  const sameDay = mk("same-day");
  const acked = mk("acked");
  const done = mk("already-notified");
  const resigned = mk("resigned", "resigned");
  const nightEdge = mk("utc-night-edge");

  lapse(twoDays, "2026-11-12", "2026-11-13 04:01:33", "2026-11-14 04:00:00", 3);           // blocked on 13th and 14th (BKK)
  lapse(sameDay, "2026-11-12", "2026-11-13 04:01:33", "2026-11-13 09:00:00", 5);           // all on the 13th
  lapse(acked, "2026-11-12", "2026-11-13 04:01:33", "2026-11-20 04:00:00", 9, "2026-11-21 05:00:00");
  lapse(done, "2026-11-12", "2026-11-13 04:01:33", "2026-11-20 04:00:00", 9, null, "2026-11-20 05:00:00");
  lapse(resigned, "2026-11-12", "2026-11-13 04:01:33", "2026-11-20 04:00:00", 9);
  // 17:30 UTC on the 13th = 00:30 BKK on the 14th → a different BKK day than the 11:01 BKK first block.
  lapse(nightEdge, "2026-11-12", "2026-11-13 04:01:33", "2026-11-13 17:30:00", 2);

  const got = repeatedBlockCandidates();
  const ids = new Set(got.map((g) => g.userId));
  console.log("\nrepeated-block candidates:");
  ok("blocked on two BKK days → manager is notified", ids.has(twoDays));
  ok("blocked only on the first day → not yet", !ids.has(sameDay));
  ok("already acknowledged → not notified", !ids.has(acked));
  ok("already notified → not notified again", !ids.has(done));
  ok("resigned staff → skipped", !ids.has(resigned));
  ok("UTC evening that is the next BKK day counts as a second day", ids.has(nightEdge));
  const row = got.find((g) => g.userId === twoDays);
  ok("candidate carries the manager's LINE id + name", row?.managerLineUserId === "Umgr" && row?.managerName === "หัวหน้า");
  ok("candidate carries the attempt count", row?.blockedAttempts === 3);

  db.close?.();
  cleanup();
  console.log(`\n${failed === 0 ? "all repeated-block checks passed" : `${failed} FAILED`} (${passed} passed)`);
  process.exit(failed === 0 ? 0 : 1);
})();
