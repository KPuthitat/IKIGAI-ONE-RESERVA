// Delegated purchase-request keying (owner 2026-12-05).
//
// When the branch admin (หัวหน้างาน) is away, busy, or hands the job over, another staff member may key PRs for the day —
// but only AFTER a supervisor has acknowledged it with their PIN. The acknowledgement is valid for one Bangkok day and one
// branch. The delegate may key / edit / submit PRs and see the quota; issuing a PO, receiving and linking bills stay with the
// admins. The PR keeps the delegate as the requester and records which supervisor it was keyed for (purchase_requests.delegated_for).

import { getDb } from "./db";
import { verifyAdminPin } from "./admin-pin";

export type DelegationStatus = "pending" | "acknowledged" | "declined" | "cancelled";
export type Delegation = {
  id: number; branchId: number; branchName: string; delegateUserId: number; delegateName: string;
  supervisorUserId: number | null; supervisorName: string | null; status: DelegationStatus;
  note: string; requestedAt: string; decidedAt: string | null; validDate: string | null;
};
export class DelegationError extends Error {
  constructor(public code: "not_found" | "bad_status" | "forbidden" | "no_supervisor" | "bad_pin" | "no_pin" | "already_pending" | "own_request" | "not_staff", msg: string) { super(msg); }
}

export const todayBkk = (): string => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

type Row = {
  id: number; branch_id: number; branch_name: string; delegate_user_id: number; delegate_name: string;
  supervisor_user_id: number | null; supervisor_name: string | null; status: DelegationStatus;
  note: string; requested_at: string; decided_at: string | null; valid_date: string | null;
};
const SELECT = `SELECT d.*, b.name AS branch_name, du.display_name AS delegate_name, su.display_name AS supervisor_name
  FROM pr_delegations d JOIN branches b ON b.id = d.branch_id JOIN users du ON du.id = d.delegate_user_id
  LEFT JOIN users su ON su.id = d.supervisor_user_id`;
const toRow = (r: Row): Delegation => ({
  id: r.id, branchId: r.branch_id, branchName: r.branch_name, delegateUserId: r.delegate_user_id, delegateName: r.delegate_name,
  supervisorUserId: r.supervisor_user_id, supervisorName: r.supervisor_name, status: r.status, note: r.note,
  requestedAt: r.requested_at, decidedAt: r.decided_at, validDate: r.valid_date
});

export function getDelegation(id: number): Delegation | null {
  const r = getDb().prepare(`${SELECT} WHERE d.id = ?`).get(id) as Row | undefined;
  return r ? toRow(r) : null;
}

/** Can this user acknowledge (be the supervisor) for the branch? A branch admin, a C-level user or a super admin. */
export function canSupervise(userId: number, branchId: number): boolean {
  const u = getDb().prepare("SELECT role, COALESCE(is_c_level,0) AS c, status FROM users WHERE id = ?").get(userId) as { role: string; c: number; status: string } | undefined;
  if (!u || u.status === "disabled" || u.status === "resigned") return false;
  if (u.role === "super_admin" || u.c === 1) return true;
  if (u.role !== "admin") return false;
  return !!getDb().prepare("SELECT 1 FROM user_branches WHERE user_id = ? AND branch_id = ? AND COALESCE(is_admin, 0) = 1").get(userId, branchId);
}

/** Who may be asked: the person's direct manager when that manager can supervise the branch, otherwise every supervisor of the branch. */
export function supervisorCandidates(delegateUserId: number, branchId: number): Array<{ id: number; name: string; lineUserId: string | null }> {
  const db = getDb();
  const mgr = db.prepare("SELECT reports_to_user_id AS m FROM users WHERE id = ?").get(delegateUserId) as { m: number | null } | undefined;
  const pick = (ids: number[]) => ids.filter((id) => id !== delegateUserId && canSupervise(id, branchId)).map((id) => {
    const u = db.prepare("SELECT display_name AS n, line_user_id AS l FROM users WHERE id = ?").get(id) as { n: string; l: string | null };
    return { id, name: u.n, lineUserId: u.l };
  });
  if (mgr?.m != null) {
    const direct = pick([mgr.m]);
    if (direct.length) return direct;
  }
  const admins = (db.prepare(
    `SELECT DISTINCT u.id FROM users u LEFT JOIN user_branches ub ON ub.user_id = u.id AND ub.branch_id = ? AND COALESCE(ub.is_admin,0) = 1
      WHERE u.status NOT IN ('disabled','resigned') AND (u.role = 'super_admin' OR COALESCE(u.is_c_level,0) = 1 OR (u.role = 'admin' AND ub.user_id IS NOT NULL))`
  ).all(branchId) as Array<{ id: number }>).map((r) => r.id);
  return pick(admins);
}

/** The delegate asks a supervisor to acknowledge. One open request per person and branch. */
export function requestDelegation(delegateUserId: number, branchId: number, note = ""): { delegation: Delegation; candidates: ReturnType<typeof supervisorCandidates> } {
  const db = getDb();
  const u = db.prepare("SELECT role, status FROM users WHERE id = ?").get(delegateUserId) as { role: string; status: string } | undefined;
  if (!u || u.status === "disabled" || u.status === "resigned") throw new DelegationError("forbidden", "บัญชีนี้ใช้งานไม่ได้");
  if (!db.prepare("SELECT 1 FROM user_branches WHERE user_id = ? AND branch_id = ?").get(delegateUserId, branchId)) throw new DelegationError("forbidden", "ไม่ได้อยู่ในสาขานี้");
  const candidates = supervisorCandidates(delegateUserId, branchId);
  if (candidates.length === 0) throw new DelegationError("no_supervisor", "ไม่พบหัวหน้างานที่รับทราบได้ในสาขานี้");
  const open = db.prepare("SELECT id FROM pr_delegations WHERE delegate_user_id = ? AND branch_id = ? AND status = 'pending'").get(delegateUserId, branchId) as { id: number } | undefined;
  if (open) throw new DelegationError("already_pending", "มีคำขอที่รอหัวหน้างานรับทราบอยู่แล้ว");
  const id = Number(db.prepare("INSERT INTO pr_delegations (branch_id, delegate_user_id, note) VALUES (?, ?, ?)").run(branchId, delegateUserId, note.trim().slice(0, 300)).lastInsertRowid);
  return { delegation: getDelegation(id)!, candidates };
}

/** A supervisor acknowledges with their own PIN: valid for today (Bangkok) and this branch only. */
export function acknowledgeDelegation(id: number, supervisorUserId: number, pin: string): Delegation {
  const d = getDelegation(id);
  if (!d) throw new DelegationError("not_found", "ไม่พบคำขอ");
  if (d.status !== "pending") throw new DelegationError("bad_status", "คำขอนี้ถูกดำเนินการไปแล้ว");
  if (d.delegateUserId === supervisorUserId) throw new DelegationError("own_request", "รับทราบคำขอของตัวเองไม่ได้");
  if (!canSupervise(supervisorUserId, d.branchId)) throw new DelegationError("forbidden", "ไม่มีสิทธิ์รับทราบของสาขานี้");
  const p = verifyAdminPin(supervisorUserId, (pin ?? "").trim());
  if (!p.ok) throw new DelegationError(p.reason === "no_pin" ? "no_pin" : "bad_pin", p.reason === "no_pin" ? "ยังไม่ได้ตั้ง PIN" : "PIN ไม่ถูกต้อง");
  getDb().prepare("UPDATE pr_delegations SET status = 'acknowledged', supervisor_user_id = ?, decided_at = datetime('now'), valid_date = ? WHERE id = ? AND status = 'pending'")
    .run(supervisorUserId, todayBkk(), id);
  return getDelegation(id)!;
}

export function declineDelegation(id: number, supervisorUserId: number): Delegation {
  const d = getDelegation(id);
  if (!d) throw new DelegationError("not_found", "ไม่พบคำขอ");
  if (d.status !== "pending") throw new DelegationError("bad_status", "คำขอนี้ถูกดำเนินการไปแล้ว");
  if (!canSupervise(supervisorUserId, d.branchId)) throw new DelegationError("forbidden", "ไม่มีสิทธิ์ของสาขานี้");
  getDb().prepare("UPDATE pr_delegations SET status = 'declined', supervisor_user_id = ?, decided_at = datetime('now') WHERE id = ? AND status = 'pending'").run(supervisorUserId, id);
  return getDelegation(id)!;
}

/** The requester withdraws a pending request, or a supervisor revokes today's acknowledgement. */
export function cancelDelegation(id: number, userId: number): Delegation {
  const d = getDelegation(id);
  if (!d) throw new DelegationError("not_found", "ไม่พบคำขอ");
  if (d.status !== "pending" && d.status !== "acknowledged") throw new DelegationError("bad_status", "คำขอนี้ปิดไปแล้ว");
  if (d.delegateUserId !== userId && !canSupervise(userId, d.branchId)) throw new DelegationError("forbidden", "ไม่มีสิทธิ์");
  getDb().prepare("UPDATE pr_delegations SET status = 'cancelled', decided_at = datetime('now') WHERE id = ?").run(id);
  return getDelegation(id)!;
}

/** The acknowledgement that lets `userId` key PRs for `branchId` today, or null. The supervisor must still be able to supervise. */
export function activeDelegation(userId: number, branchId: number, today = todayBkk()): Delegation | null {
  const r = getDb().prepare(`${SELECT} WHERE d.delegate_user_id = ? AND d.branch_id = ? AND d.status = 'acknowledged' AND d.valid_date = ? ORDER BY d.id DESC LIMIT 1`)
    .get(userId, branchId, today) as Row | undefined;
  if (!r) return null;
  if (r.supervisor_user_id == null || !canSupervise(r.supervisor_user_id, r.branch_id)) return null;
  return toRow(r);
}

/** Branches the user may key PRs for today through an acknowledgement. */
export function delegatedBranchIds(userId: number, today = todayBkk()): number[] {
  const rows = getDb().prepare("SELECT DISTINCT branch_id FROM pr_delegations WHERE delegate_user_id = ? AND status = 'acknowledged' AND valid_date = ?").all(userId, today) as Array<{ branch_id: number }>;
  return rows.map((r) => r.branch_id).filter((b) => activeDelegation(userId, b, today) != null);
}

export function pendingForSupervisor(supervisorUserId: number): Delegation[] {
  const rows = (getDb().prepare(`${SELECT} WHERE d.status = 'pending' ORDER BY d.id DESC LIMIT 100`).all() as Row[]).map(toRow);
  return rows.filter((d) => d.delegateUserId !== supervisorUserId && canSupervise(supervisorUserId, d.branchId));
}

export function listForDelegate(userId: number, limit = 10): Delegation[] {
  return (getDb().prepare(`${SELECT} WHERE d.delegate_user_id = ? ORDER BY d.id DESC LIMIT ?`).all(userId, limit) as Row[]).map(toRow);
}
