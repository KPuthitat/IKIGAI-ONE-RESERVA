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

export const OT_BUDGET_CUT_MESSAGE = "งบค่าแรงของเดือนนี้เต็มแล้ว — ระบบตัดโควตา OT จึงขอเพิ่มไม่ได้ (ผู้บริหารเปิดให้เป็นกรณีพิเศษได้)";

/**
 * "ถ้างบจ้างเกิน โอทีจะโดนตัด" (owner 2026-12-11): a request that would take the month past its OT envelope (labour budget − base labour − OT already asked) is refused
 * for staff — unless an executive of the branch files it (special case). The person's own earlier request for the same day is not counted against it (it is being replaced).
 */
export function otMonthCut(a: { userId: number; branchId: number; workDate: string; estCost: number; todayIso: string }): boolean {
  if (!(a.estCost > 0)) return false;
  if (canApproveOverQuota(a.userId, a.branchId)) return false;
  const bud = otBudget(a.branchId, a.workDate.slice(0, 7), a.todayIso);
  if (bud.headroom == null) return false;   // no labour budget set: nothing to cut against
  const own = getDb().prepare(`SELECT COALESCE(est_cost, 0) AS c FROM ot_requests WHERE user_id = ? AND work_date = ? AND (status IN ('approved','pending') OR early_status IN ('approved','pending'))`).get(a.userId, a.workDate) as { c: number } | undefined;
  return a.estCost > bud.headroom + (own?.c ?? 0) + 0.004;
}

export type OtRelease = {
  date: string;
  /** "open" = slots left · "full" = the day's quota is used up (a request needs an executive) · "cut" = the month's labour budget is gone (staff cannot ask) · "none" = no labour budget set, nothing is rationed */
  state: "open" | "full" | "cut" | "none";
  /** how many people the system releases for the day (the day's quota ÷ an average request), people already holding a request, and the places left */
  slots: number | null; taken: number; left: number | null;
  quota: number | null; avgCost: number | null; monthHeadroom: number | null;
};

/** "ปล่อยเป็นระบบ" (owner 2026-12-11): how many people the system lets work OT on a day, from the day's quota and the average cost of a request. `userId`'s own request is left out. */
export function otReleaseForDay(branchId: number, workDate: string, todayIso: string, userId: number | null = null): OtRelease {
  const day = otDayQuota(branchId, workDate, todayIso, userId);
  const bud = otBudget(branchId, workDate.slice(0, 7), todayIso);
  const taken = (getDb().prepare(`SELECT COUNT(*) AS n FROM ot_requests WHERE branch_id = ? AND work_date = ? AND user_id != ? AND (status IN ('approved','pending') OR early_status IN ('approved','pending'))`).get(branchId, workDate, userId ?? 0) as { n: number }).n;
  const avg = bud.ot.avgCost > 0 ? bud.ot.avgCost : null;
  if (day.quota == null) return { date: workDate, state: "none", slots: null, taken, left: null, quota: null, avgCost: avg, monthHeadroom: bud.headroom };
  const slots = avg ? Math.max(taken, Math.floor(day.quota / avg)) : null;   // never fewer places than people already holding one
  const left = slots == null ? null : Math.max(0, slots - taken);
  const cut = bud.headroom != null && bud.headroom <= 0;
  const state: OtRelease["state"] = cut ? "cut" : (day.left != null && day.left <= 0) || (left != null && left <= 0) ? "full" : "open";
  return { date: workDate, state, slots, taken, left, quota: day.quota, avgCost: avg, monthHeadroom: bud.headroom };
}
