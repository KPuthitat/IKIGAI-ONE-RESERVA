// RECRUITA retention: rejected/withdrawn after 30 days, and untouched "applied" applications after 30 days.
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rr-"));
process.env.DATABASE_PATH = path.join(dir, "t.db"); process.env.RECRUITA_DATA_ROOT = path.join(dir, "rec");
let n = 0; const ok = (m: string) => { n++; console.log("  ✓", m); };
(async () => {
  const { getDb } = await import("../src/lib/db"); const { purgeOldRecruitaApplications } = await import("../src/lib/recruita-retention");
  const db = getDb();
  const pos = Number(db.prepare("INSERT INTO recruita_positions (title) VALUES ('p')").run().lastInsertRowid);
  const user = Number(db.prepare("INSERT INTO users (username, password_hash, display_name, role, status) VALUES ('h','x','h','staff','active')").run().lastInsertRowid);
  const cand = () => Number(db.prepare("INSERT INTO recruita_candidates (first_name_th) VALUES ('x')").run().lastInsertRowid);
  const app = (stage: string, ageDays: number, updated: string | null, hired: number | null = null) =>
    Number(db.prepare("INSERT INTO recruita_applications (candidate_id, position_id, stage, submitted_at, updated_at, hired_user_id) VALUES (?,?,?, datetime('now', ?), ?, ?)").run(cand(), pos, stage, `-${ageDays} days`, updated, hired).lastInsertRowid);
  const oldUntouched = app("applied", 40, null), newUntouched = app("applied", 10, null), oldMoved = app("applied", 40, "2030-01-01 00:00:00"),
    oldScreening = app("screening", 40, null), oldRejected = app("rejected", 40, "2030-01-01"), oldHired = app("applied", 40, null, user), oldInterview = app("interview", 90, "2030-01-01");
  const r = await purgeOldRecruitaApplications();
  const has = (id: number) => !!db.prepare("SELECT 1 FROM recruita_applications WHERE id = ?").get(id);
  assert.equal(has(oldUntouched), false); ok("untouched 'applied' older than 30 days is removed");
  assert.equal(has(newUntouched), true); ok("a new application (under 30 days) stays");
  assert.equal(has(oldMoved), true); ok("an application whose status was ever changed stays");
  assert.equal(has(oldScreening), true); assert.equal(has(oldInterview), true); ok("applications in progress (screening / interview) stay");
  assert.equal(has(oldRejected), false); ok("rejected older than 30 days is still removed");
  assert.equal(has(oldHired), true); ok("a hired person is never removed");
  assert.equal(r.apps, 2); assert.equal(r.candidates, 2); ok("counts: 2 applications and their candidates");
  console.log(`\nall ${n} recruita retention checks passed`); fs.rmSync(dir, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
