// Counts of requests waiting for a person, shown as the red circle on a menu entry (owner 2026-12-24: "ถ้ามีคำขอ ให้ขึ้นแจ้งเตือนเป็นเลขวงกลมด้วย ทุกเมนู").
// Every counter is defensive: a table that is not migrated yet, or any error, just counts 0 — a badge is a convenience, never a reason for a page to fail.
import { getDb } from "./db";
import { approvalState } from "./pr-authority";
import { awaitingMySignature } from "./memos";
import { pendingExcusalCount } from "./late-excusals";
import { pendingBreakSkipCount } from "./break-skip";
import { countAwaiting as countFundingAwaiting } from "./funding";
import { canModule, type SessionUser } from "./auth";

const safe = (f: () => number): number => { try { return Math.max(0, f()); } catch { return 0; } };
const n = (sql: string, ...p: unknown[]): number => (getDb().prepare(sql).get(...p) as { n: number }).n;
/** `AND col IN (…)` for an admin's branch scope (null = every branch). */
const scopeSql = (col: string, ids: number[] | null): { sql: string; p: number[] } =>
  ids == null ? { sql: "", p: [] } : ids.length === 0 ? { sql: " AND 1 = 0", p: [] } : { sql: ` AND (${col} IS NULL OR ${col} IN (${ids.map(() => "?").join(",")}))`, p: ids };
/** People who belong to a scoped branch (leave and resignation requests have no branch of their own). */
const userScope = (ids: number[] | null): { sql: string; p: number[] } =>
  ids == null ? { sql: "", p: [] } : ids.length === 0 ? { sql: " AND 1 = 0", p: [] } : { sql: ` AND EXISTS (SELECT 1 FROM user_branches ub WHERE ub.user_id = r.user_id AND ub.branch_id IN (${ids.map(() => "?").join(",")}))`, p: ids };

export type AdminBadges = { ot: number; shift: number; leave: number; resignation: number; recruita: number; docs: number; inbox: number };
export function adminBadges(branchIds: number[] | null): AdminBadges {
  const s = scopeSql("branch_id", branchIds), u = userScope(branchIds);
  return {
    ot: safe(() => { const q = scopeSql("r.branch_id", branchIds); return n(`SELECT COUNT(*) AS n FROM ot_requests r WHERE ((r.status = 'pending' AND r.requested_until != '') OR (r.early_status = 'pending' AND r.requested_from IS NOT NULL))${q.sql}`, ...q.p); }),
    shift: safe(() => { const q = scopeSql("r.branch_id", branchIds); return n(`SELECT COUNT(*) AS n FROM shift_change_requests r WHERE r.status = 'pending'${q.sql}`, ...q.p); }),
    leave: safe(() => n(`SELECT COUNT(*) AS n FROM leave_requests r WHERE r.status = 'pending'${u.sql}`, ...u.p)),
    resignation: safe(() => n(`SELECT COUNT(*) AS n FROM resignation_requests r WHERE r.status = 'pending'${u.sql}`, ...u.p)),
    recruita: safe(() => n("SELECT COUNT(*) AS n FROM recruita_applications WHERE stage = 'applied'")),
    docs: safe(() => n(`SELECT COUNT(*) AS n FROM accounta_expenses WHERE review_status = 'draft'${s.sql}`, ...s.p)),
    inbox: safe(() => n(`SELECT COUNT(*) AS n FROM inbox_conversations WHERE status = 'open' AND unread > 0${s.sql}`, ...s.p))
  };
}

/** The purchase flow: PRs waiting for THIS person's signature, approved PRs waiting for a PO, ordered POs waiting for the goods. */
export function purchaseBadges(userId: number, canManage: boolean): { pr: number; po: number; receipt: number } {
  const pr = safe(() => {
    const ids = (getDb().prepare("SELECT id FROM purchase_requests WHERE status = 'submitted'").all() as Array<{ id: number }>).map((r) => r.id);
    let c = 0;
    for (const id of ids) { try { const st = approvalState(id); if (!st.approved && st.eligible.some((e) => e.id === userId) && !st.approvals.some((a) => a.userId === userId && a.decision === "approve")) c++; } catch { /* skip */ } }
    return c;
  });
  if (!canManage) return { pr, po: 0, receipt: 0 };
  return {
    pr,
    po: safe(() => n("SELECT COUNT(*) AS n FROM purchase_requests p WHERE p.status = 'approved' AND NOT EXISTS (SELECT 1 FROM purchase_orders o WHERE o.pr_id = p.id)")),
    receipt: safe(() => n("SELECT COUNT(*) AS n FROM purchase_requests WHERE status = 'ordered'"))
  };
}

/** One number per module (the red circle on the module tabs): everything waiting inside it, added up. `admin` = the admin console view. */
export function moduleBadges(user: SessionUser, admin: boolean): Record<string, number> {
  const out: Record<string, number> = {};
  const canPurchase = canModule(user, "accounta.manage");
  const pb = purchaseBadges(user.id, canPurchase);
  out.inventa = pb.pr + pb.po + pb.receipt + safe(() => awaitingMySignature(user.id).length);
  if (!admin) return out;
  const scope = user.role === "super_admin" ? null : user.adminBranchIds;
  const ab = adminBadges(scope);
  const db = () => getDb();
  const branch = user.activeBranchId;
  out.persona = ab.ot + ab.shift + ab.leave + ab.resignation
    + safe(() => pendingExcusalCount(db(), scope)) + safe(() => pendingBreakSkipCount(db(), scope))
    + safe(() => (branch ? n("SELECT COUNT(*) AS n FROM shift_unlock_requests r JOIN daily_reports dr ON dr.id = r.daily_report_id WHERE r.status = 'pending' AND dr.branch_id = ?", branch) : 0));
  out.reserva = safe(() => (branch ? n("SELECT COUNT(*) AS n FROM bookings WHERE branch_id = ? AND status = 'pending_review'", branch) : 0));
  out.recruita = ab.recruita;
  out.accounta = ab.docs + (canPurchase ? safe(() => countFundingAwaiting()) : 0);
  out.ir = safe(() => (branch && canModule(user, "ir.manage") ? n("SELECT COUNT(*) AS n FROM ir_reports WHERE branch_id = ? AND status IN ('new','reviewing','action')", branch) : 0));
  out.home = ab.inbox;
  return out;
}
