// Daily OT quota (owner 2026-12-10). The month's OT envelope (labour budget − the roster's base labour, before any OT) is shared over the month's days by
// the forecast sales of each day (equal shares when there is no forecast). A request that takes its day over the day's quota, or the month over the
// envelope, needs an EXECUTIVE to approve it (a branch admin may still reject). Estimates in baht, like the rest of lib/ot-budget.ts.
import { getDb } from "./db";
import { otBudget } from "./ot-budget";
import { materialPlan } from "./material-budget";
import { executivesFor } from "./pr-authority";

const round2 = (n: number) => Math.round(n * 100) / 100;
export type OtQuotaKind = "day" | "month";

export type OtDayQuota = { date: string; envelope: number | null; quota: number | null; used: number; left: number | null };

/** The day's share of the month's OT envelope and what OT is already asked for it (approved or waiting; `excludeUserId`'s own request is left out — it is being replaced). */
export function otDayQuota(branchId: number, workDate: string, todayIso: string, excludeUserId: number | null = null): OtDayQuota {
  const ym = workDate.slice(0, 7);
  const [y, m] = ym.split("-").map(Number);
  const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const bud = otBudget(branchId, ym, todayIso);
  const envelope = bud.colBudget == null ? null : Math.max(0, round2(bud.colBudget - bud.base.total));
  const days = Array.from({ length: dim }, (_, i) => `${ym}-${String(i + 1).padStart(2, "0")}`);
  const w = new Map<string, number>(days.map((d) => [d, 1]));
  try {   // forecast sales as the weights (a closed day gets none); days the forecast does not cover get the average
    const from = ym === todayIso.slice(0, 7) ? todayIso : ym > todayIso.slice(0, 7) ? `${ym}-01` : null;
    if (from) {
      const plan = materialPlan(branchId, from, 0);
      if (plan.hasForecast) {
        const pred = plan.days.filter((d) => d.date.startsWith(ym));
        const open = pred.filter((d) => !d.closed && d.predicted > 0);
        const avg = open.length ? open.reduce((a, d) => a + d.predicted, 0) / open.length : 1;
        for (const d of days) w.set(d, avg);
        for (const d of pred) w.set(d.date, d.closed ? 0 : d.predicted);
      }
    }
  } catch { /* no forecast: equal shares */ }
  const total = [...w.values()].reduce((a, x) => a + x, 0);
  const quota = envelope == null || total <= 0 ? null : round2(envelope * ((w.get(workDate) ?? 0) / total));
  const used = (getDb().prepare(`SELECT COALESCE(SUM(est_cost), 0) AS s FROM ot_requests
      WHERE branch_id = ? AND work_date = ? AND user_id != ? AND (status IN ('approved','pending') OR early_status IN ('approved','pending'))`).get(branchId, workDate, excludeUserId ?? 0) as { s: number }).s;
  return { date: workDate, envelope, quota, used: round2(used), left: quota == null ? null : round2(quota - used) };
}

/** Does this request (cost in baht) go beyond the day's quota, or beyond the month's OT envelope? `null` = within both (or there is no budget to measure against). */
export function classifyOtQuota(branchId: number, workDate: string, cost: number, todayIso: string, userId: number): { kind: OtQuotaKind | null; day: OtDayQuota; monthLeft: number | null } {
  const day = otDayQuota(branchId, workDate, todayIso, userId);
  const bud = otBudget(branchId, workDate.slice(0, 7), todayIso);   // the request itself is already in the month's OT asked
  const monthLeft = bud.headroom;
  if (monthLeft != null && monthLeft < 0) return { kind: "month", day, monthLeft };
  if (day.quota != null && day.used + cost > day.quota + 0.004) return { kind: "day", day, monthLeft };
  return { kind: null, day, monthLeft };
}

/** May this person approve an over-quota OT request of this branch? Executives of the branch's company, the top executive and the system owner. */
export function canApproveOverQuota(userId: number, branchId: number | null): boolean {
  return executivesFor(branchId).includes(userId);
}
