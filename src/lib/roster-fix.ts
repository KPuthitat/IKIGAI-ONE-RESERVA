// Correcting a published roster (owner 2027-01-02): an admin may not take a person off a published work day, so the admin files a request
// and a super admin approves (the change is made and logged; the month is unlocked for it when needed and marked "รอประกาศแก้ไข") or rejects it.
import { getDb, logPersonaAction } from "./db";
import { deleteAssignment, recordPublish, upsertAssignment } from "./roster";
import { getMonthState, markPendingEdit, unlockMonth } from "./roster-lock";

export class FixError extends Error { constructor(public code: "forbidden" | "not_found" | "bad_status" | "reason_required" | "stale" | "invalid", message: string) { super(message); } }

export type FixRequest = {
  id: number; branchId: number; branchName: string; date: string; positionId: number; positionTitle: string; action: "clear" | "replace";
  fromUserId: number | null; fromName: string | null; newUserId: number | null; newName: string | null; newShiftCode: string | null;
  reason: string; status: "pending" | "approved" | "rejected" | "cancelled"; requestedBy: number; requestedByName: string; requestedAt: string;
  decidedByName: string | null; decidedAt: string | null; decisionNote: string | null;
};

const SELECT = `SELECT r.*, b.name AS branch_name, COALESCE(p.title, '') AS position_title, fu.display_name AS from_name, nu.display_name AS new_name,
    sc.code AS new_code, ru.display_name AS req_name, du.display_name AS dec_name
  FROM roster_fix_requests r JOIN branches b ON b.id = r.branch_id LEFT JOIN roster_positions p ON p.id = r.position_id
  LEFT JOIN users fu ON fu.id = r.from_user_id LEFT JOIN users nu ON nu.id = r.new_user_id LEFT JOIN shift_codes sc ON sc.id = r.new_shift_code_id
  JOIN users ru ON ru.id = r.requested_by LEFT JOIN users du ON du.id = r.decided_by`;
type Db = { id: number; branch_id: number; branch_name: string; work_date: string; position_id: number; position_title: string; action: "clear" | "replace"; from_user_id: number | null; from_name: string | null; new_user_id: number | null; new_name: string | null; new_code: string | null; reason: string; status: FixRequest["status"]; requested_by: number; req_name: string; requested_at: string; dec_name: string | null; decided_at: string | null; decision_note: string | null };
const toRow = (r: Db): FixRequest => ({ id: r.id, branchId: r.branch_id, branchName: r.branch_name, date: r.work_date, positionId: r.position_id, positionTitle: r.position_title, action: r.action, fromUserId: r.from_user_id, fromName: r.from_name, newUserId: r.new_user_id, newName: r.new_name, newShiftCode: r.new_code, reason: r.reason, status: r.status, requestedBy: r.requested_by, requestedByName: r.req_name, requestedAt: r.requested_at, decidedByName: r.dec_name, decidedAt: r.decided_at, decisionNote: r.decision_note });

export const getFix = (id: number): FixRequest | null => { const r = getDb().prepare(`${SELECT} WHERE r.id = ?`).get(id) as Db | undefined; return r ? toRow(r) : null; };

/** Requests a viewer may see: a super admin all of them, an admin the ones of their own branch. */
export function listFixes(opts: { branchId: number | null; status?: FixRequest["status"] }): FixRequest[] {
  const w: string[] = []; const a: unknown[] = [];
  if (opts.branchId != null) { w.push("r.branch_id = ?"); a.push(opts.branchId); }
  if (opts.status) { w.push("r.status = ?"); a.push(opts.status); }
  return (getDb().prepare(`${SELECT} ${w.length ? `WHERE ${w.join(" AND ")}` : ""} ORDER BY r.id DESC LIMIT 100`).all(...a) as Db[]).map(toRow);
}

export function requestFix(a: { branchId: number; userId: number; date: string; positionId: number; action: "clear" | "replace"; newUserId?: number | null; newShiftCodeId?: number | null; reason: string }): FixRequest {
  const db = getDb();
  const reason = a.reason.trim();
  if (reason.length < 5) throw new FixError("reason_required", "ระบุเหตุผลอย่างน้อย 5 ตัวอักษร");
  const cur = db.prepare("SELECT user_id FROM roster_assignments WHERE branch_id = ? AND assignment_date = ? AND position_id = ?").get(a.branchId, a.date, a.positionId) as { user_id: number } | undefined;
  if (!cur) throw new FixError("not_found", "ไม่พบรายการในตารางตำแหน่งและวันที่นี้");
  if (a.action === "replace" && (!a.newUserId || !a.newShiftCodeId)) throw new FixError("invalid", "เลือกพนักงานและกะใหม่");
  if (db.prepare("SELECT 1 FROM roster_fix_requests WHERE status = 'pending' AND branch_id = ? AND work_date = ? AND position_id = ?").get(a.branchId, a.date, a.positionId)) throw new FixError("bad_status", "มีคำขอแก้ไขช่องนี้ที่รออนุมัติอยู่แล้ว");
  const id = Number(db.prepare(`INSERT INTO roster_fix_requests (branch_id, work_date, position_id, action, from_user_id, new_user_id, new_shift_code_id, reason, requested_by) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(a.branchId, a.date, a.positionId, a.action, cur.user_id, a.action === "replace" ? a.newUserId : null, a.action === "replace" ? a.newShiftCodeId : null, reason, a.userId).lastInsertRowid);
  logPersonaAction(a.userId, "roster.fix.request", id);
  return getFix(id)!;
}

export function cancelFix(id: number, userId: number, isSuper: boolean): void {
  const r = getFix(id); if (!r) throw new FixError("not_found", "ไม่พบคำขอ");
  if (r.status !== "pending") throw new FixError("bad_status", "คำขอนี้ดำเนินการไปแล้ว");
  if (r.requestedBy !== userId && !isSuper) throw new FixError("forbidden", "ยกเลิกได้เฉพาะผู้ขอ");
  getDb().prepare("UPDATE roster_fix_requests SET status = 'cancelled', decided_by = ?, decided_at = ? WHERE id = ?").run(userId, new Date().toISOString(), id);
}

/** A super admin decides. Approving performs the change (unlocking a locked month for it) and leaves the month flagged as waiting for the edit announcement. */
export function decideFix(id: number, approve: boolean, adminId: number, note: string): FixRequest {
  const db = getDb();
  const r = getFix(id); if (!r) throw new FixError("not_found", "ไม่พบคำขอ");
  if (r.status !== "pending") throw new FixError("bad_status", "คำขอนี้ดำเนินการไปแล้ว");
  const now = new Date().toISOString();
  if (!approve) {
    if (note.trim().length < 3) throw new FixError("reason_required", "ระบุเหตุผลที่ไม่อนุมัติ");
    db.prepare("UPDATE roster_fix_requests SET status = 'rejected', decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?").run(adminId, now, note.trim(), id);
    logPersonaAction(adminId, "roster.fix.reject", id);
    return getFix(id)!;
  }
  const ym = r.date.slice(0, 7);
  db.transaction(() => {
    const cur = db.prepare("SELECT user_id FROM roster_assignments WHERE branch_id = ? AND assignment_date = ? AND position_id = ?").get(r.branchId, r.date, r.positionId) as { user_id: number } | undefined;
    if (!cur || cur.user_id !== r.fromUserId) throw new FixError("stale", "ช่องนี้ถูกแก้ไขไปแล้วหลังจากขอ ให้ปฏิเสธคำขอนี้แล้วให้ผู้ขอส่งใหม่");
    if (getMonthState(r.branchId, ym).status === "locked") unlockMonth(r.branchId, ym, adminId, `อนุมัติคำขอแก้ไขตาราง #${id}`);
    if (r.action === "clear") deleteAssignment({ branchId: r.branchId, date: r.date, positionId: r.positionId });
    else upsertAssignment({ branchId: r.branchId, date: r.date, positionId: r.positionId, userId: r.newUserId!, shiftCodeId: db.prepare("SELECT new_shift_code_id AS s FROM roster_fix_requests WHERE id = ?").pluck().get(id) as number, actingUserId: adminId });
    recordPublish(r.branchId, ym, "edit", adminId, null);
    markPendingEdit(r.branchId, ym);
    db.prepare("UPDATE roster_fix_requests SET status = 'approved', decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?").run(adminId, now, note.trim() || null, id);
  })();
  logPersonaAction(adminId, "roster.fix.approve", id);
  return getFix(id)!;
}
