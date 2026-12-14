// Supervisor-filed overtime requests + the LINE card approve button (owner 2026-12-13). Run: node --import tsx scripts/test-ot-batch.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-ot-batch.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const B = await import("../src/lib/ot-batch");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  const branch = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('nama','NAMA')").run().lastInsertRowid);
  const mk = (n: string, role = "staff", line: string | null = null) => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employment_type,hourly_rate,line_user_id) VALUES (?,?,?,?, 'active','pt',60,?)").run(n, "x", n, role, line).lastInsertRowid);
  const a = mk("a"), b = mk("b"), c = mk("c"), boss = mk("boss", "super_admin", "Uboss"), nobody = mk("nobody", "staff", "Unobody");
  const pa = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'ครัว')").run(branch).lastInsertRowid);
  const pb = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'หน้าร้าน')").run(branch).lastInsertRowid);
  const posOf = (u: number) => (u === a ? pa : pb);
  const shift = Number(db.prepare("INSERT INTO shift_codes (branch_id, code, start_time, end_time) VALUES (?, 'D', '09:00', '18:00')").run(branch).lastInsertRowid);
  const NOW = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const D = new Date(new Date(`${NOW}T00:00:00Z`).getTime() + 2 * 86400_000).toISOString().slice(0, 10);
  for (const u of [a, b]) db.prepare("INSERT INTO roster_assignments (branch_id, assignment_date, position_id, user_id, shift_code_id) VALUES (?,?,?,?,?)").run(branch, D, posOf(u), u, shift);

  ok("super admin may file", B.canFileOtBatch({ id: boss, role: "super_admin" }, branch));
  ok("plain staff may not", !B.canFileOtBatch({ id: a, role: "staff" }, branch));
  // a deputy files in the supervisor's place for the days they are appointed
  const T = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10), plus = (n: number) => new Date(Date.parse(`${T}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
  db.prepare("INSERT INTO ot_filers (branch_id, user_id, from_date, to_date, added_by) VALUES (?,?,?,?,?)").run(branch, a, plus(1), plus(2), boss);
  ok("a deputy appointed for tomorrow cannot file today", !B.canFileOtBatch({ id: a, role: "staff" }, branch));
  db.prepare("UPDATE ot_filers SET from_date = ?, to_date = ? WHERE user_id = ?").run(T, plus(1), a);
  ok("…but can on an appointed day", B.canFileOtBatch({ id: a, role: "staff" }, branch) && !B.isPrimaryOtFiler({ id: a, role: "staff" }, branch));
  ok("a deputy is not a primary filer (cannot appoint others)", !B.isPrimaryOtFiler({ id: a, role: "staff" }, branch) && B.listOtDeputies(branch).length === 1);
  db.prepare("UPDATE ot_filers SET to_date = ? WHERE user_id = ?").run(plus(-1), a);
  ok("an expired appointment no longer lets them file", !B.canFileOtBatch({ id: a, role: "staff" }, branch) && B.listOtDeputies(branch).length === 0);

  const r = B.fileOtBatch(db, { branchId: branch, filedBy: boss, workDate: D, groups: [{ minutes: 60, userIds: [a] }, { minutes: 30, userIds: [b, c] }] });
  ok("filed", r.ok);
  if (!r.ok || r.batchId == null) { console.error(r); process.exit(1); }
  ok("2 people (c has no shift → skipped)", r.people === 2 && r.problems.length === 1 && r.problems[0].error === "no_shift");
  const ra = db.prepare("SELECT requested_until u, req_minutes m, status s, source FROM ot_requests WHERE user_id = ? AND work_date = ?").get(a, D) as { u: string; m: number; s: string; source: string };
  ok("requested_until = shift end + 60 min", ra.u === "19:00" && ra.m === 60 && ra.s === "pending" && ra.source === "lead");
  ok("each row carries the roster position as its area", (db.prepare("SELECT area FROM ot_requests WHERE user_id = ? AND work_date = ?").get(a, D) as { area: string }).area === "ครัว" && (db.prepare("SELECT area FROM ot_batches WHERE id = ?").get(r.batchId) as { area: string }).area === "ครัว · หน้าร้าน");
  const rb = db.prepare("SELECT requested_until u FROM ot_requests WHERE user_id = ? AND work_date = ?").get(b, D) as { u: string };
  ok("30 min → 18:30", rb.u === "18:30");

  const v = B.otBatchView(db, r.batchId)!;
  ok("view groups 60 then 30", v.groups.length === 2 && v.groups[0].minutes === 60 && v.pending === 2);
  const flex = JSON.stringify(B.otBatchFlex(v, "sec", "https://x"));
  ok("card carries names, hours and the approve postback", flex.includes("1 ชั่วโมง") && flex.includes("30 นาที") && flex.includes("owl_otb:"));

  ok("empty request refused", !B.fileOtBatch(db, { branchId: branch, filedBy: boss, workDate: D, groups: [] }).ok);
  ok("past date refused", (B.fileOtBatch(db, { branchId: branch, filedBy: boss, workDate: "2020-01-01", groups: [{ minutes: 30, userIds: [a] }] }) as { error?: string }).error === "past_date");

  // postback
  const data = B.otBatchData(r.batchId, "sec");
  ok("forged signature ignored", B.handleOtBatchPostback(db, { data: data.slice(0, -2) + "00", lineUserId: "Uboss", secret: "sec" }) === null);
  ok("non-executive refused, nothing changed", /ไม่มีสิทธิ์/.test(B.handleOtBatchPostback(db, { data, lineUserId: "Unobody", secret: "sec" }) ?? "") && (db.prepare("SELECT COUNT(*) n FROM ot_requests WHERE batch_id = ? AND status = 'pending'").get(r.batchId) as { n: number }).n === 2);
  ok("expired button", /หมดอายุ/.test(B.handleOtBatchPostback(db, { data, lineUserId: "Uboss", secret: "sec", nowSec: Math.floor(Date.now() / 1000) + 8 * 86400 }) ?? ""));
  const res = B.handleOtBatchPostback(db, { data, lineUserId: "Uboss", secret: "sec" });
  ok("executive approves all pending", /2 คน/.test(res ?? "") && (db.prepare("SELECT COUNT(*) n FROM ot_requests WHERE batch_id = ? AND status = 'approved' AND decided_by = ?").get(r.batchId, boss) as { n: number }).n === 2);
  ok("second press is harmless", /มีผลการอนุมัติแล้ว/.test(B.handleOtBatchPostback(db, { data, lineUserId: "Uboss", secret: "sec" }) ?? ""));
  ok("approved day cannot be re-filed", (B.fileOtBatch(db, { branchId: branch, filedBy: boss, workDate: D, groups: [{ minutes: 30, userIds: [a] }] }) as { error?: string }).error === "all_failed");

  // reject keeps the reason
  const D2 = new Date(new Date(`${NOW}T00:00:00Z`).getTime() + 3 * 86400_000).toISOString().slice(0, 10);
  db.prepare("INSERT INTO roster_assignments (branch_id, assignment_date, position_id, user_id, shift_code_id) VALUES (?,?,?,?,?)").run(branch, D2, pa, a, shift);
  const r2 = B.fileOtBatch(db, { branchId: branch, filedBy: boss, workDate: D2, groups: [{ minutes: 30, userIds: [a] }] });
  if (r2.ok && r2.batchId != null) {
    B.decideOtBatch(db, r2.batchId, boss, "rejected", "งบเดือนนี้ไม่พอ");
    const n = db.prepare("SELECT status, note FROM ot_requests WHERE batch_id = ?").get(r2.batchId) as { status: string; note: string };
    ok("reject stores the reason", n.status === "rejected" && n.note === "งบเดือนนี้ไม่พอ");
  } else ok("second batch filed", false);

  cleanup();
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log("all passed");
})();
