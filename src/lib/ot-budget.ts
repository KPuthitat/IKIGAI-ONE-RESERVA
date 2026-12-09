// OT against the labour budget (owner 2026-12-09).
//   labour budget of the month (COL) = the month's sales base × COL% (budget plan, lib/budget-plan.ts)
//   projected base labour            = what the roster says the branch's staff will cost this month (full-timers' salary share, part-timers' hours × rate;
//                                       days already gone use the minutes really worked)
//   OT already asked (approved or waiting) is added; what is left is the OT HEADROOM.
// "How many more people may ask for OT?" = headroom ÷ the average cost of one OT request. A request beyond the headroom is still allowed but
// needs a written reason and is flagged for the approver. All figures are ESTIMATES in baht (gross pay, before SSO / withholding) — the page says so.
import { getDb } from "./db";
import { loadPayrollSettings, computeOtPay, type PayrollSettings } from "./payroll-compute";
import { getPlanPcts, planLines, pctFor, salesBasis, type SalesBasis } from "./budget-plan";
import { actualWorkedMinutesForUserDate, scheduledShiftEndForUserDate, effectiveShiftStartForUserDate, scheduledWorkMinutesByDateForUserRange } from "./roster";
import { materialPlan } from "./material-budget";

const round2 = (n: number) => Math.round(n * 100) / 100;
export const DEFAULT_OT_MINUTES = 120;     // used when nobody has asked yet / the person has no shift to measure from
const hhmm = (s: string): number => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };

type StaffRow = { id: number; employment_type: "ft" | "pt"; monthly_salary: number | null; hourly_rate: number | null; track_attendance: number };
function branchStaff(branchId: number): StaffRow[] {
  return getDb().prepare(`
    SELECT u.id, u.employment_type, u.monthly_salary, COALESCE(ub.hourly_rate, u.hourly_rate) AS hourly_rate, COALESCE(u.track_attendance, 1) AS track_attendance
    FROM users u JOIN user_branches ub ON ub.user_id = u.id AND ub.branch_id = ?
    WHERE u.status NOT IN ('disabled','resigned','terminated') AND COALESCE(u.is_test_account,0) = 0 AND u.employment_type IN ('ft','pt')`).all(branchId) as StaffRow[];
}
/** The hourly figure OT is priced from: part-timer's rate, full-timer's salary ÷ 30 ÷ 8 (as the pay engine does). */
export function hourlyOf(s: { employment_type: string | null; monthly_salary: number | null; hourly_rate: number | null }, settings: PayrollSettings): number {
  if (s.employment_type === "ft") return s.monthly_salary ? s.monthly_salary / 30 / 8 : 0;
  return s.hourly_rate && s.hourly_rate > 0 ? s.hourly_rate : settings.pt_default_hourly_rate;
}

export type OtEstimate = { minutes: number; cost: number; basis: "roster" | "default" };
/** Estimated cost of one OT request: minutes beyond the scheduled end (and before the scheduled start) priced by the company OT rule. */
export function estimateOt(userId: number, branchId: number, workDate: string, from: string | null, until: string | null, settings?: PayrollSettings): OtEstimate {
  const db = getDb();
  const st = settings ?? loadPayrollSettings(db, branchId);
  const s = db.prepare("SELECT employment_type, monthly_salary, COALESCE((SELECT ub.hourly_rate FROM user_branches ub WHERE ub.user_id = u.id AND ub.branch_id = ?), u.hourly_rate) AS hourly_rate FROM users u WHERE u.id = ?").get(branchId, userId) as { employment_type: string | null; monthly_salary: number | null; hourly_rate: number | null } | undefined;
  if (!s) return { minutes: 0, cost: 0, basis: "default" };
  const hourly = hourlyOf(s, st);
  const end = scheduledShiftEndForUserDate(userId, branchId, workDate), start = effectiveShiftStartForUserDate(userId, branchId, workDate);
  let minutes = 0, basis: OtEstimate["basis"] = "roster";
  if (until && end) { const d = hhmm(until) - hhmm(end); minutes += d > 0 ? d : d < -720 ? d + 1440 : 0; }   // past midnight counts
  else if (until && !end) { minutes += DEFAULT_OT_MINUTES; basis = "default"; }
  if (from && start) { const d = hhmm(start) - hhmm(from); if (d > 0) minutes += d; }
  else if (from && !start) { minutes += DEFAULT_OT_MINUTES; basis = "default"; }
  return { minutes, cost: round2(computeOtPay(minutes, hourly, st)), basis };
}

export type OtBudget = {
  branchId: number; ym: string; asOf: string;
  colPct: number | null; colPctSource: "month" | "year" | "rule" | "none"; basis: SalesBasis; colBudget: number | null;
  base: { total: number; spentToDate: number; ft: number; pt: number; people: number };
  ot: { approved: number; pending: number; total: number; requests: number; avgCost: number; avgIsDefault: boolean };
  headroom: number | null;          // budget − base − OT asked; null = no budget (no % / no sales base)
  moreRequests: number | null;      // how many more average OT requests the headroom allows (whole month)
  today: { share: number | null; people: number | null; asked: number };
  assumptions: string[];
};

export function otBudget(branchId: number, ym: string, todayIso: string): OtBudget {
  const db = getDb();
  const settings = loadPayrollSettings(db, branchId);
  const [y, m] = ym.split("-").map(Number);
  const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const first = `${ym}-01`, last = `${ym}-${String(dim).padStart(2, "0")}`;
  const year = y;

  // 1. the labour budget
  const lines = planLines(), plan = getPlanPcts(branchId, year);
  const pc = pctFor(plan, lines, ym, "COL");
  const basis = salesBasis(branchId, ym, todayIso);
  const colBudget = pc.pct != null && basis.basis > 0 ? round2((pc.pct / 100) * basis.basis) : null;

  // 2. projected base labour from the roster / time clock
  const staff = branchStaff(branchId);
  let ft = 0, pt = 0, spent = 0;
  const gone = (d: string) => d < todayIso;
  const elapsedDays = ym < todayIso.slice(0, 7) ? dim : ym > todayIso.slice(0, 7) ? 0 : Number(todayIso.slice(8, 10)) - 1;
  for (const s of staff) {
    if (s.employment_type === "ft") {
      const salary = s.monthly_salary ?? 0;
      if (!(salary > 0)) continue;
      // share of the person's month rostered at THIS branch (people on one branch only → 1)
      const rows = db.prepare("SELECT branch_id, COUNT(*) n FROM roster_assignments WHERE user_id = ? AND assignment_date BETWEEN ? AND ? GROUP BY branch_id").all(s.id, first, last) as Array<{ branch_id: number; n: number }>;
      const tot = rows.reduce((a, r) => a + r.n, 0), here = rows.find((r) => r.branch_id === branchId)?.n ?? 0;
      const nBranches = (db.prepare("SELECT COUNT(*) n FROM user_branches WHERE user_id = ?").get(s.id) as { n: number }).n || 1;
      const share = tot > 0 ? here / tot : 1 / nBranches;
      const cost = salary * share;
      ft += cost; spent += cost * (elapsedDays / dim);
    } else {
      const rate = hourlyOf(s, settings);
      if (!(rate > 0)) continue;
      const sched = scheduledWorkMinutesByDateForUserRange(s.id, first, last);
      let minutes = 0, spentMin = 0;
      for (let d = 1; d <= dim; d++) {
        const iso = `${ym}-${String(d).padStart(2, "0")}`;
        let mins: number;
        if (gone(iso)) mins = actualWorkedMinutesForUserDate(branchId, s.id, iso);
        else { const g = sched.get(iso) ?? 0; mins = g >= settings.break_threshold_minutes ? Math.max(0, g - settings.break_deduction_minutes) : g; }
        minutes += mins; if (gone(iso)) spentMin += mins;
      }
      pt += (minutes / 60) * rate; spent += (spentMin / 60) * rate;
    }
  }
  const base = { total: round2(ft + pt), spentToDate: round2(spent), ft: round2(ft), pt: round2(pt), people: staff.length };

  // 3. OT already asked this month (approved + waiting)
  const reqs = db.prepare(`SELECT user_id, work_date, requested_from, requested_until, status, early_status FROM ot_requests WHERE branch_id = ? AND work_date BETWEEN ? AND ?
      AND (status IN ('approved','pending') OR early_status IN ('approved','pending'))`).all(branchId, first, last) as Array<{ user_id: number; work_date: string; requested_from: string | null; requested_until: string; status: string; early_status: string | null }>;
  let approved = 0, pending = 0, count = 0, todayAsked = 0;
  for (const r of reqs) {
    const lateOk = r.status === "approved" || r.status === "pending", earlyOk = r.early_status === "approved" || r.early_status === "pending";
    const e = estimateOt(r.user_id, branchId, r.work_date, earlyOk ? r.requested_from : null, lateOk && r.requested_until ? r.requested_until : null, settings);
    if (e.cost <= 0) continue;
    count++; if (r.work_date === todayIso) todayAsked++;
    if (r.status === "approved" || r.early_status === "approved") approved += e.cost; else pending += e.cost;
  }
  const otTotal = round2(approved + pending);
  const avgIsDefault = count < 3;
  const refStaff = staff[0];
  const defaultCost = refStaff ? computeOtPay(DEFAULT_OT_MINUTES, hourlyOf(refStaff, settings), settings) : computeOtPay(DEFAULT_OT_MINUTES, settings.pt_default_hourly_rate, settings);
  const avgCost = round2(avgIsDefault ? defaultCost : otTotal / count);

  // 4. headroom and people
  const headroom = colBudget != null ? round2(colBudget - base.total - otTotal) : null;
  const moreRequests = headroom != null && avgCost > 0 ? Math.max(0, Math.floor(headroom / avgCost)) : null;

  // today's share of what is left: by the forecast sales of the remaining days (equal split when there is no forecast)
  let share: number | null = null, peopleToday: number | null = null;
  if (headroom != null && ym === todayIso.slice(0, 7)) {
    let w = 1, sum = Math.max(1, dim - Number(todayIso.slice(8, 10)) + 1);
    try {
      const plan2 = materialPlan(branchId, todayIso, basis.actualToDate);
      const pred = plan2.days.filter((d) => !d.closed);
      const total = pred.reduce((a, d) => a + d.predicted, 0), t = pred.find((d) => d.date === todayIso)?.predicted ?? 0;
      if (plan2.hasForecast && total > 0 && t > 0) { w = t; sum = total; }
    } catch { /* no forecast: equal split */ }
    share = round2(Math.max(0, headroom) * (w / sum));
    peopleToday = avgCost > 0 ? Math.floor(share / avgCost) : null;
  }

  return {
    branchId, ym, asOf: todayIso, colPct: pc.pct, colPctSource: pc.source, basis, colBudget, base,
    ot: { approved: round2(approved), pending: round2(pending), total: otTotal, requests: count, avgCost, avgIsDefault },
    headroom, moreRequests, today: { share, people: peopleToday, asked: todayAsked },
    assumptions: [
      "ตัวเลขเป็นค่าประมาณจากค่าจ้างก่อนหักประกันสังคมและภาษี",
      "พนักงานรายเดือนนับเงินเดือนตามสัดส่วนวันที่ลงตารางที่สาขานี้ · พนักงานรายชั่วโมงนับชั่วโมงที่ทำจริง (วันที่ผ่านแล้ว) และตามตารางงาน (วันที่เหลือ)",
      "ค่า OT คิดตามกติกา OT ของบริษัทจากเวลาที่ขอเกินเวลาเลิกงานตามตาราง",
      avgIsDefault ? `ยังมีคำขอ OT น้อยกว่า 3 ราย จึงใช้ OT ${DEFAULT_OT_MINUTES / 60} ชั่วโมงเป็นค่าเฉลี่ยต่อคำขอ` : "ค่าเฉลี่ยต่อคำขอคิดจากคำขอ OT ของเดือนนี้"
    ]
  };
}
