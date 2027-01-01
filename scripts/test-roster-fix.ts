// Roster correction requests: an admin files, a super admin approves (makes the change) or rejects (owner 2027-01-02).
// Run: node --import tsx scripts/test-roster-fix.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-roster-fix.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const F = await import("../src/lib/roster-fix");
  const L = await import("../src/lib/roster-lock");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const mk = (u: string, role: string) => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES (?,?,?,?,'active')").run(u, "x", u, role).lastInsertRowid);
  const adm = mk("adm", "admin"), sup = mk("sup", "super_admin"), a = mk("a", "staff"), b = mk("b", "staff");
  const br = Number(db.prepare("INSERT INTO branches (slug,name) VALUES ('bs','NAMA')").run().lastInsertRowid);
  const sh = Number(db.prepare("INSERT INTO shift_codes (branch_id,code,name,start_time,end_time,kind) VALUES (?,?,?,?,?,?)").run(br, "FD-11", "FD-11", "11:00", "20:00", "work").lastInsertRowid);
  const pos = Number(db.prepare("INSERT INTO roster_positions (branch_id,title) VALUES (?,?)").run(br, "P1").lastInsertRowid);
  const D = "2027-03-10", D2 = "2027-03-11";
  for (const d of [D, D2]) db.prepare("INSERT INTO roster_assignments (branch_id,assignment_date,position_id,user_id,shift_code_id) VALUES (?,?,?,?,?)").run(br, d, pos, a, sh);
  db.prepare("INSERT INTO roster_month_state (branch_id, year_month, published_at) VALUES (?,?,?)").run(br, "2027-03", new Date().toISOString());
  ok("the admin is blocked from taking the person off a published work day", L.removalBlocked(br, a, D) === "remove_needs_leave");
  let err = "";
  try { F.requestFix({ branchId: br, userId: adm, date: D, positionId: pos, action: "clear", reason: "x" }); } catch (e) { err = (e as { code: string }).code; }
  ok("a request needs a real reason", err === "reason_required");
  const r1 = F.requestFix({ branchId: br, userId: adm, date: D, positionId: pos, action: "clear", reason: "ลงผิดคน ต้องเป็นคนอื่น" });
  ok("filed as pending, naming the person and the cell", r1.status === "pending" && r1.fromName === "a" && r1.date === D);
  err = ""; try { F.requestFix({ branchId: br, userId: adm, date: D, positionId: pos, action: "clear", reason: "ซ้ำอีกครั้ง" }); } catch (e) { err = (e as { code: string }).code; }
  ok("a second pending request for the same cell is refused", err === "bad_status");
  const d1 = F.decideFix(r1.id, true, sup, "");
  ok("approving makes the change: the person is off the cell", d1.status === "approved" && !db.prepare("SELECT 1 FROM roster_assignments WHERE branch_id=? AND assignment_date=? AND position_id=?").get(br, D, pos));
  ok("the locked month was unlocked for it and waits for the edit announcement", L.getMonthState(br, "2027-03").status === "unlocked" && L.getMonthState(br, "2027-03").pending_edit);
  err = ""; try { F.decideFix(r1.id, true, sup, ""); } catch (e) { err = (e as { code: string }).code; }
  ok("a decided request cannot be decided again", err === "bad_status");
  const r2 = F.requestFix({ branchId: br, userId: adm, date: D2, positionId: pos, action: "replace", newUserId: b, newShiftCodeId: sh, reason: "สลับตามที่ตกลงกัน" });
  const d2 = F.decideFix(r2.id, true, sup, "");
  ok("replace puts the new person on the cell", d2.status === "approved" && (db.prepare("SELECT user_id FROM roster_assignments WHERE branch_id=? AND assignment_date=? AND position_id=?").get(br, D2, pos) as { user_id: number }).user_id === b);
  const r3 = F.requestFix({ branchId: br, userId: adm, date: D2, positionId: pos, action: "clear", reason: "ไม่ต้องมีคนลงช่องนี้" });
  err = ""; try { F.decideFix(r3.id, false, sup, ""); } catch (e) { err = (e as { code: string }).code; }
  ok("rejecting needs a note", err === "reason_required");
  const d3 = F.decideFix(r3.id, false, sup, "ยังต้องมีคนประจำช่องนี้");
  ok("rejected: nothing changes", d3.status === "rejected" && !!db.prepare("SELECT 1 FROM roster_assignments WHERE branch_id=? AND assignment_date=? AND position_id=?").get(br, D2, pos));
  const r4 = F.requestFix({ branchId: br, userId: adm, date: D2, positionId: pos, action: "clear", reason: "ขอใหม่อีกครั้ง" });
  db.prepare("UPDATE roster_assignments SET user_id = ? WHERE branch_id=? AND assignment_date=? AND position_id=?").run(a, br, D2, pos);
  err = ""; try { F.decideFix(r4.id, true, sup, ""); } catch (e) { err = (e as { code: string }).code; }
  ok("if the cell changed after the request, approval is refused (stale)", err === "stale");
  F.cancelFix(r4.id, adm, false);
  ok("the requester can withdraw a pending request", F.getFix(r4.id)!.status === "cancelled");
  ok("the list filters by branch and status", F.listFixes({ branchId: br, status: "approved" }).length === 2);
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
