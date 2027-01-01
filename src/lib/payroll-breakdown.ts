// Per-day breakdown of a single staff's pay-period line (owner 2026-09-05,
// extracted from the admin breakdown route so the payslip and the admin modal
// share ONE source of truth — a dispute document must match the modal exactly).
//
// Reads the raw time_entries inside [period_start, period_end], pairs them up
// (in → out), replays the pay engine per day (grace clamp → scheduled break →
// regular/OT split → approved OT → pay), and lays admin per-day overrides on
// top. Non-worked days become status rows (ลา / วันหยุด / ขาดงาน). FT ประจำ days
// carry a DELTA (double-pay premium + OT) from the monthly salary, not a full
// per-day amount, so the table ties out to payroll_lines.

import type Database from "better-sqlite3";
import {
  applyPtGrace, pickScheduled, deductBreak, splitRegularOt, computeOtPay,
  overlaySwapShifts, branchHourlyRateSelect, keepEntryForBranch, loadDayBranchMap,
  holidayPremiumApplies, isFtPartialMonth, loadPayrollSettings, isRestDayWork, loadRestDayWorkDates, REST_DAY_OT_MULT,
  approvedBreakSkipRows, breakSkipPartMinutes,
  type ScheduledShift
} from "@/lib/payroll-compute";
import { resolveSiblingPeriods } from "@/lib/payroll-cycle";
import { leaveBalanceForYear } from "@/lib/leave";
import { reallocOptions, requestDays } from "@/lib/leave-realloc";

type EntryRow = { id: number; ts: string; type: "in" | "out"; selfie_path: string | null; branch_id: number | null };

export type DayPair = {
  date: string;
  workIn: string | null;
  workOut: string | null;
  durationMinutes: number;
  schedIn: string | null;
  schedOut: string | null;
  breakMinutes: number;
  effectiveMinutes: number;
  otMinutes: number;
  otPay: number;
  // Premium baht earned on a ×2 / ×1.5 day = worked-hours × rate × (mult−1).
  // Uniform for PT and FT (for a salaried FT this equals the double-pay bonus
  // that rides in other_additions). 0 on a normal day.
  premiumPay: number;
  pay: number;
  edited: boolean;
  lateMin: number;
  /** Minutes of the lunch break worked on an approved break-skip — paid as OT (owner 2027-01-02: must be visible). */
  breakSkipMin?: number;
  earlyMin: number;
  holiday: boolean;
  double: boolean;
  // Worked a weekly rest day (no work shift on the roster): FT +1× / PT 2× on regular
  // hours, 3× on approved OT (Thai labour law; owner 2026-10-04). premiumPay carries
  // the extra 1× for such a day.
  restDay: boolean;
  publicHoliday: boolean;
  holidayChoice: "defer" | "use" | null;
  branch: string | null;
  branch_id: number | null;
  statusLabel: string | null;
  // On a leave day: the balance of that leave type for the year, e.g. "1 วัน (คงเหลือ 2 วัน)" (owner 2027-01-02).
  leaveNote?: string | null;
  // An approved unpaid leave that the admin may move onto another type with balance left (owner 2027-01-02).
  leaveId?: number | null;
  /** A leave that was moved off unpaid leave can be put back (deducted from the salary, not counted as leave). */
  leaveRevertId?: number | null;
  /** A one-day leave (unpaid, or moved off unpaid) whose hours can be corrected to what was really taken. */
  leaveHoursId?: number | null;
  // Set when an admin moved an unpaid leave onto this type: "เปลี่ยนจากลาไม่รับค่าจ้างเป็นลาพักร้อน" (owner 2027-01-02).
  leaveChange?: string | null;
  reallocOptions?: Array<{ code: string; label: string; remaining: number }>;
  // Approved early-start (HH:MM) when it actually applied to THIS pair — i.e. work
  // was counted from before the shift. Null unless an early OT was approved and a
  // scheduled shift + clock-out let it take effect (matches what the pay used).
  otFrom: string | null;
  // ละทิ้งงานกลางคัน (owner 2026-09-28): admin marked this day a walk-off and kept an
  // evidence note. Pay is still computed from the (admin-entered) clock-out.
  walkOff: boolean;
  note: string | null;
};

type FieldOv = {
  clock_in: string | null; clock_out: string | null;
  sched_in: string | null; sched_out: string | null;
  break_min: number | null; worked_min: number | null;
  ot_min: number | null; ot_pay: number | null; ot_until: string | null;
  unpaid_absence: number | null;
  walk_off: number | null; note: string | null;
};

type ShiftTag = { code: string; name: string | null; color: string | null };

/** statusLabel of a no-clock employee's rostered day (shown instead of ขาดงาน). */
export const ROSTER_LABEL = "ตามตารางกะ";

export type BreakdownDay = {
  date: string;
  pairs: DayPair[];
  totalMinutes: number;
  effectiveMinutes: number;
  breakMinutes: number;
  otMinutes: number;
  otPay: number;
  premiumPay: number;         // ×2 / ×1.5 premium baht for the day
  double: boolean;            // day worked on a วันจ่ายสองเท่า (its premium is booked as OT)
  holiday: boolean;           // day worked on a วันพิเศษ PT (×1.5; premium stays in base)
  absenceDeduction: number;   // ฿ deducted for a confirmed unpaid absence (FT salary/30), else 0
  pay: number;
  edited: boolean;
  override: FieldOv | null;
  otUntil: string | null;
  otApprovedUntil: string | null;
  breakSkipMin?: number;
  shift: ShiftTag | null;
};

export type LineBreakdown = {
  is_pt: boolean;
  period_start: string;
  period_end: string;
  period_branch_id: number | null;
  branch_options: Array<{ id: number; name: string; status: string }>;
  ftMonthly: boolean;
  salaryBase: number;
  doublePremium: number;
  /** Extra pay for regular hours worked on a weekly rest day (FT +1×, PT the 2nd 1×) —
   *  rides inside ค่าล่วงเวลา like the double-pay premium. */
  restDayPremium: number;
  actualBase: number;
  actualOt: number;
  actualTotal: number;
  /** Saved ค่าล่วงเวลา minus what the daily table adds up to (0 when they agree) and the days an admin typed OT minutes / baht on by hand — the usual cause of a gap. */
  otGap: number;
  /** What was deducted from the salary for unpaid leave / unexcused absence, and the unpaid-leave requests that overlap the period (so the deduction can be traced). */
  unpaidDeduction: { days: number; amount: number; requests: Array<{ id: number; from: string; to: string; days: number; status: string }> };
  otOverrides: Array<{ date: string; otMin: number | null; otPay: number | null }>;
  days: BreakdownDay[];
  selfies: Array<{ entryId: number; date: string; time: string; type: "in" | "out" }>;
};

// Asia/Bangkok ISO date (YYYY-MM-DD) for a given UTC ISO timestamp.
function bkkDate(iso: string): string {
  const d = new Date(iso);
  d.setUTCHours(d.getUTCHours() + 7);
  return d.toISOString().slice(0, 10);
}
function bkkHHMM(iso: string): string {
  const d = new Date(iso);
  d.setUTCHours(d.getUTCHours() + 7);
  return d.toISOString().slice(11, 16);
}

/**
 * Build the per-day breakdown for (periodId, userId). Returns null when the
 * period doesn't exist. Pure read — never writes. Shared by the admin modal
 * route and the payslip's per-day log.
 */
export function buildLineBreakdown(
  db: Database.Database, periodId: number, userId: number
): LineBreakdown | null {
  const period = db.prepare(`
    SELECT period_start, period_end, branch_id FROM payroll_periods WHERE id = ?
  `).get(periodId) as { period_start: string; period_end: string; branch_id: number | null } | undefined;
  if (!period) return null;

  const siblings = period.branch_id != null ? resolveSiblingPeriods(db, periodId) : [];
  const branchOptions = siblings
    .filter((s) => s.branch_name != null)
    .map((s) => ({ id: s.branch_id, name: s.branch_name as string, status: s.status }));

  const emp = db.prepare(`
    SELECT employment_type, ${branchHourlyRateSelect(period.branch_id)}, monthly_salary, track_attendance, pt_started_at FROM users WHERE id = ?
  `).get(userId) as { employment_type: "pt" | "ft" | null; hourly_rate: number | null; monthly_salary: number | null; track_attendance: number | null; pt_started_at: string | null } | undefined;
  // FT→PT switch (owner 2026-08-31): from pt_started_at's month the pay engine treats the person as PART-TIME (hourly)
  // although the stored type stays 'ft' — read the same effective type here, otherwise the table would show a converted
  // part-timer as a salaried employee ("อยู่ในเงินเดือน") while the money was computed per hour (owner 2026-11-04).
  const effType: "pt" | "ft" | null = emp?.pt_started_at != null && period.period_start.slice(0, 7) >= emp.pt_started_at.slice(0, 7) ? "pt" : (emp?.employment_type ?? null);
  const isPt = effType === "pt";
  const isExec = effType === "ft" && emp?.track_attendance === 0;
  // Rest-day rule inputs — same eligibility (FT with a time clock) + approved extra-shift
  // dates as the pay engine.
  const restEligible = effType === "ft" && emp?.track_attendance !== 0;
  const restWorkDates = loadRestDayWorkDates(db, period.period_start, period.period_end, userId).get(userId);

  // ไม่ต้องลงเวลา (track_attendance = 0): there are no punches, so the ROSTER is the
  // record of the days worked. Pay already follows it (PT: rosterShifts in the pay
  // engine; salaried exec: flat salary) — the table must show those shifts instead of
  // reading every unpunched day as ขาดงาน (owner 2026-10-04).
  const noClock = emp?.track_attendance === 0 && (effType === "pt" || effType === "ft");

  const settings = loadPayrollSettings(db, period.branch_id);
  const ptRate = emp?.hourly_rate ?? settings.pt_default_hourly_rate;
  const ftHourlyEquiv = emp?.monthly_salary ? emp.monthly_salary / 30 / 8 : 0;
  const rateForPay = isPt ? ptRate : ftHourlyEquiv;
  const round2 = (x: number) => Math.round(x * 100) / 100;
  const ftMonthly = effType === "ft" && !!emp?.monthly_salary;
  const lineRow = db.prepare(
    `SELECT base_pay, ot_pay, unpaid_leave_days, unpaid_leave_deduction FROM payroll_lines WHERE period_id = ? AND user_id = ?`
  ).get(periodId, userId) as { base_pay: number; ot_pay: number; unpaid_leave_days: number | null; unpaid_leave_deduction: number | null } | undefined;
  const actualBase = lineRow?.base_pay ?? 0;
  const actualOt = lineRow?.ot_pay ?? 0;
  const branchNameById = new Map<number, string>(
    (db.prepare("SELECT id, name FROM branches").all() as Array<{ id: number; name: string }>).map((b) => [b.id, b.name])
  );
  const dayBranchByDate = new Map<string, number>(
    (db.prepare(
      "SELECT work_date, branch_id FROM payroll_day_branch WHERE user_id = ? AND work_date >= ? AND work_date <= ?"
    ).all(userId, period.period_start, period.period_end) as Array<{ work_date: string; branch_id: number }>)
      .map((r) => [r.work_date, r.branch_id])
  );
  const effBranchId = (date: string, punchBranch: number | null): number | null =>
    dayBranchByDate.get(date) ?? punchBranch;

  const phRows = db.prepare(`
    SELECT date, pt_special, double_pay FROM public_holidays WHERE date >= ? AND date <= ?
  `).all(period.period_start, period.period_end) as Array<{ date: string; pt_special: number; double_pay: number }>;
  // Per-branch premium scope (owner 2026-09-05) — mirror the pay engine.
  const premiumScope = new Map<string, number[]>();
  for (const r of db.prepare(
    "SELECT date, branch_id FROM holiday_branch_scope WHERE date >= ? AND date <= ?"
  ).all(period.period_start, period.period_end) as Array<{ date: string; branch_id: number }>) {
    (premiumScope.get(r.date) ?? premiumScope.set(r.date, []).get(r.date)!).push(r.branch_id);
  }
  const premiumApplies = (date: string) => holidayPremiumApplies(premiumScope.get(date), period.branch_id);
  const holidaySet = new Set(phRows.filter((h) => h.pt_special === 1 && premiumApplies(h.date)).map((h) => h.date));
  const publicHolidaySet = new Set(phRows.map((h) => h.date));
  const doubleSet = new Set(phRows.filter((h) => h.double_pay === 1 && premiumApplies(h.date)).map((h) => h.date));
  const holidayChoiceByDate = new Map<string, "defer" | "use">();
  for (const r of db.prepare(
    `SELECT work_date, choice FROM holiday_work_choices
     WHERE user_id = ? AND work_date >= ? AND work_date <= ?`
  ).all(userId, period.period_start, period.period_end) as Array<{ work_date: string; choice: "defer" | "use" }>) {
    holidayChoiceByDate.set(r.work_date, r.choice);
    if (r.choice === "use") doubleSet.add(r.work_date);
  }

  const addDayYmd = (ymd: string): string => {
    const d = new Date(`${ymd}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  };
  const rosterRows = db.prepare(`
    SELECT ra.assignment_date, sc.start_time, sc.end_time, sc.break_start, sc.break_end,
           sc.code, sc.name AS shift_name, sc.color
    FROM roster_assignments ra
    JOIN shift_codes sc ON sc.id = ra.shift_code_id
    WHERE ra.user_id = ? AND ra.assignment_date >= ? AND ra.assignment_date <= ?
      AND sc.kind = 'work'
  `).all(userId, period.period_start, period.period_end) as Array<{
    assignment_date: string; start_time: string; end_time: string;
    break_start: string | null; break_end: string | null;
    code: string; shift_name: string | null; color: string | null;
  }>;
  const scheduledByDate = new Map<string, ScheduledShift[]>();
  const shiftByDate = new Map<string, ShiftTag>();
  for (const r of rosterRows) {
    if (!r.start_time || !r.end_time || r.start_time === r.end_time) continue;
    if (!shiftByDate.has(r.assignment_date)) {
      shiftByDate.set(r.assignment_date, { code: r.code, name: r.shift_name, color: r.color });
    }
    const startTs = new Date(`${r.assignment_date}T${r.start_time}:00+07:00`).toISOString();
    const endDate = r.end_time < r.start_time ? addDayYmd(r.assignment_date) : r.assignment_date;
    const endTs = new Date(`${endDate}T${r.end_time}:00+07:00`).toISOString();
    let breakStartTs: string | null = null;
    let breakEndTs: string | null = null;
    if (r.break_start && r.break_end && r.break_start !== r.break_end) {
      breakStartTs = new Date(`${r.assignment_date}T${r.break_start}:00+07:00`).toISOString();
      const bEndDate = r.break_end < r.break_start ? addDayYmd(r.assignment_date) : r.assignment_date;
      breakEndTs = new Date(`${bEndDate}T${r.break_end}:00+07:00`).toISOString();
    }
    const list = scheduledByDate.get(r.assignment_date) ?? [];
    list.push({ startTs, endTs, breakStartTs, breakEndTs });
    scheduledByDate.set(r.assignment_date, list);
  }
  overlaySwapShifts(db, userId, period.period_start, period.period_end, scheduledByDate);

  const overrideRows = db.prepare(`
    SELECT work_date, clock_in, clock_out,
           sched_in, sched_out, break_min, worked_min, ot_min, ot_pay, ot_until, unpaid_absence,
           walk_off, note
    FROM payroll_line_days WHERE period_id = ? AND user_id = ?
  `).all(periodId, userId) as Array<{ work_date: string } & FieldOv>;
  const overrideByDate = new Map<string, { clock_in: string | null; clock_out: string | null }>();
  const fieldOvByDate = new Map<string, FieldOv>();
  for (const r of overrideRows) {
    overrideByDate.set(r.work_date, { clock_in: r.clock_in, clock_out: r.clock_out });
    fieldOvByDate.set(r.work_date, r);
  }

  // Approved break-skips (owner 2026-09-13): the break is given back as worked time, and what lands above 8h pays as OT —
  // the same rule the pay run applies, so the daily table adds up to the saved ค่าล่วงเวลา (owner 2027-01-02).
  const breakSkipRows = approvedBreakSkipRows(db, period.period_start, period.period_end, userId);
  const breakSkipDates = new Set(breakSkipRows.map((r) => r.work_date));
  const breakSkipMinutes = new Map<string, number>();
  for (const r of breakSkipRows) { const m = breakSkipPartMinutes(r.from_time, r.until_time); if (m != null) breakSkipMinutes.set(r.work_date, m); }

  const otApprovedRows = db.prepare(`
    SELECT work_date, requested_until, requested_from, status, early_status
    FROM ot_requests
    WHERE user_id = ? AND (status = 'approved' OR early_status = 'approved')
      AND work_date >= ? AND work_date <= ?
  `).all(userId, period.period_start, period.period_end) as Array<{
    work_date: string; requested_until: string; requested_from: string | null;
    status: string; early_status: string | null;
  }>;
  const approvedOtByDate = new Map<string, string>();
  const approvedEarlyByDate = new Map<string, string>();
  for (const r of otApprovedRows) {
    if (r.status === "approved" && r.requested_until) approvedOtByDate.set(r.work_date, r.requested_until);
    if (r.early_status === "approved" && r.requested_from) approvedEarlyByDate.set(r.work_date, r.requested_from);
  }

  const floorMin = (ts: string) => Math.floor(new Date(ts).getTime() / 60000);

  function buildPair(inTs: string, outTs: string | null, edited = false, branchId: number | null = null): DayPair {
    const date = bkkDate(inTs);
    const ov = fieldOvByDate.get(date);
    const rawMin = outTs ? Math.max(0, floorMin(outTs) - floorMin(inTs)) : 0;
    const holiday = isPt && holidaySet.has(date);
    const isDoubleDay = doubleSet.has(date);

    const restDay = isRestDayWork({
      date, eligible: restEligible, restDates: restWorkDates, holiday: holidaySet.has(date), double: isDoubleDay
    });

    let sched = pickScheduled(scheduledByDate.get(date) ?? [], { startTs: inTs });
    if (ov?.sched_in && ov?.sched_out) {
      const sStart = new Date(`${date}T${ov.sched_in}:00+07:00`).toISOString();
      const sEndDate = ov.sched_out < ov.sched_in ? addDayYmd(date) : date;
      const sEnd = new Date(`${sEndDate}T${ov.sched_out}:00+07:00`).toISOString();
      sched = { startTs: sStart, endTs: sEnd, breakStartTs: sched?.breakStartTs ?? null, breakEndTs: sched?.breakEndTs ?? null };
    }

    const reqUntil = isExec ? null : (ov?.ot_until ?? approvedOtByDate.get(date) ?? null);
    const reqFrom = isExec ? null : (approvedEarlyByDate.get(date) ?? null);
    const lateApproved = !!(reqUntil && /^\d{2}:\d{2}$/.test(reqUntil));
    const earlyApproved = !!(reqFrom && /^\d{2}:\d{2}$/.test(reqFrom));
    const otApproved = lateApproved || earlyApproved;
    let otUntilTs: string | null = null;
    let otFromTs: string | null = null;
    if (sched && outTs && lateApproved) {
      otUntilTs = new Date(`${date}T${reqUntil}:00+07:00`).toISOString();   // paid only up to the time ordered (owner 2026-12-14)
    }
    if (sched && outTs && earlyApproved) {
      otFromTs = new Date(`${date}T${reqFrom}:00+07:00`).toISOString();
    }

    let breakMinutes = 0;
    let workedMin = rawMin;
    let lateMin = 0;
    let earlyMin = 0;
    if (outTs) {
      if (sched) {
        const g = applyPtGrace({ startTs: inTs, endTs: outTs }, sched, otUntilTs, otFromTs);
        breakMinutes = Math.round(g.breakMinutes);
        workedMin = Math.round(g.workedMinutes);
        lateMin = Math.round(g.lateMinutes);
        earlyMin = Math.round(g.earlyMinutes);
      } else {
        const db2 = deductBreak(rawMin, settings);
        breakMinutes = Math.round(db2.deducted);
        workedMin = Math.round(db2.workedMinutes);
      }
    }
    const grossForBreak = outTs && sched ? workedMin + breakMinutes : rawMin;
    if (ov?.break_min != null) {
      breakMinutes = ov.break_min;
      workedMin = Math.max(0, grossForBreak - ov.break_min);
    }

    let breakSkipReturned = 0;
    if (!isExec && breakSkipDates.has(date) && ov?.break_min == null && breakMinutes > 0) {
      const part = breakSkipMinutes.get(date);
      breakSkipReturned = part != null ? Math.min(breakMinutes, Math.max(0, part)) : breakMinutes;
      workedMin += breakSkipReturned;
      breakMinutes -= breakSkipReturned;
    }
    const split = splitRegularOt(workedMin);
    let autoOt = otApproved ? split.ot : 0;
    if (!otApproved && breakSkipReturned > 0) {
      autoOt = Math.max(0, split.ot - Math.max(0, (workedMin - breakSkipReturned) - 480));
    }
    const regMin = ov?.worked_min != null ? ov.worked_min : split.regular + (split.ot - autoOt);
    const otMin = ov?.ot_min != null ? ov.ot_min : autoOt;

    // Approved rest day (FT only): the salary already covers the day, so only an extra 1×
    // is added (applied in the FT delta below).
    const mult = isDoubleDay ? 2 : holiday ? 1.5 : 1;
    const regularPay = (regMin / 60) * rateForPay * mult;
    // Premium = the portion above the normal 1× rate (the extra from ×2/×1.5, or the
    // rest-day extra 1×).
    const premiumPay = (regMin / 60) * rateForPay * (restDay ? 1 : mult - 1);
    const otPay = isExec ? 0
      : (ov?.ot_pay != null ? ov.ot_pay
        : restDay ? computeOtPay(otMin, rateForPay, settings, REST_DAY_OT_MULT)
        : computeOtPay(otMin, rateForPay, settings, mult));

    const hasFieldOv = !!ov && (
      ov.sched_in != null || ov.break_min != null || ov.worked_min != null ||
      ov.ot_min != null || ov.ot_pay != null
    );

    return {
      date,
      workIn: bkkHHMM(inTs),
      workOut: outTs ? bkkHHMM(outTs) : null,
      durationMinutes: rawMin,
      schedIn: sched ? bkkHHMM(sched.startTs) : null,
      schedOut: sched ? bkkHHMM(sched.endTs) : null,
      breakMinutes,
      effectiveMinutes: regMin,
      otMinutes: otMin,
      otPay: Math.round(otPay * 100) / 100,
      premiumPay: Math.round(premiumPay * 100) / 100,
      pay: Math.round((regularPay + otPay) * 100) / 100,
      edited: edited || hasFieldOv,
      lateMin,
      earlyMin,
      breakSkipMin: breakSkipReturned > 0 ? Math.round(breakSkipReturned) : 0,
      // Show the early-start marker only when it actually took effect (otFromTs
      // set ⇒ approved + scheduled + clocked out; null for execs / no-punch).
      otFrom: otFromTs ? reqFrom : null,
      walkOff: ov?.walk_off === 1,
      note: ov?.note || null,   // "" is the cleared sentinel → treat as no note
      holiday,
      double: isDoubleDay,
      restDay,
      publicHoliday: publicHolidaySet.has(date),
      holidayChoice: holidayChoiceByDate.get(date) ?? null,
      branch: effBranchId(date, branchId) != null ? (branchNameById.get(effBranchId(date, branchId)!) ?? null) : null,
      branch_id: effBranchId(date, branchId),
      statusLabel: null
    };
  }

  /** A no-clock employee's rostered shift as a day row: scheduled window, scheduled
   *  break deducted, hours × rate (PT) — same grace/break maths the pay engine runs
   *  on rosterShifts. Never OT (no punches to extend a window). */
  function buildRosterPair(date: string, sc: ScheduledShift): DayPair {
    const g = applyPtGrace({ startTs: sc.startTs, endTs: sc.endTs }, sc, null, null);
    const breakMinutes = Math.round(g.breakMinutes);
    const workedMin = Math.round(g.workedMinutes);
    const holiday = isPt && holidaySet.has(date);
    const isDoubleDay = doubleSet.has(date);
    const mult = isDoubleDay ? 2 : holiday ? 1.5 : 1;
    const bId = effBranchId(date, null);
    return {
      date, workIn: null, workOut: null,
      durationMinutes: Math.max(0, floorMin(sc.endTs) - floorMin(sc.startTs)),
      schedIn: bkkHHMM(sc.startTs), schedOut: bkkHHMM(sc.endTs),
      breakMinutes, effectiveMinutes: workedMin, otMinutes: 0, otPay: 0,
      premiumPay: round2((workedMin / 60) * rateForPay * (mult - 1)),
      pay: round2((workedMin / 60) * rateForPay * mult),
      edited: false, lateMin: 0, earlyMin: 0,
      otFrom: null, walkOff: false, note: null,
      holiday, double: isDoubleDay, restDay: false,
      publicHoliday: publicHolidaySet.has(date), holidayChoice: holidayChoiceByDate.get(date) ?? null,
      branch: bId != null ? (branchNameById.get(bId) ?? null) : null, branch_id: bId,
      statusLabel: ROSTER_LABEL
    };
  }

  function buildOverridePair(date: string, clockIn: string, clockOut: string): DayPair {
    const inTs = new Date(`${date}T${clockIn}:00+07:00`).toISOString();
    const endDate = clockOut < clockIn ? addDayYmd(date) : date;
    const outTs = new Date(`${endDate}T${clockOut}:00+07:00`).toISOString();
    return buildPair(inTs, outTs, true);
  }

  const dayOffRows = db.prepare(`
    SELECT ra.assignment_date AS d
    FROM roster_assignments ra
    JOIN shift_codes sc ON sc.id = ra.shift_code_id
    WHERE ra.user_id = ? AND ra.assignment_date >= ? AND ra.assignment_date <= ?
      AND sc.kind = 'day_off'
  `).all(userId, period.period_start, period.period_end) as Array<{ d: string }>;
  const dayOffSet = new Set(dayOffRows.map((r) => r.d));

  const leaveLabelTh = (type: string): string => ({
    sick: "ลาป่วย", personal: "ลากิจ", annual: "ลาพักร้อน",
    pt_emergency: "ลาฉุกเฉิน", maternity: "ลาคลอด", ordination: "ลาอุปสมบท",
    sterilization: "ลาทำหมัน", military: "ลาเกณฑ์ทหาร", business: "ลาประชุมงาน",
    holiday: "ลาวันหยุดประเพณี", unpaid: "ลาไม่รับค่าจ้าง"
  } as Record<string, string>)[type] ?? "ลา";
  const leaveRows = db.prepare(`
    SELECT id, type, date_from, date_to, days, hours, decision_note FROM leave_requests
    WHERE user_id = ? AND status = 'approved'
      AND NOT (date_to < ? OR date_from > ?)
  `).all(userId, period.period_start, period.period_end) as Array<{
    id: number; type: string; date_from: string; date_to: string; days: number; hours: number | null; decision_note: string | null;
  }>;
  const leaveByDate = new Map<string, string>();
  const leaveNoteByDate = new Map<string, string>();
  const leaveChangeByDate = new Map<string, string>();
  const leaveRevertByDate = new Map<string, number>();
  const leaveHoursByDate = new Map<string, number>();
  const leaveReallocByDate = new Map<string, { id: number; options: Array<{ code: string; label: string; remaining: number }> }>();
  // "1 วัน (คงเหลือ 2 วัน)" — the leave taken that day and what is left of the type for the year (owner 2027-01-02).
  const fmt = (n: number) => String(Math.round(n * 100) / 100);
  // `daysAfter` = days of the SAME request that come after this day: the balance is as of the end of the request, so they are added back
  // (a 2-day request must read 3 left, then 2 left — not 2 on both days).
  const balanceNote = (type: string, year: string, dayCount: number, asOf: string, daysAfter: number): string | null => {
    const b = leaveBalanceForYear(userId, type, year, asOf);
    if (!b) return null;
    return b.quota == null ? `${fmt(dayCount)} วัน (ไม่จำกัดสิทธิ์)` : `${fmt(dayCount)} วัน (คงเหลือ ${fmt(Math.min(b.quota, (b.remaining ?? 0) + daysAfter))} วัน)`;
  };
  for (const lv of leaveRows) {
    const realloc = lv.type === "unpaid" && lv.date_from.slice(0, 4) === lv.date_to.slice(0, 4) ? { id: lv.id, options: reallocOptions(userId, requestDays(lv), lv.date_from.slice(0, 4)) } : null;
    let cur = lv.date_from < period.period_start ? period.period_start : lv.date_from;
    const end = lv.date_to > period.period_end ? period.period_end : lv.date_to;
    let dayNo = 0;
    for (let d = lv.date_from; d < cur; d = addDayYmd(d)) dayNo++;   // days of this request before the period's first day
    while (cur <= end) {
      const dayCount = lv.hours != null && lv.date_from === lv.date_to ? lv.hours / 8 : 1;
      dayNo++;
      const daysAfter = lv.hours != null && lv.date_from === lv.date_to ? 0 : Math.max(0, (lv.days ?? 0) - dayNo);
      const note = balanceNote(lv.type, cur.slice(0, 4), dayCount, lv.date_to, daysAfter);
      if (note) leaveNoteByDate.set(cur, note);
      leaveByDate.set(cur, leaveLabelTh(lv.type));
      if (lv.type !== "unpaid" && (lv.decision_note ?? "").includes("จัดสรรจากลาไม่รับค่าจ้างเป็น")) leaveChangeByDate.set(cur, `เปลี่ยนจากลาไม่รับค่าจ้างเป็น${leaveLabelTh(lv.type)}`);
      if (realloc) leaveReallocByDate.set(cur, realloc);
      if (lv.type !== "unpaid" && (lv.decision_note ?? "").includes("จัดสรรจากลาไม่รับค่าจ้างเป็น")) leaveRevertByDate.set(cur, lv.id);
      if (lv.date_from === lv.date_to && (lv.type === "unpaid" || (lv.decision_note ?? "").includes("จัดสรรจากลาไม่รับค่าจ้างเป็น"))) leaveHoursByDate.set(cur, lv.id);
      cur = addDayYmd(cur);
    }
  }

  const fromIso = `${period.period_start}T00:00:00`;
  const toIso = `${period.period_end}T23:59:59`;
  const rawEntries = db.prepare(`
    SELECT id, ts, type, selfie_path, branch_id FROM time_entries
    WHERE user_id = ? AND ts >= ? AND ts <= ?
    ORDER BY ts ASC
  `).all(userId, fromIso, toIso) as EntryRow[];
  const dayBranch = period.branch_id != null
    ? loadDayBranchMap(db, period.period_start, period.period_end)
    : new Map<string, number>();
  const certIds = period.branch_id != null
    ? new Set((db.prepare(
        "SELECT entry_id FROM time_certifications WHERE status = 'approved' AND entry_id IS NOT NULL"
      ).all() as Array<{ entry_id: number }>).map((r) => r.entry_id))
    : new Set<number>();
  const entries = rawEntries.filter((e) =>
    keepEntryForBranch({ id: e.id, user_id: userId, ts: e.ts, type: e.type, branch_id: e.branch_id },
      period.branch_id, dayBranch, certIds));
  const keptIds = new Set(entries.map((e) => e.id));
  const workedElsewhereDates = new Set(
    rawEntries.filter((e) => e.type === "in" && !keptIds.has(e.id)).map((e) => bkkDate(e.ts))
  );

  const days = new Map<string, BreakdownDay>();
  function ensureDay(date: string): BreakdownDay {
    let d = days.get(date);
    if (!d) {
      const approved = approvedOtByDate.get(date) ?? null;
      d = { date, pairs: [], totalMinutes: 0, effectiveMinutes: 0,
            breakMinutes: 0, otMinutes: 0, otPay: 0, premiumPay: 0, double: false, holiday: false,
            absenceDeduction: 0, pay: 0, edited: false,
            override: fieldOvByDate.get(date) ?? null,
            otUntil: (fieldOvByDate.get(date)?.ot_until ?? approved) || null,
            otApprovedUntil: approved,
            shift: shiftByDate.get(date) ?? null };
      days.set(date, d);
    }
    return d;
  }
  function pushPair(p: DayPair): void {
    const day = ensureDay(p.date);
    day.pairs.push(p);
    day.totalMinutes += p.durationMinutes;
    day.effectiveMinutes += p.effectiveMinutes;
    day.breakMinutes += p.breakMinutes;
    day.otMinutes += p.otMinutes;
    day.otPay += p.otPay;
    if (p.breakSkipMin) day.breakSkipMin = (day.breakSkipMin ?? 0) + p.breakSkipMin;
    day.premiumPay += p.premiumPay;
    day.pay += p.pay;
    if (p.edited) day.edited = true;
    if (p.double) day.double = true;
    if (p.holiday) day.holiday = true;
  }

  let openIn: EntryRow | null = null;
  for (const e of entries) {
    if (e.type === "in") {
      if (openIn && !overrideByDate.has(bkkDate(openIn.ts))) pushPair(buildPair(openIn.ts, null, false, openIn.branch_id));
      openIn = e;
    } else {
      if (openIn) {
        if (!overrideByDate.has(bkkDate(openIn.ts))) pushPair(buildPair(openIn.ts, e.ts, false, openIn.branch_id));
        openIn = null;
      } else if (!overrideByDate.has(bkkDate(e.ts))) {
        const day = ensureDay(bkkDate(e.ts));
        day.pairs.push({
          date: bkkDate(e.ts), workIn: null, workOut: bkkHHMM(e.ts), durationMinutes: 0,
          schedIn: null, schedOut: null, breakMinutes: 0, effectiveMinutes: 0,
          otMinutes: 0, otPay: 0, premiumPay: 0, pay: 0, edited: false, lateMin: 0, earlyMin: 0,
          holiday: false, double: false, restDay: false, publicHoliday: publicHolidaySet.has(bkkDate(e.ts)),
          holidayChoice: holidayChoiceByDate.get(bkkDate(e.ts)) ?? null,
          branch: effBranchId(bkkDate(e.ts), e.branch_id) != null ? (branchNameById.get(effBranchId(bkkDate(e.ts), e.branch_id)!) ?? null) : null,
          branch_id: effBranchId(bkkDate(e.ts), e.branch_id), statusLabel: null, otFrom: null, walkOff: false, note: null
        });
      }
    }
  }
  if (openIn && !overrideByDate.has(bkkDate(openIn.ts))) pushPair(buildPair(openIn.ts, null, false, openIn.branch_id));

  for (const [date, o] of overrideByDate) {
    const day = ensureDay(date);
    day.edited = true;
    if (o.clock_in && o.clock_out) {
      pushPair(buildOverridePair(date, o.clock_in, o.clock_out));
    } else {
      // Clock-less override (e.g. a walk-off/note saved on a no-punch day) — still
      // surface its walk-off flag + evidence note so the record is visible.
      const ov = fieldOvByDate.get(date);
      // A no-clock employee's rostered day stays a worked day unless the admin
      // confirmed it as an unpaid absence.
      const rostered = noClock && !ov?.unpaid_absence && !leaveByDate.has(date) && !dayOffSet.has(date)
        ? scheduledByDate.get(date) : undefined;
      if (rostered?.length) {
        for (const sc of rostered) {
          pushPair({ ...buildRosterPair(date, sc), edited: true, walkOff: ov?.walk_off === 1, note: ov?.note || null });
        }
        continue;
      }
      day.pairs.push({
        date, workIn: null, workOut: null, durationMinutes: 0,
        schedIn: null, schedOut: null, breakMinutes: 0,
        effectiveMinutes: 0, otMinutes: 0, otPay: 0, premiumPay: 0, pay: 0, edited: true,
        lateMin: 0, earlyMin: 0, holiday: false, double: false, restDay: false,
        publicHoliday: publicHolidaySet.has(date), holidayChoice: holidayChoiceByDate.get(date) ?? null,
        branch: null, branch_id: null, statusLabel: "ขาดงาน", otFrom: null,
        walkOff: ov?.walk_off === 1, note: ov?.note || null
      });
    }
  }

  for (let d = period.period_start; d <= period.period_end; d = addDayYmd(d)) {
    if (days.has(d)) continue;
    if (workedElsewhereDates.has(d)) continue;
    // No-clock employee with a rostered work shift (and not on approved leave / a
    // day off): the shift IS the day worked.
    const rostered = noClock && !leaveByDate.has(d) && !dayOffSet.has(d) ? scheduledByDate.get(d) : undefined;
    if (rostered?.length) {
      for (const sc of rostered) pushPair(buildRosterPair(d, sc));
      continue;
    }
    const label = leaveByDate.get(d)
      ?? ((dayOffSet.has(d) || publicHolidaySet.has(d) || !shiftByDate.has(d)) ? "วันหยุด" : "ขาดงาน");
    const day = ensureDay(d);
    day.pairs.push({
      date: d, workIn: null, workOut: null, durationMinutes: 0,
      schedIn: null, schedOut: null, breakMinutes: 0,
      effectiveMinutes: 0, otMinutes: 0, otPay: 0, premiumPay: 0, pay: 0, edited: false,
      lateMin: 0, earlyMin: 0, holiday: holidaySet.has(d), double: false, restDay: false,
      publicHoliday: publicHolidaySet.has(d), holidayChoice: holidayChoiceByDate.get(d) ?? null,
      branch: null, branch_id: null, statusLabel: label, leaveNote: leaveByDate.has(d) ? (leaveNoteByDate.get(d) ?? null) : null, leaveId: leaveReallocByDate.get(d)?.id ?? null, leaveRevertId: leaveRevertByDate.get(d) ?? null, leaveHoursId: leaveHoursByDate.get(d) ?? null, leaveChange: leaveChangeByDate.get(d) ?? null, reallocOptions: leaveReallocByDate.get(d)?.options ?? [], otFrom: null, walkOff: false, note: null
    });
  }

  const sortedDays = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));

  // Total double-pay premium (booked as ค่าล่วงเวลา; owner 2026-09-05) — summed
  // for PT and FT alike so the payslip can note how much of OT is the premium.
  let doublePremiumTotal = 0;
  for (const day of sortedDays) {
    for (const p of day.pairs) if (p.double) doublePremiumTotal += p.premiumPay;
  }
  doublePremiumTotal = round2(doublePremiumTotal);
  let restDayPremiumTotal = 0;
  for (const day of sortedDays) {
    for (const p of day.pairs) if (p.restDay) restDayPremiumTotal += p.premiumPay;
  }
  // FT ประจำ: per-day cash beyond the monthly salary = double premium + OT.
  if (ftMonthly) {
    for (const day of sortedDays) {
      let dayPay = 0;
      for (const p of day.pairs) {
        const regularDelta = (p.double || p.restDay) ? round2((p.effectiveMinutes / 60) * ftHourlyEquiv) : 0;
        p.pay = round2(regularDelta + p.otPay);
        dayPay += p.pay;
      }
      day.pay = round2(dayPay);
    }
  }

  // Per-day unpaid-absence deduction (owner 2026-09-05): a salaried FT loses
  // salary/30 for each day the admin CONFIRMED as ขาดงานไม่ลา (payroll_line_days
  // .unpaid_absence). Mirrors the engine's confirmedAbsence deduction. PT has no
  // deduction — an absent PT day is simply unpaid (0), so this stays 0.
  if (ftMonthly && emp?.monthly_salary) {
    // Hire / resignation months run the engine's own partial-month rule instead.
    const hl = db.prepare(`SELECT hire_date,
      (SELECT MIN(d) FROM (
        SELECT MAX(proposed_last_day) AS d FROM resignation_requests WHERE user_id = users.id AND status = 'approved'
        UNION ALL SELECT MAX(effective_date) FROM termination_records WHERE user_id = users.id AND status IN ('scheduled','executed')
      ) WHERE d IS NOT NULL) AS last_day FROM users WHERE id = ?`).get(userId) as { hire_date: string | null; last_day: string | null } | undefined;
    const ftPartial = isFtPartialMonth(hl?.hire_date ?? null, hl?.last_day ?? null, period.period_start, period.period_end);
    const perDay = round2(emp.monthly_salary / 30);
    for (const day of sortedDays) {
      const flag = fieldOvByDate.get(day.date)?.unpaid_absence;
      if (flag) { day.absenceDeduction = perDay; continue; }
      // Auto rule (owner 2026-12-04): a rostered, unclocked, no-leave day ("ขาดงาน")
      // is deducted unless the admin waived it (flag = 0). Mirrors the engine.
      if (flag !== 0 && emp.track_attendance !== 0 && !ftPartial
          && day.pairs.length > 0 && day.pairs.every((p) => p.statusLabel === "ขาดงาน")) {
        day.absenceDeduction = perDay;
      }
    }
  }

  const selfies = entries
    .filter((e) => e.selfie_path)
    .map((e) => ({ entryId: e.id, date: bkkDate(e.ts), time: bkkHHMM(e.ts), type: e.type }));

  return {
    is_pt: isPt,
    period_start: period.period_start,
    period_end: period.period_end,
    period_branch_id: period.branch_id,
    branch_options: branchOptions,
    ftMonthly,
    // The double-pay premium is booked as ค่าล่วงเวลา now (owner 2026-09-05), so
    // base_pay is the salary alone — salaryBase = actualBase (no subtraction).
    salaryBase: actualBase,
    doublePremium: round2(doublePremiumTotal),
    restDayPremium: round2(restDayPremiumTotal),
    actualBase,
    actualOt,
    actualTotal: round2(actualBase + actualOt),
    unpaidDeduction: {
      days: round2(lineRow?.unpaid_leave_days ?? 0), amount: round2(lineRow?.unpaid_leave_deduction ?? 0),
      requests: (db.prepare("SELECT id, date_from, date_to, CASE WHEN hours IS NOT NULL AND date_from = date_to THEN hours / 8.0 ELSE days END AS d, status FROM leave_requests WHERE user_id = ? AND type = 'unpaid' AND status IN ('approved','pending') AND NOT (date_to < ? OR date_from > ?) ORDER BY date_from").all(userId, period.period_start, period.period_end) as Array<{ id: number; date_from: string; date_to: string; d: number; status: string }>).map((r) => ({ id: r.id, from: r.date_from, to: r.date_to, days: round2(r.d), status: r.status }))
    },
    otGap: round2(actualOt - (sortedDays.reduce((t, d) => t + d.otPay, 0) + doublePremiumTotal + restDayPremiumTotal)),
    otOverrides: overrideRows.filter((r) => r.ot_min != null || r.ot_pay != null).map((r) => ({ date: r.work_date, otMin: r.ot_min, otPay: r.ot_pay })),
    days: sortedDays,
    selfies
  };
}
