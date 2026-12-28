import { requireAdmin } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { otBranchClause } from "@/lib/ot-scope";
import { canApproveOverQuota } from "@/lib/ot-quota";
import { estimateOt, otBudget } from "@/lib/ot-budget";
import { scheduledShiftEndForUserDate } from "@/lib/roster";
import { listBreakSkipsForReview } from "@/lib/break-skip";
import OtApprovalsClient, { type OtRow, type OtStaff } from "./OtApprovalsClient";

export const dynamic = "force-dynamic";

// /admin/persona/ot-approvals — supervisor/admin approves or rejects
// staff overtime requests. Approved OT credits the "ทำงานล่วงเวลา"
// column at payroll time (owner 2026-06-03). Admins can also ADD OT
// directly for a staff member (owner 2026-06-14) — see AddOtForm.
export default function OtApprovalsPage() {
  const user = requireAdmin();
  const db = getDb();

  // Staff in the admin's active branch — targets for the "add OT" form.
  // Scoped to the active branch because the add API records OT against it.
  const staff = (user.activeBranchId
    ? db.prepare(`
        SELECT DISTINCT u.id, u.display_name, u.title_prefix, u.employment_type
        FROM users u
        INNER JOIN user_branches ub ON ub.user_id = u.id AND ub.branch_id = ?
        WHERE u.status NOT IN ('disabled', 'resigned', 'terminated')
          AND u.employment_type IN ('pt', 'ft')
          AND u.is_test_account = 0
        ORDER BY CASE WHEN u.employment_type = 'ft' THEN 0 ELSE 1 END, u.display_name
      `).all(user.activeBranchId)
    : []) as OtStaff[];

  const scope = otBranchClause(user);
  const rows = db.prepare(`
    SELECT o.id, o.user_id, o.work_date, o.requested_until, o.requested_from,
           o.status, o.early_status,
           o.branch_id, o.created_at, o.decided_at, o.est_cost, o.over_budget, o.over_budget_reason, o.is_backdated, o.backdate_reason, o.over_quota, o.over_quota_kind,
           o.note, o.source, o.self_reason, o.staff_answer, o.batch_id, o.req_minutes, COALESCE(o.area, ob.area) AS area, ob.reason, bu.display_name AS filed_by_name,
           u.display_name, u.title_prefix,
           b.name AS branch_name,
           du.display_name AS decided_by_name
    FROM ot_requests o
    JOIN users u ON u.id = o.user_id
    LEFT JOIN branches b ON b.id = o.branch_id
    LEFT JOIN users du ON du.id = o.decided_by
    LEFT JOIN ot_batches ob ON ob.id = o.batch_id
    LEFT JOIN users bu ON bu.id = ob.filed_by
    WHERE 1=1 ${scope?.sql ?? ""}
    ORDER BY CASE WHEN (o.status = 'pending' AND o.requested_until != '')
                    OR (o.early_status = 'pending' AND o.requested_from IS NOT NULL)
                  THEN 0 ELSE 1 END,
             o.work_date DESC, o.id DESC
    LIMIT 400
  `).all(...(scope?.params ?? [])) as OtRow[];

  // the real clock-out of each request's day (BKK day = 17:00Z the day before … 17:00Z)
  const lastOut = db.prepare("SELECT MAX(ts) t FROM time_entries WHERE user_id = ? AND type = 'out' AND ts >= ? AND ts < ?");
  for (const r of rows) {
    const t0 = new Date(`${r.work_date}T00:00:00+07:00`).getTime();
    const t = (lastOut.get(r.user_id, new Date(t0).toISOString(), new Date(t0 + 86400_000).toISOString()) as { t: string | null }).t;
    // requests keyed before the estimate existed (or at 0) are estimated now, so the card never says "0 baht" for real overtime
    if (!(r.est_cost && r.est_cost > 0) && r.branch_id != null && (r.requested_until || r.requested_from)) {
      try { r.est_cost = estimateOt(r.user_id, r.branch_id, r.work_date, r.requested_from, r.requested_until || null).cost; } catch { /* the estimate is a convenience */ }
    }
    // the rostered end of that day, so the real clock-out can be compared with it
    if (r.branch_id != null) { try { r.sched_out = scheduledShiftEndForUserDate(r.user_id, r.branch_id, r.work_date); } catch { /* shown only as a hint */ } }
    if (r.branch_id != null) {
      try { r.sched_in = (db.prepare("SELECT MIN(s.start_time) AS t FROM roster_assignments a JOIN shift_codes s ON s.id = a.shift_code_id WHERE a.user_id = ? AND a.branch_id = ? AND a.assignment_date = ?").get(r.user_id, r.branch_id, r.work_date) as { t: string | null }).t; } catch { /* shown only as a hint */ }
    }
    r.actual_out = t ? new Date(new Date(t).getTime() + 7 * 3600_000).toISOString().slice(11, 16) : null;
  }
  // "ขอทำงานเวลาพัก" requests are approved on this same page (owner 2026-12-28: this page is the approval of every kind of overtime)
  const breaks = listBreakSkipsForReview(db, user.role === "super_admin" ? null : user.adminBranchIds, true);
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const bud = user.activeBranchId ? otBudget(user.activeBranchId, today.slice(0, 7), today) : null;
  const summary = {
    ym: today.slice(0, 7), approved: bud?.ot.approved ?? 0, pending: bud?.ot.pending ?? 0, headroom: bud?.headroom ?? null,
    envelope: bud?.colBudget != null ? Math.max(0, bud.colBudget - bud.base.total) : null
  };

  return (
    <div className="space-y-4">
      <OtApprovalsClient rows={rows} breaks={breaks} staff={staff} summary={summary} isExec={canApproveOverQuota(user.id, user.activeBranchId ?? null) || user.role === "super_admin"} />
    </div>
  );
}
