// Service Charge (SVC) — daily collection + monthly distribution.
//
// Business rules per the owner's 2026-05-13 spec:
//   1. Pool source: admin / closing-shift staff logs the daily POS
//      SVC amount via daily_service_charge (one row per branch per
//      day). Audit columns capture entered_by + updated_by.
//   2. Distribution: split 5 ways — 3 parts to staff (60%), 2 parts
//      to the company (40%). The 60% pool is then divided
//      PROPORTIONALLY among staff who worked that day, weighted by
//      paired (in→out) shift minutes that day.
//   3. Forfeiture (monthly): if a staff's monthly late minutes
//      exceed SC_INELIGIBILITY_THRESHOLD (20%, from late-detection)
//      OR their resignation_request for the period was approved
//      with forfeit_svc=1, their entire month's SVC accrual flips
//      to the company pool.
//   4. Payout date: 20th of the following month (UI-only — the
//      number is computed for display; payout itself is up to the
//      payroll workflow / bank CSV).
//
// All amounts are THB, kept as floats — the daily inputs come from
// POS reports that already include satang in the totals, and the
// pool can be a non-round number after the 60/40 split. The UI
// presents whole baht via toFixed(2) so users see "240.00 / 480.00"
// not "240/480".

import { getDb } from "./db";
import { pairShifts, applyPtGrace, pickScheduled, deductBreak, MEETING_FEE_SVC_START_MONTH, type ScheduledShift, type PayrollSettings } from "./payroll-compute";
import { nameWithPrefix } from "./name";
import { MEETING_FEE_PER_15MIN } from "./exec-meetings";
import { approvedEarlyLeaveKeys } from "./early-leave";
import { LATE_GRACE_MINUTES, SC_INELIGIBILITY_THRESHOLD } from "./late-detection";
import { approvedExcusedDatesForMonth } from "./late-excusals";
import { computeSvcAttendance, svcAttendanceApplies, type SvcAttendance } from "./svc-attendance";
import { linkSpansIntoBranch, linkSpansOutOfBranch, dateInSpan, type LinkSpan } from "./svc-links";
import { dutyFeeGrossByBranchUser } from "./special-duty-payout";
import {
  shiftStartByDateForUserMonth,
  scheduledMinutesByUserForMonth
} from "./roster";

export const SVC_STAFF_SHARE_RATIO = 0.6;  // 3 of 5 parts
export const SVC_COMPANY_SHARE_RATIO = 0.4; // 2 of 5 parts

// Maximum worked minutes a normal day can contribute to the SVC share
// (owner 2026-07-21): 8 hours = 480 min. A day can only exceed this with an
// approved OT record (ot_requests) — otherwise the day is capped at 480 even if
// the clocked/rostered window was longer. Effective July 2026 onward.
export const SVC_MAX_NORMAL_MINUTES = 8 * 60;

// Food-credit clawback threshold (owner 2026-07-30): a staffer who redeemed the
// free lunch but whose actual clamped worked minutes fall below 480 − a 30-min
// grace (= 450) is treated as having left the ≥8h shift early. Without an
// approved early-leave for that day, the day's food credit is clawed back from
// their SVC share. The grace absorbs a slightly-short punch on a full shift.
export const FOOD_CLAWBACK_GRACE_MINUTES = 30;
export const FOOD_CLAWBACK_MIN_MINUTES = SVC_MAX_NORMAL_MINUTES - FOOD_CLAWBACK_GRACE_MINUTES;

/** Pure clawback decision (owner 2026-07-30) — extracted for testability. Given
 *  the month's redeemed food coupons (user, date, credit), the per-day clamped
 *  worked minutes, the set of "userId:date" approved early-leaves, and a roster
 *  predicate, returns the clawback days per user. A day is clawed back only when
 *  it is on this branch's SVC roster, HAS a measurable minutes figure below the
 *  threshold, and is NOT covered by an approved early-leave. Days with no
 *  measurable minutes (abnormal/uncertified → already SVC-excluded) are skipped
 *  so we never double-penalise or penalise missing data. */
export function computeFoodClawbacks(
  redeemedFood: Array<{ uid: number; d: string; credit: number }>,
  workedByDay: Map<string, Map<number, number>>,
  approvedEarlyLeave: Set<string>,
  isRosterMember: (uid: number) => boolean,
  minMinutes: number = FOOD_CLAWBACK_MIN_MINUTES
): Map<number, Array<{ date: string; credit: number }>> {
  const out = new Map<number, Array<{ date: string; credit: number }>>();
  for (const c of redeemedFood) {
    if (!isRosterMember(c.uid)) continue;
    const worked = workedByDay.get(c.d)?.get(c.uid);
    if (worked == null) continue;
    if (worked >= minMinutes) continue;
    if (approvedEarlyLeave.has(`${c.uid}:${c.d}`)) continue;
    let arr = out.get(c.uid);
    if (!arr) { arr = []; out.set(c.uid, arr); }
    arr.push({ date: c.d, credit: c.credit });
  }
  return out;
}

// ── Group insurance (ประกันกลุ่ม) — owner 2026-08-02 ────────────────
// The group-insurance premium of ฿350/month is withheld from an employee's
// SERVICE CHARGE (not wages) for a fixed enrolment window:
//   • Full-time (ft): 3 calendar months
//   • Part-time (pt): 12 calendar months
// The window counts from a MANUALLY CHOSEN start month (group_insurance_start_
// month, YYYY-MM) — NOT the hire date — because the owner doesn't always enrol a
// new hire on day one; they wait for a cycle (owner 2026-08-02: "ให้เลือกเองว่า
// เริ่มจ่ายเดือนไหน หลังจากนั้นออโต้"). The start month = month 0. NULL start month
// means not enrolled yet → nothing is withheld until the owner sets it. Withheld
// once per month — the SVC payout is itself monthly, so one deduction per person
// per month falls out naturally.
export const GROUP_INSURANCE_MONTHLY = 350;
export const GROUP_INSURANCE_MONTHS_FT = 3;
export const GROUP_INSURANCE_MONTHS_PT = 12;

/** Calendar months between two YYYY-MM strings (0 = same month, so the start
 *  month itself counts as month 0). Both are sliced to YYYY-MM so a full date
 *  works too. */
export function calendarMonthsBetween(fromMonth: string, toMonth: string): number {
  const [fy, fm] = fromMonth.slice(0, 7).split("-").map(Number);
  const [ty, tm] = toMonth.slice(0, 7).split("-").map(Number);
  return (ty * 12 + tm) - (fy * 12 + fm);
}

/** Pure group-insurance decision — the ฿ to withhold from ONE person's SVC for the
 *  payout round `yearMonth`. Returns 0 when not enrolled (no start month), employment
 *  type unknown, before the start month, or the window has passed. `availablePayout`
 *  is the SVC left BEFORE tax (after food + other deductions) — GI is taken before
 *  WHT (owner 2026-08-20) — and caps the premium so a payout never goes negative.
 *  Callers pass 0 (or skip) for a forfeited person and pass the PAYOUT month, not the
 *  accrual month. */
export function groupInsuranceDeduction(args: {
  employmentType: string | null;
  startMonth: string | null;   // YYYY-MM chosen by the owner; null = not enrolled → 0
  yearMonth: string;
  availablePayout: number;
}): number {
  const { employmentType, startMonth, yearMonth, availablePayout } = args;
  if (!startMonth || availablePayout <= 0) return 0;
  const window = employmentType === "pt" ? GROUP_INSURANCE_MONTHS_PT
    : employmentType === "ft" ? GROUP_INSURANCE_MONTHS_FT
    : 0;
  if (window === 0) return 0; // unknown employment type → don't guess
  const elapsed = calendarMonthsBetween(startMonth, yearMonth);
  if (elapsed < 0 || elapsed >= window) return 0; // before start / window passed
  return Math.min(GROUP_INSURANCE_MONTHLY, Math.round(availablePayout * 100) / 100);
}

// The month this system started recording SVC from live clock/roster data
// (owner 2026-07-21). Months BEFORE this are pre-system: no time entries to
// distribute a pool over, so the per-staff SVC is entered by hand
// (svc_manual_allocations) instead of computed. This month and later use the
// normal time-entry engine.
export const SVC_SYSTEM_START_MONTH = "2026-06";

/** A YYYY-MM month is "manual entry" (typed by hand) when it predates the
 *  system going live. String compare is safe on zero-padded YYYY-MM. */
export function isManualSvcMonth(yearMonth: string): boolean {
  return yearMonth < SVC_SYSTEM_START_MONTH;
}

// Shared SVC-roster eligibility, used by every roster query (branch members and
// cross-branch visitors, in both the per-branch and company compute paths) so
// they can never drift apart. Active staff/admin who receive SVC, PLUS a member
// who has RESIGNED but whose approved last working day falls in or after this
// month — they worked at least part of it, so they belong in the table (PAID for
// months fully worked; forfeited only in their final month when the resignation
// broke policy — owner 2026-09-20). Disabled/terminated stay excluded even if
// they also have a resignation on file. Binds two params IN THIS ORDER: the
// month's first day (YYYY-MM-01) for the resigned check, then the month end for
// the hire_date cutoff.
export const SVC_ELIGIBLE_WHERE = `u.role IN ('staff', 'admin')
      AND u.receives_service_charge = 1
      AND u.is_test_account = 0
      AND (
        u.status NOT IN ('disabled', 'resigned', 'terminated')
        OR (u.status = 'resigned' AND EXISTS (
          SELECT 1 FROM resignation_requests rr
          WHERE rr.user_id = u.id AND rr.status = 'approved'
            AND rr.proposed_last_day >= ?
        ))
      )
      AND (u.hire_date IS NULL OR u.hire_date <= ?)`;

/** Users whose approved, forfeit-flagged resignation lands its FINAL (incomplete)
 *  working month inside [start, end] — SVC is withheld for that last month only,
 *  keyed off the last working day, not the decision date (owner 2026-09-20). */
function resignationForfeitUserIds(db: ReturnType<typeof getDb>, start: string, end: string): Set<number> {
  const out = new Set<number>();
  for (const r of db.prepare(
    `SELECT user_id FROM resignation_requests
     WHERE status = 'approved' AND forfeit_svc = 1
       AND proposed_last_day >= ? AND proposed_last_day <= ?`
  ).all(start, end) as Array<{ user_id: number }>) out.add(r.user_id);
  return out;
}

/** The tax mode that applies to a person's SVC for a given ACCRUAL month (owner
 *  2026-09-03). Someone now on ประกันสังคม ('sso') but who entered it only from
 *  sso_start_month is still หัก ณ ที่จ่าย ('wht') for SVC earned in earlier months
 *  — the payout month can be later, but the accrual month decides. NULL start =
 *  the current mode applies to every month. */
export function svcEffectiveTaxMode(
  salaryTaxMode: string | null, ssoStartMonth: string | null, yearMonth: string
): "sso" | "wht" {
  const mode: "sso" | "wht" = salaryTaxMode === "wht" ? "wht" : "sso";
  if (mode === "sso" && ssoStartMonth && yearMonth < ssoStartMonth) return "wht";
  return mode;
}

/** Read the hand-entered GROSS SVC amount per user for a manual month.
 *  Keyed by user_id; absent users default to 0 at the call site. */
export function listManualAllocations(
  branchId: number,
  yearMonth: string
): Map<number, number> {
  const rows = getDb().prepare(
    "SELECT user_id, gross_amount FROM svc_manual_allocations WHERE branch_id = ? AND year_month = ?"
  ).all(branchId, yearMonth) as Array<{ user_id: number; gross_amount: number }>;
  const m = new Map<number, number>();
  for (const r of rows) m.set(r.user_id, r.gross_amount);
  return m;
}

/** Upsert the hand-entered GROSS SVC amounts for a manual month, one row per
 *  user (owner 2026-07-21). Audit columns capture the first entry vs edits.
 *  Runs in a single transaction so a bad row rolls the whole save back. */
export function saveManualAllocations(args: {
  branchId: number;
  yearMonth: string;
  allocations: Array<{ userId: number; gross: number }>;
  userId: number;
}): number {
  const db = getDb();
  const nowIso = new Date().toISOString();
  const up = db.prepare(`
    INSERT INTO svc_manual_allocations
      (branch_id, year_month, user_id, gross_amount, entered_by_user_id, entered_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(branch_id, year_month, user_id) DO UPDATE SET
      gross_amount = excluded.gross_amount,
      updated_by_user_id = ?,
      updated_at = ?
  `);
  const run = db.transaction(() => {
    let n = 0;
    for (const a of args.allocations) {
      up.run(args.branchId, args.yearMonth, a.userId, a.gross,
        args.userId, nowIso, args.userId, nowIso);
      n++;
    }
    return n;
  });
  return run();
}

export type DailySvcRow = {
  id: number;
  branch_id: number;
  date: string;             // YYYY-MM-DD
  amount_baht: number;
  entered_by_user_id: number;
  entered_at: string;       // ISO
  updated_by_user_id: number | null;
  updated_at: string | null;
  daily_report_id: number | null;
};

export type DailySvcRowWithUsers = DailySvcRow & {
  entered_by_name: string;
  updated_by_name: string | null;
};

/** Per-staff per-day allocation row before forfeiture is applied. */
export type DailyAllocation = {
  userId: number;
  displayName: string;
  date: string;             // YYYY-MM-DD
  minutesWorked: number;    // sum of paired-shift durations that day
  allocation: number;       // THB share of staff pool that day
};

/** Per-staff monthly roll-up — sums daily allocations + applies
 *  monthly forfeiture rules. */
/** Why a month's SVC is withheld: the old late-minutes rule (months before the
 *  attendance criteria), an unapproved-forfeit resignation, or the ขาด/ลา/สาย tiers. */
export type SvcPenaltyReason = "late_20pct" | "resignation" | "attendance";

/** The penalty decision every SVC roll-up shares (owner 2026-10-07). `attendance`
 *  non-null means the criteria apply to this month, so the old late-minutes rule is
 *  retired (callers pass lateForfeit=false). Tier none → forfeited, half → halved;
 *  a whole-month waiver (exempted) clears either. */
function decideSvcPenalty(i: {
  attendance: SvcAttendance | null; lateForfeit: boolean; resignForfeit: boolean; exempted: boolean;
}): { forfeited: boolean; halved: boolean; reason: SvcPenaltyReason | null; exempted: boolean; exemptReason: SvcPenaltyReason | null } {
  const tier = i.attendance?.tier ?? "full";
  const wouldForfeit = i.lateForfeit || i.resignForfeit || tier === "none";
  const wouldHalve = !wouldForfeit && tier === "half";
  const reason: SvcPenaltyReason | null = wouldForfeit
    ? (i.resignForfeit ? "resignation" : i.lateForfeit ? "late_20pct" : "attendance")
    : wouldHalve ? "attendance" : null;
  const exempted = (wouldForfeit || wouldHalve) && i.exempted;
  return {
    forfeited: wouldForfeit && !exempted,
    halved: wouldHalve && !exempted,
    reason, exempted, exemptReason: exempted ? reason : null
  };
}

export type MonthlySvcRow = {
  userId: number;
  displayName: string;
  /** Set when this person's hours at ANOTHER company's branch count in this pool (owner 2026-12-01) — shown as "ลงเวลาที่ <branch>". */
  linkedFrom?: { branchId: number; branchName: string } | null;
  employmentType: string | null;
  shiftStartTime: string | null;
  // Worked
  totalMinutesWorked: number;
  daysWorked: number;
  scheduledMinutes: number;  // for ratio denominator
  lateMinutes: number;
  lateRatio: number;
  // Money
  grossAllocation: number;   // pre-forfeit accrual from daily splits
  forfeited: boolean;
  forfeitReason: SvcPenaltyReason | null;
  // Executive override (owner 2026-08-20): when set, the automatic forfeiture was
  // WAIVED for this person this month — forfeited flips back to false and they are
  // paid. exemptReason records what was waived (for the "ยกเว้นให้ · เดิม: …" badge).
  exempted: boolean;
  exemptReason: SvcPenaltyReason | null;
  // Attendance criteria (owner 2026-10-07, from SVC_ATTENDANCE_START_MONTH): ขาด+ลา+สาย
  // ÷ scheduled days → full / half / none. `halved` = the 21–50% tier applies (the
  // payout is computed on half the accrual; the other half goes to the company pool).
  halved?: boolean;
  penaltyAmount?: number;
  attendance?: SvcAttendance | null;
  netAllocation: number;     // 0 if forfeited; else grossAllocation (pre-WHT)
  // Withholding tax on the SVC payout, mirroring payroll (owner 2026-07-21):
  // 'wht' staff have 3% withheld, 'sso' staff receive the full net.
  taxMode: "sso" | "wht";
  whtAmount: number;         // netAllocation × wht_rate when taxMode==='wht', else 0
  // Group-insurance premium withheld from this month's SVC (owner 2026-08-02).
  // 0 outside the new-hire window (FT 3mo / PT 12mo) or when hire_date unknown.
  groupInsurance: number;
  netPayout: number;         // netAllocation − whtAmount − groupInsurance (actually paid)
  // แจกแจงรายวันว่าส่วนแบ่งมาจากไหน (owner 2026-07-20 — ปุ่ม "วิธีคำนวณ").
  // share = dayAmount × 60% × (userMinutes ÷ totalMinutes). ผลรวม share = grossAllocation.
  dailyBreakdown: Array<{
    date: string; dayAmount: number; staffPool: number;
    userMinutes: number; totalMinutes: number; staffCount: number; share: number;
  }>;
  // วันที่ถูกตัดสิทธิ์เพราะเวลางานผิดปกติ/ไม่รับรองเวลา (owner 2026-07-21) —
  // แสดงในตารางวิธีคำนวณเพื่อความโปร่งใส. ว่างเสมอสำหรับเดือนก่อนกฎมีผล (มิ.ย.).
  excludedDays: Array<{ date: string; reason: string }>;
  // Food-credit clawback (owner 2026-07-30): ฿ recovered from this person's SVC
  // because they redeemed the free lunch but left the ≥8h shift early (worked <
  // 480−30min) without an approved early-leave. Reduces netAllocation; the
  // recovered amount goes to the company pool. Empty when the feature doesn't
  // apply (no redemption / stayed full / approved).
  foodClawback: number;
  foodClawbackDays: Array<{ date: string; credit: number }>;
  // Ad-hoc deductions taken from this person's SVC this month (owner 2026-08-20) —
  // e.g. ค่าเครื่องดื่มที่ไม่ใช่คูปอง. Applied after food clawback, before WHT.
  otherDeductions: number;
  otherDeductionItems: SvcDeductionItem[];
};

export type MonthlySvcSummary = {
  branchId: number;
  yearMonth: string;         // YYYY-MM
  totalCollected: number;    // sum of daily amount_baht
  staffPoolTotal: number;    // 60% of totalCollected
  companyPoolFromSplit: number; // 40% (always)
  companyPoolFromForfeit: number; // additional from forfeitures
  companyPoolFromClawback: number; // additional from food-credit clawbacks (owner 2026-07-30)
  companyPoolTotal: number;  // sum of the three above
  totalWht: number;          // sum of per-staff WHT withheld from SVC
  // Group-insurance premiums withheld from staff SVC this month (owner
  // 2026-08-02) — held as a payable to remit to the insurer, NOT company income.
  totalGroupInsurance: number;
  totalNetPayout: number;    // sum of per-staff netPayout (after forfeit + WHT + group insurance)
  rows: MonthlySvcRow[];
  daysWithEntries: number;   // for UX: how many days admin has filled
  daysInMonth: number;
  payoutDate: string;        // YYYY-MM-20 of the following month
  // Manual-entry month (owner 2026-07-21): months before the system went live
  // (< SVC_SYSTEM_START_MONTH) have no clock/roster data, so the per-staff gross
  // is TYPED by hand (svc_manual_allocations) instead of computed. When true the
  // page shows the editable entry table and hides the daily-ledger / hours cols.
  manualEntry: boolean;
};

// ── DB helpers ───────────────────────────────────────────────────

/** Upsert a daily SVC row. Returns the row id. If a row already
 *  exists for (branch_id, date) we UPDATE instead — admin can correct
 *  amounts after the fact, and updated_by/updated_at capture who. */
export function upsertDailyServiceCharge(args: {
  branchId: number;
  date: string;
  amountBaht: number;
  userId: number;
  dailyReportId?: number | null;
}): { id: number; created: boolean } {
  const db = getDb();
  const nowIso = new Date().toISOString();
  const existing = db.prepare(
    "SELECT id FROM daily_service_charge WHERE branch_id = ? AND date = ?"
  ).get(args.branchId, args.date) as { id: number } | undefined;
  if (existing) {
    db.prepare(`
      UPDATE daily_service_charge
      SET amount_baht = ?, updated_by_user_id = ?, updated_at = ?,
          daily_report_id = COALESCE(?, daily_report_id)
      WHERE id = ?
    `).run(
      args.amountBaht, args.userId, nowIso,
      args.dailyReportId ?? null, existing.id
    );
    return { id: existing.id, created: false };
  }
  const info = db.prepare(`
    INSERT INTO daily_service_charge
      (branch_id, date, amount_baht, entered_by_user_id, entered_at, daily_report_id)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    args.branchId, args.date, args.amountBaht,
    args.userId, nowIso, args.dailyReportId ?? null
  );
  return { id: Number(info.lastInsertRowid), created: true };
}

/** Fetch all daily SVC rows for a branch within a YYYY-MM-prefixed
 *  date range. Returned ordered by date ASC so callers can iterate
 *  in calendar order without re-sorting. */
export function listDailyForMonth(
  branchId: number,
  yearMonth: string
): DailySvcRowWithUsers[] {
  const start = `${yearMonth}-01`;
  const end = `${yearMonth}-31`; // SQLite text compare is fine on YYYY-MM-DD
  return getDb().prepare(`
    SELECT dsc.*,
           u1.display_name AS entered_by_name,
           u2.display_name AS updated_by_name
    FROM daily_service_charge dsc
    JOIN users u1 ON u1.id = dsc.entered_by_user_id
    LEFT JOIN users u2 ON u2.id = dsc.updated_by_user_id
    WHERE dsc.branch_id = ? AND dsc.date >= ? AND dsc.date <= ?
    ORDER BY dsc.date ASC
  `).all(branchId, start, end) as DailySvcRowWithUsers[];
}

// ── Compute helpers ──────────────────────────────────────────────

/** Bucket a stream of time_entries by YYYY-MM-DD (Bangkok local) of
 *  the clock-in event. Out-only rows are dropped because we only
 *  attribute hours to the day the staff started; an "in" at 23:00
 *  paired with "out" at 02:00 still counts as the earlier day. */
function bucketEntriesByDay(
  entries: Array<{ user_id: number; ts: string; type: "in" | "out" }>
): Map<string, Array<{ user_id: number; ts: string; type: "in" | "out" }>> {
  const out = new Map<string, Array<typeof entries[number]>>();
  for (const e of entries) {
    const bkk = new Date(new Date(e.ts).getTime() + 7 * 60 * 60 * 1000);
    const date = bkk.toISOString().slice(0, 10);
    if (!out.has(date)) out.set(date, []);
    out.get(date)!.push(e);
  }
  return out;
}

/** Compute per-staff worked-minutes-per-day from raw time_entries.
 *  Pairs ins → outs per (user, day) via pairShifts(). When the same
 *  staff has unmatched ins (e.g. forgot to clock out), those minutes
 *  are dropped — same conservative rule the payroll engine already
 *  follows. */
export function computeWorkedMinutesByDay(
  entries: Array<{ user_id: number; ts: string; type: "in" | "out" }>
): Map<string, Map<number, number>> {
  const out = new Map<string, Map<number, number>>();
  const byDay = bucketEntriesByDay(entries);
  for (const [date, dayEntries] of byDay) {
    // Group by user, pair shifts, sum minutes
    const byUser = new Map<number, Array<typeof entries[number]>>();
    for (const e of dayEntries) {
      if (!byUser.has(e.user_id)) byUser.set(e.user_id, []);
      byUser.get(e.user_id)!.push(e);
    }
    const userMin = new Map<number, number>();
    for (const [userId, list] of byUser) {
      const { shifts } = pairShifts(list);
      const total = shifts.reduce((s, x) => s + x.durationMinutes, 0);
      if (total > 0) userMin.set(userId, total);
    }
    out.set(date, userMin);
  }
  return out;
}

// YYYY-MM-DD + 1 calendar day (UTC-safe). Local copy of the payroll helper
// so the scheduled-window anchoring below matches payroll exactly.
function addDayYmd(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Build the per-(user, date) scheduled shift windows for a branch/month from
 *  the roster, mirroring the payroll engine (payroll-compute.ts ~1047). SVC
 *  minutes are then clamped to these windows so they match paid minutes. */
function buildScheduledByUser(
  branchId: number, start: string, end: string, link?: { into: LinkSpan[]; out: LinkSpan[] }
): Map<number, Map<string, ScheduledShift[]>> {
  type RosterRow = {
    user_id: number; assignment_date: string;
    start_time: string; end_time: string;
    break_start: string | null; break_end: string | null;
  };
  const rows = getDb().prepare(`
    SELECT ra.user_id, ra.assignment_date,
           sc.start_time, sc.end_time, sc.break_start, sc.break_end
    FROM roster_assignments ra
    JOIN shift_codes sc ON sc.id = ra.shift_code_id
    WHERE ra.branch_id = ? AND ra.assignment_date >= ? AND ra.assignment_date <= ?
      AND sc.kind = 'work'
  `).all(branchId, start, end) as RosterRow[];
  // Cross-company link (owner 2026-12-01): a linked person's shifts come from the SOURCE branch's roster, only on the days of the link; the days a person
  // is linked AWAY from this branch are left out, so this branch's pool does not also count them.
  if (link) {
    for (const sp of link.into) {
      rows.push(...getDb().prepare(`
        SELECT ra.user_id, ra.assignment_date, sc.start_time, sc.end_time, sc.break_start, sc.break_end
        FROM roster_assignments ra JOIN shift_codes sc ON sc.id = ra.shift_code_id
        WHERE ra.branch_id = ? AND ra.user_id = ? AND ra.assignment_date >= ? AND ra.assignment_date <= ? AND sc.kind = 'work'
      `).all(sp.sourceBranchId, sp.userId, sp.from, sp.to) as RosterRow[]);
    }
  }
  const dropped = link ? rows.filter((r) => !link.out.some((sp) => sp.userId === r.user_id && dateInSpan(sp, r.assignment_date))) : rows;
  rows.length = 0; rows.push(...dropped);
  const byUser = new Map<number, Map<string, ScheduledShift[]>>();
  for (const r of rows) {
    if (!r.start_time || !r.end_time || r.start_time === r.end_time) continue;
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
    let byDate = byUser.get(r.user_id);
    if (!byDate) { byDate = new Map(); byUser.set(r.user_id, byDate); }
    const list = byDate.get(r.assignment_date) ?? [];
    list.push({ startTs, endTs, breakStartTs, breakEndTs });
    byDate.set(r.assignment_date, list);
  }
  return byUser;
}

/** Net working minutes of a single scheduled shift window (gross − break) —
 *  used to credit execs (track_attendance=0, no clock) their full rostered
 *  shift length, e.g. NPF (11:00–21:00 − 14:00–16:00 break) = 480 min = 8h. */
function netScheduledMinutes(w: ScheduledShift): number {
  const gross = (new Date(w.endTs).getTime() - new Date(w.startTs).getTime()) / 60000;
  let brk = 0;
  if (w.breakStartTs && w.breakEndTs) {
    brk = (new Date(w.breakEndTs).getTime() - new Date(w.breakStartTs).getTime()) / 60000;
  }
  return Math.max(0, gross - brk);
}

// ── cross-company links in the engine (owner 2026-12-01) ─────────────────────────────────────────────────────────
// Both engines (the per-branch one and the one behind the shared-pool company view) call these so a linked person is treated the same everywhere.
type TimeEntry = { user_id: number; ts: string; type: "in" | "out" };
const spanIso = (sp: { from: string; to: string }) => ({ a: new Date(`${sp.from}T00:00:00+07:00`).toISOString(), b: new Date(`${sp.to}T23:59:59.999+07:00`).toISOString() });
const bkkDateOf = (ts: string) => new Date(new Date(ts).getTime() + 7 * 3600_000).toISOString().slice(0, 10);

/** This branch's punches, plus the linked people's punches at their source branch (on the days of the link), minus the days of people linked away. */
function entriesWithLinks(entries: TimeEntry[], into: LinkSpan[], out: LinkSpan[]): TimeEntry[] {
  const kept = out.length === 0 ? entries.slice() : entries.filter((e) => !out.some((sp) => sp.userId === e.user_id && dateInSpan(sp, bkkDateOf(e.ts))));
  for (const sp of into) {
    const { a, b } = spanIso(sp);
    kept.push(...getDb().prepare("SELECT user_id, ts, type FROM time_entries WHERE branch_id = ? AND user_id = ? AND ts >= ? AND ts <= ?").all(sp.sourceBranchId, sp.userId, a, b) as TimeEntry[]);
  }
  return kept;
}

/** SVC-eligible metadata of the linked people (same filter as everyone else), so they join the staff list without being members of the branch. */
function linkedStaffMeta(into: LinkSpan[], start: string, end: string): StaffMeta[] {
  const ids = [...new Set(into.map((s) => s.userId))];
  if (ids.length === 0) return [];
  return getDb().prepare(`
    SELECT u.id AS userId, u.display_name AS displayName, u.employment_type AS employmentType, u.shift_start_time AS shiftStartTime, u.weekly_off_days AS weeklyOffDays,
           COALESCE(u.track_attendance, 1) AS trackAttendance, u.salary_tax_mode AS taxMode, u.sso_start_month AS ssoStartMonth, u.title_prefix AS titlePrefix,
           u.employee_code AS employeeCode, u.hire_date AS hireDate, u.group_insurance_start_month AS groupInsuranceStartMonth
      FROM users u WHERE u.id IN (${ids.map(() => "?").join(",")}) AND ${SVC_ELIGIBLE_WHERE}
  `).all(...ids, start, end) as StaffMeta[];
}

/** Attendance criteria (ขาด/ลา/สาย) of the linked people are judged on their OWN roster and punches at the source branch (owner 2026-12-01). */
function linkedAttendance(into: LinkSpan[], yearMonth: string): Map<number, SvcAttendance> {
  const out = new Map<number, SvcAttendance>();
  const bySource = new Map<number, number[]>();
  for (const s of into) { const l = bySource.get(s.sourceBranchId) ?? []; if (!l.includes(s.userId)) l.push(s.userId); bySource.set(s.sourceBranchId, l); }
  for (const [branchId, userIds] of bySource) for (const [uid, a] of computeSvcAttendance({ branchIds: [branchId], yearMonth, userIds })) out.set(uid, a);
  return out;
}

type BreakSettings = Pick<PayrollSettings,
  "break_threshold_minutes" | "break_deduction_minutes" | "long_shift_threshold_minutes" | "long_shift_break_minutes">;

/** SVC worked-minutes per (date, user), CLAMPED to the rostered shift like
 *  payroll (owner 2026-07-21: นับเฉพาะเวลาตามกะ — มาก่อนเวลาเริ่มนับที่เวลากะ,
 *  หักเบรก). Reuses applyPtGrace/pickScheduled so SVC time matches the paid time
 *  in ค่าตอบแทน.
 *
 *  Break handling (owner 2026-07-21): when the shift has a scheduled break
 *  window, applyPtGrace already deducts it. When it does NOT — an unrostered
 *  clock-in, or a shift_code with no break defined — apply the same
 *  threshold-based break as payroll's deductBreak, so a long shift never counts
 *  the break as worked (a staffer who clocks in at the break start no longer
 *  collects the whole break as share).
 *
 *  Approved OT (owner 2026-07-21): when a day has an approved ot_requests row,
 *  the worked window may extend past the scheduled end up to the approved
 *  "requested_until" time — those extra minutes count toward SVC too, mirroring
 *  payroll's applyPtGrace(shift, sched, otUntilTs). */
function computeSvcClampedMinutesByDay(
  entries: Array<{ user_id: number; ts: string; type: "in" | "out" }>,
  scheduledByUser: Map<number, Map<string, ScheduledShift[]>>,
  otByUser: Map<number, Map<string, string>>,
  brk: BreakSettings,
  // owner 2026-07-21: exclude whole days with an irregular / uncertified punch
  // (forgot to clock in or out → system can't compute). Only ON for the months
  // this rule takes effect (ก.ค. เป็นต้นไป). When ON, such a day is dropped from
  // SVC entirely and recorded in excludedByUser with a reason for the breakdown.
  excludeAbnormal: boolean,
  // owner 2026-07-21 (July+): a clock-in on a day the user has NO scheduled shift
  // (สลับกะกันเอง / ลงเวลาในวันที่ไม่มีกะ) is abnormal — the day earns no SVC.
  // Separate gate from excludeAbnormal because it starts a month later.
  excludeNoSchedule: boolean,
  // owner 2026-08-02 ("ย้ายสาขาระหว่างวัน"): a legit mid-day branch transfer lands
  // an in/out pair at a branch the staff isn't rostered at. That must NOT be
  // dropped by the no-schedule rule — but a genuinely unscheduled clock-in still
  // should. The discriminator: was the user rostered for a WORK shift SOMEWHERE
  // that day? If yes it's a transfer (count the minutes, clamped raw); if no
  // it's the abnormal case (excluded). Keys are `${userId}:${date}`.
  rosteredSomewhere: Set<string>,
  // owner 2026-08-03: full-time users whose late arrival must NOT dock SVC minutes.
  // Their late clock-in is credited from the scheduled start (มาสายไม่หัก SVC — เป็น
  // ประวัติ; the monthly >20% forfeiture rule below is untouched and still applies).
  ftUserIds: Set<number>,
  excludedByUser: Map<number, Array<{ date: string; reason: string }>>
): Map<string, Map<number, number>> {
  const out = new Map<string, Map<number, number>>();
  const byDay = bucketEntriesByDay(entries);
  for (const [date, dayEntries] of byDay) {
    const byUser = new Map<number, Array<typeof entries[number]>>();
    for (const e of dayEntries) {
      if (!byUser.has(e.user_id)) byUser.set(e.user_id, []);
      byUser.get(e.user_id)!.push(e);
    }
    const userMin = new Map<number, number>();
    for (const [userId, list] of byUser) {
      const { shifts, unpaired } = pairShifts(list);
      // Irregular punch: a clock-in with no matching clock-out (unpaired>0), or
      // clock activity that pairs into nothing (a lone clock-out). SVC forfeits
      // the whole day (owner 2026-07-21: ไม่รับรองเวลา = ไม่รักษาสิทธิ์). Payroll
      // still pays it — that path is salary/roster-based, not clock-proportional.
      if (excludeAbnormal && list.length > 0 && (unpaired > 0 || shifts.length === 0)) {
        let arr = excludedByUser.get(userId);
        if (!arr) { arr = []; excludedByUser.set(userId, arr); }
        arr.push({ date, reason: unpaired > 0 ? "ลืมลงเวลาออก — เวลาไม่ครบ" : "ลืมลงเวลาเข้า — เวลาไม่ครบ" });
        continue;
      }
      const candidates = scheduledByUser.get(userId)?.get(date) ?? [];
      // Clocked but not rostered at THIS branch that day. Abnormal (no SVC) —
      // UNLESS the user was rostered for a work shift SOMEWHERE that day, which
      // means this is a legit mid-day branch transfer ("ย้ายสาขาระหว่างวัน", owner
      // 2026-08-02): count the transferred-in minutes (clamped raw, break
      // deducted below) so the destination branch's SVC pool includes them.
      if (excludeNoSchedule && shifts.length > 0 && candidates.length === 0
          && !rosteredSomewhere.has(`${userId}:${date}`)) {
        let arr = excludedByUser.get(userId);
        if (!arr) { arr = []; excludedByUser.set(userId, arr); }
        arr.push({ date, reason: "ลงเวลาวันที่ไม่มีกะในตาราง — ไม่นับเซอร์วิสชาร์จ" });
        continue;
      }
      const reqUntil = otByUser.get(userId)?.get(date);
      let total = 0;
      for (const sh of shifts) {
        const sched = candidates.length ? pickScheduled(candidates, sh) : null;
        // OT extends the cap past the scheduled end only when rostered + approved.
        // the window extends only up to the time ordered, like payroll (owner 2026-12-14)
        const otUntilTs = (sched && reqUntil && /^\d{2}:\d{2}$/.test(reqUntil))
          ? new Date(`${date}T${reqUntil}:00+07:00`).toISOString()
          : null;
        const g = applyPtGrace(
          { startTs: sh.startTs, endTs: sh.endTs }, sched, otUntilTs, null,
          ftUserIds.has(userId)   // FT late → credit from scheduled start (no SVC dock)
        );
        total += g.breakMinutes > 0
          ? g.workedMinutes
          : deductBreak(g.workedMinutes, brk as PayrollSettings).workedMinutes;
      }
      if (total > 0) userMin.set(userId, Math.round(total));
    }
    out.set(date, userMin);
  }
  return out;
}

// ── Public: monthly summary ──────────────────────────────────────

type StaffMeta = {
  userId: number;
  displayName: string;
  employmentType: string | null;
  shiftStartTime: string | null;
  weeklyOffDays: string | null;
  trackAttendance: number;   // 0 = ผู้บริหารไม่ลงเวลา → นับ SVC จากตารางเวรแทน
  taxMode: string | null;    // 'sso' (รับเต็ม) | 'wht' (หัก ณ ที่จ่าย 3%) — remapped
                             // to the ACCRUAL-month-effective mode after loading.
  ssoStartMonth: string | null; // YYYY-MM entered SSO; SVC before it stays WHT
  titlePrefix: string | null;
  employeeCode: string | null;
  hireDate: string | null;   // kept for other eligibility rules
  groupInsuranceStartMonth: string | null; // YYYY-MM the GI window counts from (owner 2026-08-02)
};

/** Build the full monthly SVC summary for a branch.
 *
 * Steps:
 *   1. Read every daily_service_charge row for the month
 *   2. Read every time_entries row for the month at this branch
 *   3. For each day with an amount + workers:
 *        staffPool   = amount × 0.6
 *        companyPool = amount × 0.4
 *        per worker = staffPool × (worker_minutes / total_worker_minutes)
 *   4. Sum each worker's per-day allocations across the month
 *   5. Apply forfeiture:
 *        - Monthly late minutes > 20% of scheduled minutes → forfeit
 *        - Resignation approved this month with forfeit_svc=1 → forfeit
 *   6. Total company pool = (sum of 40% splits) + (sum of forfeitures)
 *
 * scheduledMinutes per staff = workdays_in_month × 8h (matches the
 * monthly timesheet view's assumption). We don't subtract weekly_off
 * here for the same reason: maximum-benefit-of-the-doubt to staff. */
export function computeMonthlySvcSummary(
  branchId: number,
  yearMonth: string,
  opts?: { assumedShiftMinutes?: number }
): MonthlySvcSummary {
  // Pre-system months are entered by hand — take the manual path entirely
  // (owner 2026-07-21). No time entries / roster to compute over.
  if (isManualSvcMonth(yearMonth)) {
    return computeManualSvcSummary(branchId, yearMonth);
  }

  const db = getDb();
  const start = `${yearMonth}-01`;
  const end = `${yearMonth}-31`;
  const [yyyy, mm] = yearMonth.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(yyyy, mm, 0)).getUTCDate();
  const monthStartIso = new Date(`${start}T00:00:00+07:00`).toISOString();
  const monthEndIso = new Date(`${yearMonth}-${String(daysInMonth).padStart(2, "0")}T23:59:59+07:00`).toISOString();
  const assumedShift = opts?.assumedShiftMinutes ?? 8 * 60;

  // 1. Daily SVC amounts
  const dailyRows = db.prepare(`
    SELECT date, amount_baht FROM daily_service_charge
    WHERE branch_id = ? AND date >= ? AND date <= ?
  `).all(branchId, start, end) as Array<{ date: string; amount_baht: number }>;
  const amountByDate = new Map<string, number>();
  for (const r of dailyRows) amountByDate.set(r.date, r.amount_baht);
  const totalCollected = dailyRows.reduce((s, r) => s + r.amount_baht, 0);

  // 2. Branch roster + their settings
  // SVC eligibility is governed by the per-employee receives_service_charge flag,
  // decoupled from track_attendance (owner 2026-07-21). Default = everyone on the
  // branch (staff + admins/execs, whether or not they clock in) receives SVC;
  // only those explicitly ticked "ไม่รับ SVC" (receives_service_charge = 0) are
  // dropped. track_attendance now only decides clock-in/OT, not SVC.
  //
  // Eligibility filters mirror the payroll loader (payroll-compute.ts) so the
  // SVC roster matches who actually gets paid (owner 2026-07-20: คนลาออก/เลิกจ้าง/
  // เพิ่งเข้างานเดือนถัดไป/พนักงานทดสอบ ไม่ควรโผล่):
  //   - is_test_account = 0            → drop test accounts
  //   - status NOT IN (...)            → drop disabled/resigned/terminated (also
  //                                       de-dups people who have an old closed record)
  //   - hire_date IS NULL OR <= end    → a future hire doesn't belong in a past month
  const staff = db.prepare(`
    SELECT u.id AS userId, u.display_name AS displayName,
           u.employment_type AS employmentType,
           u.shift_start_time AS shiftStartTime,
           u.weekly_off_days AS weeklyOffDays,
           COALESCE(u.track_attendance, 1) AS trackAttendance,
           u.salary_tax_mode AS taxMode,
           u.sso_start_month AS ssoStartMonth,
           u.title_prefix AS titlePrefix,
           u.employee_code AS employeeCode,
           u.hire_date AS hireDate,
           u.group_insurance_start_month AS groupInsuranceStartMonth
    FROM users u
    JOIN user_branches ub ON ub.user_id = u.id
    WHERE ub.branch_id = ? AND ${SVC_ELIGIBLE_WHERE}
    ORDER BY (u.employee_code IS NULL), u.employee_code COLLATE NOCASE ASC
  `).all(branchId, start, end) as StaffMeta[];

  // Cross-branch visitors (owner 2026-08-02, "ย้ายสาขาระหว่างวัน"): staff who are
  // NOT members of this branch but clocked in here this month via a mid-day
  // transfer. They join this branch's SVC pool for the days they actually worked
  // here, so their share "follows the branch worked". Same eligibility filters as
  // members. Group insurance is NOT withheld here — that ฿350/month is taken once
  // at their home branch, so charging it again at a visited branch would double it.
  const memberIds = new Set(staff.map((s) => s.userId));
  const visitorIds = new Set<number>();
  const visitorRows = db.prepare(`
    SELECT u.id AS userId, u.display_name AS displayName,
           u.employment_type AS employmentType,
           u.shift_start_time AS shiftStartTime,
           u.weekly_off_days AS weeklyOffDays,
           COALESCE(u.track_attendance, 1) AS trackAttendance,
           u.salary_tax_mode AS taxMode,
           u.sso_start_month AS ssoStartMonth,
           u.title_prefix AS titlePrefix,
           u.employee_code AS employeeCode,
           u.hire_date AS hireDate,
           u.group_insurance_start_month AS groupInsuranceStartMonth
    FROM users u
    WHERE ${SVC_ELIGIBLE_WHERE}
      AND u.id IN (
        SELECT DISTINCT user_id FROM time_entries
        WHERE branch_id = ? AND ts >= ? AND ts <= ?
      )
  `).all(start, end, branchId, monthStartIso, monthEndIso) as StaffMeta[];
  for (const v of visitorRows) {
    if (memberIds.has(v.userId)) continue;
    visitorIds.add(v.userId);
    staff.push(v);
  }
  // Cross-company links (owner 2026-12-01): people whose hours at another company's branch count in THIS pool join the staff list; people linked AWAY
  // from this branch have those days left out below.
  const linkInto = linkSpansIntoBranch(branchId, yearMonth);
  const linkOut = linkSpansOutOfBranch(branchId, yearMonth);
  const linkedFromBy = new Map<number, { branchId: number; branchName: string }>();
  for (const sp of linkInto) if (!linkedFromBy.has(sp.userId)) linkedFromBy.set(sp.userId, { branchId: sp.sourceBranchId, branchName: sp.sourceBranchName });
  for (const m of linkedStaffMeta(linkInto, start, end)) {
    if (!staff.some((x) => x.userId === m.userId)) staff.push(m);
    visitorIds.delete(m.userId);   // judged on the source roster, not as a mid-day transfer
  }
  // Tax mode by ACCRUAL month: someone now on SSO but who joined later is still
  // WHT for SVC earned before they entered SSO (owner 2026-09-03).
  for (const s of staff) s.taxMode = svcEffectiveTaxMode(s.taxMode, s.ssoStartMonth, yearMonth);

  if (staff.length === 0) {
    return emptySummary(branchId, yearMonth, totalCollected, daysInMonth, dailyRows.length);
  }

  // 3. Time entries for the month at this branch (plus the linked people's punches at their source branch)
  const entries = entriesWithLinks(db.prepare(`
    SELECT user_id, ts, type FROM time_entries
    WHERE branch_id = ? AND ts >= ? AND ts <= ?
  `).all(branchId, monthStartIso, monthEndIso) as
    Array<{ user_id: number; ts: string; type: "in" | "out" }>, linkInto, linkOut);

  // 3b. Scheduled shift windows (roster → shift_codes) for the branch/month.
  const scheduledByUser = buildScheduledByUser(branchId, start, end, { into: linkInto, out: linkOut });

  // 3b2. Approved OT (owner 2026-07-21) — same source payroll uses. Extends the
  //      worked window past the shift end up to requested_until on approved days.
  const otByUser = new Map<number, Map<string, string>>();
  for (const r of db.prepare(`
    SELECT user_id, work_date, requested_until FROM ot_requests
    WHERE status = 'approved' AND work_date >= ? AND work_date <= ?
  `).all(start, end) as Array<{ user_id: number; work_date: string; requested_until: string }>) {
    let m = otByUser.get(r.user_id);
    if (!m) { m = new Map(); otByUser.set(r.user_id, m); }
    m.set(r.work_date, r.requested_until);
  }

  // 3c. Break-deduction settings (same table payroll uses) — for the fallback
  //     break when a shift has no scheduled break window (owner 2026-07-21).
  const brk = (db.prepare(`
    SELECT break_threshold_minutes, break_deduction_minutes,
           long_shift_threshold_minutes, long_shift_break_minutes
    FROM payroll_settings LIMIT 1
  `).get() as BreakSettings | undefined) ?? {
    break_threshold_minutes: 300, break_deduction_minutes: 30,
    long_shift_threshold_minutes: 480, long_shift_break_minutes: 60
  };

  // 4. Worked minutes per (date, user) — CLAMPED to the rostered shift like
  //    payroll: an early clock-in is counted from the shift start, break is
  //    deducted, OT past shift-end is not counted (owner 2026-07-21: นับเฉพาะ
  //    เวลาตามกะ). Matches the paid minutes in ค่าตอบแทน.
  // The "ตัดวันเวลาผิดปกติ" rule takes effect from June 2026 onward (owner
  // 2026-07-21 correction: มีผลมิถุนายนเป็นต้นไปเลย). June is the first system
  // month — pre-June is entered by hand (manual path above) — so in practice this
  // applies to every computed month.
  const excludeAbnormal = yearMonth >= SVC_SYSTEM_START_MONTH;
  // Two rules that start a month later than the abnormal exclusion (owner
  // 2026-07-21: ให้มีผลกรกฎาเป็นต้นไป):
  //   • excludeNoSchedule — a clock-in on a no-shift day earns no SVC
  //   • capNormalMinutes  — a normal day contributes at most 480 min (OT excepted)
  const excludeNoSchedule = yearMonth >= "2026-07";
  const capNormalMinutes = yearMonth >= "2026-07";
  const excludedByUser = new Map<number, Array<{ date: string; reason: string }>>();
  // Days each user was rostered for a work shift at ANY branch — lets a genuine
  // branch transfer bypass the no-schedule exclusion at the visited branch, while
  // a truly unscheduled clock-in stays excluded (owner 2026-08-02). Scoped to the
  // users we're paying so the set stays small.
  const rosteredSomewhere = new Set<string>();
  {
    const ids = staff.map((s) => s.userId);
    if (ids.length > 0) {
      const ph = ids.map(() => "?").join(",");
      for (const r of db.prepare(`
        SELECT DISTINCT ra.user_id AS uid, ra.assignment_date AS d
        FROM roster_assignments ra
        JOIN shift_codes sc ON sc.id = ra.shift_code_id
        WHERE sc.kind = 'work' AND ra.assignment_date >= ? AND ra.assignment_date <= ?
          AND ra.user_id IN (${ph})
      `).all(start, end, ...ids) as Array<{ uid: number; d: string }>) {
        rosteredSomewhere.add(`${r.uid}:${r.d}`);
      }
    }
  }
  // FT users — their lateness must not dock SVC minutes (owner 2026-08-03).
  const ftUserIds = new Set<number>(
    staff.filter((s) => s.employmentType === "ft").map((s) => s.userId)
  );
  const workedByDay = computeSvcClampedMinutesByDay(
    entries, scheduledByUser, otByUser, brk, excludeAbnormal, excludeNoSchedule,
    rosteredSomewhere, ftUserIds, excludedByUser
  );

  // 4b. Executives with track_attendance=0 don't clock in — accrue SVC from the
  //     roster instead: each kind='work' day they're scheduled counts as the
  //     ACTUAL rostered shift length (net of break — e.g. NPF = 8h), not a flat
  //     8h, so they join that day's proportional split like any other worker
  //     (owner 2026-07-21: นับตามกะที่ลงในตารางเวร).
  for (const s of staff) {
    if (s.trackAttendance !== 0) continue;
    const byDate = scheduledByUser.get(s.userId);
    if (!byDate) continue;
    for (const [d, windows] of byDate) {
      const net = windows.reduce((sum, w) => sum + netScheduledMinutes(w), 0);
      if (net <= 0) continue;
      let dayMap = workedByDay.get(d);
      if (!dayMap) { dayMap = new Map<number, number>(); workedByDay.set(d, dayMap); }
      dayMap.set(s.userId, Math.round(net));
    }
  }

  // 4c. Cap a normal day at 480 min (owner 2026-07-21, July+). A day only exceeds
  //     the cap when it has an approved OT record — those are already bounded to
  //     the approved end-time by applyPtGrace, so they're left uncapped here.
  //     Applies to both clocked and roster-credited (exec) minutes.
  if (capNormalMinutes) {
    for (const [d, dayMap] of workedByDay) {
      for (const [userId, mins] of dayMap) {
        if (mins > SVC_MAX_NORMAL_MINUTES && !otByUser.get(userId)?.has(d)) {
          dayMap.set(userId, SVC_MAX_NORMAL_MINUTES);
        }
      }
    }
  }

  // 5. Build per-staff accumulator
  const acc = new Map<number, {
    minutesWorked: number;
    daysWorked: number;
    grossAllocation: number;
  }>();
  for (const s of staff) {
    acc.set(s.userId, { minutesWorked: 0, daysWorked: 0, grossAllocation: 0 });
  }

  // 6. Per-day split: for each day that has BOTH an SVC amount and
  //    workers, distribute the staff pool proportionally.
  const breakdownByUser = new Map<number, MonthlySvcRow["dailyBreakdown"]>();
  for (const [date, amount] of amountByDate) {
    const userMins = workedByDay.get(date);
    if (!userMins || userMins.size === 0) continue;
    // Only eligible staff on THIS branch's SVC roster share the pool — and only
    // their minutes form the divisor. A clock-in from someone not on the roster
    // (another branch's staff, an excluded/resigned account, an admin who clocks
    // in) must not dilute everyone else's share (owner 2026-07-21: คนไม่ได้อยู่
    // สาขานี้กลายเป็นตัวหาร).
    let totalMins = 0;
    let staffCount = 0;   // จำนวนพนักงานที่หารกองกลางวันนี้ (ตัวหาร)
    for (const [userId, mins] of userMins) {
      if (acc.has(userId) && mins > 0) { totalMins += mins; staffCount += 1; }
    }
    if (totalMins <= 0) continue;
    const staffPool = amount * SVC_STAFF_SHARE_RATIO;
    for (const [userId, mins] of userMins) {
      const a = acc.get(userId);
      if (!a) continue;  // clocked in at this branch but isn't on its SVC roster — excluded above
      const share = staffPool * (mins / totalMins);
      a.minutesWorked += mins;
      a.daysWorked += 1;
      a.grossAllocation += share;
      let bd = breakdownByUser.get(userId);
      if (!bd) { bd = []; breakdownByUser.set(userId, bd); }
      bd.push({ date, dayAmount: amount, staffPool, userMinutes: mins, totalMinutes: totalMins, staffCount, share });
    }
  }

  // 6b. Food-credit clawback (owner 2026-07-30; MEALPASS 2.0 source 2026-08-09).
  //     A staffer who took an in-house MEALPASS meal (a confirmed order that
  //     burned credits) but whose CLAMPED worked minutes that day fell below
  //     FOOD_CLAWBACK_MIN_MINUTES (480−30) — i.e. left the ≥8h shift early —
  //     forfeits that meal's credit value from their SVC, UNLESS they have an
  //     approved early-leave for the day. We only claw back on days we can
  //     actually measure (present in workedByDay); an abnormal/uncertified day
  //     (already SVC-excluded) is skipped so we never double-penalise. Cash
  //     meals (credits = 0) carry nothing to claw. Scoped to the selling branch
  //     = the shift they worked = this SVC branch's day. (Old meal_coupons
  //     source retired — the coupon module was replaced by MEALPASS 2.0.)
  const earlyLeaveKeys = approvedEarlyLeaveKeys(db, yearMonth);
  const redeemedFood = db.prepare(`
    SELECT user_id AS uid, order_date AS d, credits AS credit
      FROM mealpass_orders
     WHERE kind = 'meal' AND status = 'confirmed' AND branch_id = ?
       AND order_date >= ? AND order_date <= ?
       AND credits > 0
  `).all(branchId, start, end) as Array<{ uid: number; d: string; credit: number }>;
  const clawbackByUser = computeFoodClawbacks(
    redeemedFood, workedByDay, earlyLeaveKeys, (uid) => acc.has(uid)
  );

  // 7. Late stats per user (for forfeiture check)
  const inEntries = entries.filter((e) => e.type === "in");
  const insByUser = new Map<number, Array<{ ts: string }>>();
  for (const e of inEntries) {
    if (!insByUser.has(e.user_id)) insByUser.set(e.user_id, []);
    insByUser.get(e.user_id)!.push({ ts: e.ts });
  }

  // 8. Resignation forfeits — a forfeit_svc resignation withholds SVC for the
  //    employee's FINAL (incomplete) month, i.e. the month of their approved last
  //    working day, not the month it was decided (owner 2026-09-20: last day
  //    6 Sept → forfeit September, keep August). Earlier fully-worked months are
  //    unaffected and paid normally.
  const forfeitedFromResign = resignationForfeitUserIds(db, start, end);

  // 8b. Executive forfeiture exemptions + ad-hoc deductions for the month (owner 2026-08-20).
  const exemptedSet = listSvcForfeitExemptions(yearMonth);
  const deductionsByUser = listSvcDeductionsByUser(yearMonth);
  // 8c. Approved late-arrival excusals (owner 2026-09-05) — an อนุโลม'd late day is
  // dropped from the lateness count below (kept as a record elsewhere).
  const excusedByUser = approvedExcusedDatesForMonth(getDb(), yearMonth);

  // 9. Roll up per-staff rows + forfeiture
  //
  // Lateness here uses the per-day roster shift start when assigned,
  // falling back to users.shift_start_time otherwise — same rule as
  // the daily attendance summary, so all three views (SVC monthly,
  // monthly timesheet, daily summary) agree on which clock-ins are
  // "late".
  //
  // scheduledMinutes — prefer roster-assigned minutes for the month;
  // fall back to the conservative daysInMonth × 8h when the roster
  // is empty for that user (legacy behaviour).
  const fallbackScheduledMinutes = daysInMonth * assumedShift;
  const userIds = staff.map((s) => s.userId);
  const rosterScheduledByUser = scheduledMinutesByUserForMonth(branchId, yearMonth, userIds);
  for (const [uid, from] of linkedFromBy) rosterScheduledByUser.set(uid, scheduledMinutesByUserForMonth(from.branchId, yearMonth, [uid]).get(uid) ?? 0);

  // WHT rate for the payout — same 3% payroll uses (payroll_settings.wht_rate),
  // falling back to 0.03 if settings are missing (owner 2026-07-21).
  const whtRate = (db.prepare("SELECT wht_rate FROM payroll_settings LIMIT 1")
    .get() as { wht_rate: number } | undefined)?.wht_rate ?? 0.03;
  const round2 = (n: number) => Math.round(n * 100) / 100;

  // Attendance criteria (owner 2026-10-07) — judged across the WHOLE company (every
  // branch's roster + clock-ins), so a person gets the same tier here as on the
  // company page. Only from SVC_ATTENDANCE_START_MONTH; earlier months keep the
  // old late-minutes rule so already-paid figures are reproduced unchanged.
  const attendanceOn = svcAttendanceApplies(yearMonth);
  const attendanceByUser = (() => {
    if (!attendanceOn) return new Map<number, SvcAttendance>();
    const co = (db.prepare("SELECT company_id AS c FROM branches WHERE id = ?").get(branchId) as { c: number | null } | undefined)?.c ?? null;
    const ids = co != null
      ? (db.prepare("SELECT id FROM branches WHERE company_id = ?").all(co) as Array<{ id: number }>).map((b) => b.id)
      : [branchId];
    const own = computeSvcAttendance({ branchIds: ids, yearMonth, userIds: staff.filter((x) => !linkedFromBy.has(x.userId)).map((x) => x.userId) });
    for (const [uid, a] of linkedAttendance(linkInto, yearMonth)) own.set(uid, a);   // linked people: judged on their source roster
    return own;
  })();

  const rows: MonthlySvcRow[] = staff.map((s) => {
    const a = acc.get(s.userId) ?? { minutesWorked: 0, daysWorked: 0, grossAllocation: 0 };
    // A cross-branch visitor's lateness / forfeiture / group-insurance are judged
    // at their HOME branch, not here — a 13:00 transfer-in would otherwise look
    // hours "late" against their morning shift and wrongly forfeit their share
    // (owner 2026-08-02). Here they only collect the pool for minutes worked.
    const isVisitor = visitorIds.has(s.userId);
    const linkedFrom = linkedFromBy.get(s.userId) ?? null;
    const isLinked = linkedFrom != null;
    const rosterShiftByDate = shiftStartByDateForUserMonth(linkedFrom?.branchId ?? branchId, s.userId, yearMonth);
    const rosterMin = rosterScheduledByUser.get(s.userId) ?? 0;
    const scheduledMinutes = rosterMin > 0 ? rosterMin : fallbackScheduledMinutes;

    // Lateness — per-event: look up effective shift start from roster
    // first, then fall back to the static users.shift_start_time. If
    // neither exists for a given event, that event simply isn't
    // counted as late (no scheduled shift = no expectation). Visitors are
    // skipped entirely (their punches here are transfer-ins, not their shift).
    let lateMinutes = 0;
    let anyComputable = false;
    for (const ev of (isVisitor ? [] : (insByUser.get(s.userId) ?? []))) {
      const bkk = new Date(new Date(ev.ts).getTime() + 7 * 60 * 60 * 1000);
      const dateBkk = bkk.toISOString().slice(0, 10);
      const effStart = rosterShiftByDate.get(dateBkk) ?? s.shiftStartTime;
      if (!effStart) continue;
      anyComputable = true;
      const startMin = hhmmToMin(effStart);
      if (startMin == null) continue;
      // อนุโลมการมาสายแล้ว (owner 2026-09-05) — วันนี้ไม่นับในเกณฑ์ 20%.
      if (excusedByUser.get(s.userId)?.has(dateBkk)) continue;
      const actualMin = bkk.getUTCHours() * 60 + bkk.getUTCMinutes();
      const diff = actualMin - startMin;
      if (diff > LATE_GRACE_MINUTES) lateMinutes += diff;
    }
    const lateRatio = scheduledMinutes > 0 ? lateMinutes / scheduledMinutes : 0;
    const lateForfeit = !attendanceOn && anyComputable && lateRatio > SC_INELIGIBILITY_THRESHOLD;
    const resignForfeit = forfeitedFromResign.has(s.userId);
    // Executive exemption (owner 2026-08-20): the automatic rule still decides the
    // reason, but if this (user, month) is exempted the penalty is waived and
    // they are paid. isVisitor's exemption is judged at their home branch, but the
    // exemption set is company-wide (per user+month) so it applies here too.
    const attendance = !isVisitor ? (attendanceByUser.get(s.userId) ?? null) : null;
    const pen = decideSvcPenalty({
      attendance: attendanceOn ? attendance : null, lateForfeit, resignForfeit, exempted: exemptedSet.has(s.userId)
    });
    const { forfeited, exempted } = pen;
    // 21–50% tier: the payout is worked out on half the accrual (the other half
    // stays with the company). grossAllocation itself stays the full accrual so the
    // company roll-up (which re-judges the person) never halves twice.
    const grossFull = round2(a.grossAllocation);
    const grossForNet = pen.halved ? round2(grossFull * 0.5) : a.grossAllocation;   // untouched when not halved → old months reproduce to the satang
    const penaltyAmount = pen.halved ? round2(grossFull - grossForNet) : 0;
    // Name: mirror payroll — carry display_name + title_prefix and compose with
    // nameWithPrefix (owner 2026-07-21: ใช้วิธีเดียวกับหน้าค่าตอบแทน). Staff with a
    // title_prefix show it; staff with none show display_name as-is (owner fills
    // the คำนำหน้า in the employee editor — the system does not guess).
    const displayName = nameWithPrefix(s.titlePrefix, s.displayName);
    // Food-credit clawback (owner 2026-07-30) — applied on top of forfeiture.
    // A forfeited month already pays 0, so there's nothing to recover then; only
    // clamp against the actual gross so we never claw back more than they earned.
    const clawDays = clawbackByUser.get(s.userId) ?? [];
    const rawClawback = clawDays.reduce((sum, x) => sum + x.credit, 0);
    const foodClawback = forfeited ? 0 : Math.min(rawClawback, round2(grossForNet));
    // Ad-hoc deductions (owner 2026-08-20) — e.g. ค่าเครื่องดื่มที่ไม่ใช่คูปอง. Applied
    // AFTER the food clawback and BEFORE WHT (owner's order), clamped so the SVC
    // never goes negative. Skipped for a VISITOR (a transfer-in from another
    // branch) — the deduction is a personal per-month figure and is taken at the
    // person's own branch, so applying it here too would double it (same guard as
    // group insurance).
    const otherItems = (isVisitor || isLinked) ? [] : (deductionsByUser.get(s.userId) ?? []);   // a linked person's personal deductions are taken by their own company
    const rawOther = round2(otherItems.reduce((sum, x) => sum + x.amount, 0));
    const afterFood = round2(grossForNet - foodClawback);
    const otherDeductions = forfeited ? 0 : Math.min(rawOther, Math.max(0, afterFood));
    // WHT: 'wht' staff have 3% withheld from their SVC payout; 'sso' staff get
    // the full net (owner 2026-07-21). Applied after forfeiture (forfeited = 0),
    // the food clawback, and the ad-hoc deductions.
    const afterOther = round2(afterFood - otherDeductions);
    // Group-insurance premium (owner 2026-08-02) — taken BEFORE tax (owner 2026-08-20:
    // หักทุกอย่างก่อนภาษี), capped at what's left, during the new-hire window (FT 3mo /
    // PT 12mo). 0 when forfeited (nothing to withhold) or for a visitor (taken once at
    // home). The start month is a PAYOUT round, not the accrual month (owner 2026-08-20:
    // "เริ่มหักเดือนสิงหาคม" = the August payout = July's SVC), so compare against this
    // accrual month's payout month.
    const groupInsurance = (isVisitor || isLinked || forfeited) ? 0 : groupInsuranceDeduction({
      employmentType: s.employmentType,
      startMonth: s.groupInsuranceStartMonth,
      yearMonth: computePayoutDate(yearMonth).slice(0, 7),
      availablePayout: afterOther
    });
    // netAllocation stays the SVC after food + other, BEFORE group insurance & tax —
    // downstream (payslip / payroll summary) subtracts GI + WHT separately, so this
    // must remain pre-GI. WHT is charged on the amount AFTER group insurance.
    const netAllocation = forfeited ? 0 : afterOther;
    const taxMode: "sso" | "wht" = s.taxMode === "wht" ? "wht" : "sso";
    const whtAmount = taxMode === "wht" ? round2(Math.max(0, round2(netAllocation - groupInsurance)) * whtRate) : 0;
    const netPayout = round2(netAllocation - groupInsurance - whtAmount);
    return {
      userId: s.userId,
      displayName,
      linkedFrom,
      employmentType: s.employmentType,
      shiftStartTime: s.shiftStartTime,
      totalMinutesWorked: a.minutesWorked,
      daysWorked: a.daysWorked,
      scheduledMinutes,
      lateMinutes,
      lateRatio,
      grossAllocation: a.grossAllocation,
      forfeited,
      forfeitReason: forfeited ? pen.reason : null,
      exempted,
      exemptReason: pen.exemptReason,
      halved: pen.halved,
      penaltyAmount,
      attendance: attendanceOn ? attendance : null,
      netAllocation,
      taxMode,
      whtAmount,
      groupInsurance,
      netPayout,
      dailyBreakdown: breakdownByUser.get(s.userId) ?? [],
      excludedDays: (excludedByUser.get(s.userId) ?? []).slice().sort((a, b) => a.date.localeCompare(b.date)),
      foodClawback,
      foodClawbackDays: foodClawback > 0 ? clawDays.slice().sort((a, b) => a.date.localeCompare(b.date)) : [],
      otherDeductions,
      otherDeductionItems: otherItems
    };
  });

  // 10. Company pool totals
  const staffPoolTotal = totalCollected * SVC_STAFF_SHARE_RATIO;
  const companyFromSplit = totalCollected * SVC_COMPANY_SHARE_RATIO;
  const companyFromForfeit = rows.reduce(
    (s, r) => s + (r.forfeited ? r.grossAllocation : 0) + (r.penaltyAmount ?? 0), 0
  );
  // Food-credit clawbacks recovered from staff shares also flow to the company
  // pool (owner 2026-07-30).
  const companyFromClawback = round2(rows.reduce((s, r) => s + r.foodClawback, 0));
  // Ad-hoc deductions recovered from staff SVC also stay with the company (owner 2026-08-20).
  const companyFromOther = round2(rows.reduce((s, r) => s + r.otherDeductions, 0));
  const totalWht = rows.reduce((s, r) => s + r.whtAmount, 0);
  const totalGroupInsurance = round2(rows.reduce((s, r) => s + r.groupInsurance, 0));
  const totalNetPayout = rows.reduce((s, r) => s + r.netPayout, 0);

  return {
    branchId,
    yearMonth,
    totalCollected,
    staffPoolTotal,
    companyPoolFromSplit: companyFromSplit,
    companyPoolFromForfeit: companyFromForfeit,
    companyPoolFromClawback: companyFromClawback,
    companyPoolTotal: companyFromSplit + companyFromForfeit + companyFromClawback + companyFromOther,
    totalWht,
    totalGroupInsurance,
    totalNetPayout,
    rows,
    daysWithEntries: dailyRows.length,
    daysInMonth,
    payoutDate: computePayoutDate(yearMonth),
    manualEntry: false
  };
}

// ── Company-wide SVC summary (owner 2026-08-18) ───────────────────────────
// The owner wants SVC viewed for the WHOLE company on one page (branches pay out
// together the same day), with a per-branch split for people who worked more than
// one branch ("ได้จากสาขาไหนเท่าไหร่"). This reuses the tested per-branch engine
// for the hard daily distribution, then RE-DOES the monthly roll-up (late
// forfeiture, food clawback, WHT, group insurance) ONCE at the company level so a
// cross-branch worker isn't judged/charged twice.
//
// A second mode — "รวมกอง" (shared pool, per (company, month) toggle) — pools every
// branch's daily amount and splits it across everyone who worked that day so a
// worker at a branch that hasn't entered SVC (e.g. a new HYPO) still gets a share.
// That mode is layered on top separately.

export type CompanySvcBranchShare = {
  branchId: number;
  branchName: string;
  grossAllocation: number;   // pre-forfeit accrual earned at THIS branch
  daysWorked: number;
  minutesWorked: number;
};

export type CompanySvcRow = {
  userId: number;
  displayName: string;
  employmentType: string | null;
  linkedFrom?: { branchId: number; branchName: string } | null;   // clocks at another company's branch (owner 2026-12-01)
  // แยกให้เห็นว่าได้จากสาขาไหนเท่าไหร่ (owner 2026-08-18)
  byBranch: CompanySvcBranchShare[];
  // Company-level roll-up (judged once across all branches)
  grossAllocation: number;   // Σ byBranch (pre-forfeit)
  lateMinutes: number;
  scheduledMinutes: number;  // real roster minutes across branches (fallback once)
  lateRatio: number;
  forfeited: boolean;
  forfeitReason: SvcPenaltyReason | null;
  exempted: boolean;
  exemptReason: SvcPenaltyReason | null;
  halved?: boolean;
  penaltyAmount?: number;        // the half of the accrual withheld in the 21–50% tier
  grossBeforePenalty?: number;   // accrual before that withholding (= grossAllocation when not halved)
  attendance?: SvcAttendance | null;
  foodClawback: number;
  otherDeductions: number;
  otherDeductionItems: SvcDeductionItem[];
  netAllocation: number;
  taxMode: "sso" | "wht";
  whtAmount: number;
  groupInsurance: number;
  netPayout: number;
  // Hand-entered gross override (owner 2026-09-03): when set, grossAllocation is
  // the manual value and grossOriginal keeps the computed base for display.
  grossOverridden?: boolean;
  grossOriginal?: number;
  overrideNote?: string | null;
  dailyBreakdown: Array<{
    date: string; branchId: number; branchName: string;
    dayAmount: number; staffPool: number; userMinutes: number; totalMinutes: number; staffCount: number; share: number;
  }>;
  // Every day of the month for the "วิธีคำนวณ" view (owner 2026-08-20): days with a
  // share carry it; empty days carry 0 + a remark (ยังไม่เริ่มงาน / วันลา / วันหยุด /
  // ไม่มียอด) so the owner can see the whole month at a glance.
  dayLedger?: Array<{ date: string; share: number; remark: string }>;
};

export type CompanySvcSummary = {
  companyId: number;
  yearMonth: string;
  shared: boolean;           // true = รวมกอง SVC ทั้งบริษัท เดือนนี้
  branches: Array<{ branchId: number; branchName: string; totalCollected: number }>;
  totalCollected: number;
  staffPoolTotal: number;
  companyPoolTotal: number;
  totalWht: number;
  totalGroupInsurance: number;
  totalNetPayout: number;
  rows: CompanySvcRow[];
  payoutDate: string;
};

/** Users whose SVC forfeiture is WAIVED for a month (owner 2026-08-20) — an
 *  executive override. The forfeiture rule still computes the reason; presence
 *  here just flips `forfeited` back to false so they are paid. Keyed per user. */
export function listSvcForfeitExemptions(yearMonth: string): Set<number> {
  const rows = getDb().prepare(
    "SELECT user_id FROM svc_forfeit_exemptions WHERE year_month = ?"
  ).all(yearMonth) as Array<{ user_id: number }>;
  return new Set(rows.map((r) => r.user_id));
}

/** Turn a (user, month) SVC-forfeiture exemption on/off (owner 2026-08-20). */
export function setSvcForfeitExemption(args: {
  userId: number; yearMonth: string; exempted: boolean; byUserId: number; note?: string | null;
}): void {
  const db = getDb();
  if (args.exempted) {
    db.prepare(`
      INSERT INTO svc_forfeit_exemptions (user_id, year_month, exempted_by_user_id, exempted_at, note)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, year_month) DO UPDATE SET
        exempted_by_user_id = excluded.exempted_by_user_id,
        exempted_at = excluded.exempted_at, note = excluded.note
    `).run(args.userId, args.yearMonth, args.byUserId, new Date().toISOString(), args.note ?? null);
  } else {
    db.prepare("DELETE FROM svc_forfeit_exemptions WHERE user_id = ? AND year_month = ?")
      .run(args.userId, args.yearMonth);
  }
}

// ── Per-line "ตรวจแล้ว" review sign-off (owner 2026-09-20) ───────────────────
// A reviewer ticks a row once they've verified that month's calculation for a
// person. Touches no money — a checklist marker only; absence = not reviewed.

export type SvcLineReview = { reviewedAt: string; reviewedByName: string | null };

/** Reviewed (user → who/when) for a month, for rendering the ✓ ตรวจแล้ว state. */
export function listSvcLineReviews(yearMonth: string): Map<number, SvcLineReview> {
  const rows = getDb().prepare(`
    SELECT r.user_id AS userId, r.reviewed_at AS reviewedAt,
           u.display_name AS byName, u.title_prefix AS byPrefix
    FROM svc_line_reviews r
    LEFT JOIN users u ON u.id = r.reviewed_by
    WHERE r.year_month = ?
  `).all(yearMonth) as Array<{ userId: number; reviewedAt: string; byName: string | null; byPrefix: string | null }>;
  const m = new Map<number, SvcLineReview>();
  for (const r of rows) {
    m.set(r.userId, { reviewedAt: r.reviewedAt, reviewedByName: r.byName ? nameWithPrefix(r.byPrefix, r.byName) : null });
  }
  return m;
}

/** Toggle the "ตรวจแล้ว" mark for a (month, user). */
export function setSvcLineReview(yearMonth: string, userId: number, reviewed: boolean, byUserId: number): void {
  const db = getDb();
  if (reviewed) {
    db.prepare(`
      INSERT INTO svc_line_reviews (year_month, user_id, reviewed_at, reviewed_by)
      VALUES (?, ?, datetime('now'), ?)
      ON CONFLICT(year_month, user_id) DO UPDATE SET
        reviewed_at = datetime('now'), reviewed_by = excluded.reviewed_by
    `).run(yearMonth, userId, byUserId);
  } else {
    db.prepare("DELETE FROM svc_line_reviews WHERE year_month = ? AND user_id = ?").run(yearMonth, userId);
  }
}

// ── Per-line "ทำรายการแล้ว" (keyed into SCB Anywhere) marker (owner 2026-12-20) ──
// Checklist only — touches no money; absence = not yet keyed.

/** Transferred (user → who/when) for a month. */
export function listSvcLineTransfers(yearMonth: string): Map<number, SvcLineReview> {
  const rows = getDb().prepare(`
    SELECT t.user_id AS userId, t.transferred_at AS at,
           u.display_name AS byName, u.title_prefix AS byPrefix
    FROM svc_line_transfers t
    LEFT JOIN users u ON u.id = t.transferred_by
    WHERE t.year_month = ?
  `).all(yearMonth) as Array<{ userId: number; at: string; byName: string | null; byPrefix: string | null }>;
  const m = new Map<number, SvcLineReview>();
  for (const r of rows) {
    m.set(r.userId, { reviewedAt: r.at, reviewedByName: r.byName ? nameWithPrefix(r.byPrefix, r.byName) : null });
  }
  return m;
}

/** Toggle the "ทำรายการแล้ว" mark for a (month, user). */
export function setSvcLineTransfer(yearMonth: string, userId: number, done: boolean, byUserId: number): void {
  const db = getDb();
  if (done) {
    db.prepare(`
      INSERT INTO svc_line_transfers (year_month, user_id, transferred_at, transferred_by)
      VALUES (?, ?, datetime('now'), ?)
      ON CONFLICT(year_month, user_id) DO UPDATE SET
        transferred_at = datetime('now'), transferred_by = excluded.transferred_by
    `).run(yearMonth, userId, byUserId);
  } else {
    db.prepare("DELETE FROM svc_line_transfers WHERE year_month = ? AND user_id = ?").run(yearMonth, userId);
  }
}

export type SvcDeductionItem = { id: number; amount: number; reason: string | null };

/** All ad-hoc SVC deductions for a month, grouped by user (owner 2026-08-20). */
export function listSvcDeductionsByUser(yearMonth: string): Map<number, SvcDeductionItem[]> {
  const rows = getDb().prepare(
    "SELECT id, user_id, amount, reason FROM svc_deductions WHERE year_month = ? ORDER BY id"
  ).all(yearMonth) as Array<{ id: number; user_id: number; amount: number; reason: string | null }>;
  const m = new Map<number, SvcDeductionItem[]>();
  for (const r of rows) {
    let arr = m.get(r.user_id); if (!arr) { arr = []; m.set(r.user_id, arr); }
    arr.push({ id: r.id, amount: r.amount, reason: r.reason });
  }
  return m;
}

/** One person's SVC deduction line items for a month (for the editor). */
export function listSvcDeductionsForUser(userId: number, yearMonth: string): SvcDeductionItem[] {
  return getDb().prepare(
    "SELECT id, amount, reason FROM svc_deductions WHERE user_id = ? AND year_month = ? ORDER BY id"
  ).all(userId, yearMonth) as SvcDeductionItem[];
}

/** Add one SVC deduction line item; returns its id (owner 2026-08-20). */
export function addSvcDeduction(args: {
  userId: number; yearMonth: string; amount: number; reason: string | null; byUserId: number;
}): number {
  const info = getDb().prepare(
    "INSERT INTO svc_deductions (user_id, year_month, amount, reason, created_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(args.userId, args.yearMonth, args.amount, args.reason, args.byUserId, new Date().toISOString());
  return Number(info.lastInsertRowid);
}

/** Delete one SVC deduction line item by id. */
export function deleteSvcDeduction(id: number): void {
  getDb().prepare("DELETE FROM svc_deductions WHERE id = ?").run(id);
}

/** True when a month is closed / paid / posted ONLY from the company page: the
 *  "รวมกอง" months, and every computed month from the attendance-criteria start (the
 *  criteria are judged across the whole company, so the payout must be too — owner
 *  2026-10-07). Per-branch buttons are hidden and the branch endpoint refuses. */
export function svcPayoutIsCompanyWide(companyId: number | null, yearMonth: string): boolean {
  if (companyId == null || isManualSvcMonth(yearMonth)) return false;
  return isSharedSvcMonth(companyId, yearMonth) || svcAttendanceApplies(yearMonth);
}

/** Is the (company, month) flagged to pool SVC across all its branches? (owner
 *  2026-08-18). A row in svc_shared_pool = shared ON for that month. */
export function isSharedSvcMonth(companyId: number, yearMonth: string): boolean {
  return !!getDb().prepare(
    "SELECT 1 FROM svc_shared_pool WHERE company_id = ? AND year_month = ?"
  ).get(companyId, yearMonth);
}

/** Branches that are pooled in a shared month (owner 2026-12-01). null = every branch of the company. Branches left out keep their own pool. */
export function sharedPoolBranchIds(companyId: number, yearMonth: string): number[] | null {
  const r = getDb().prepare("SELECT branch_ids AS b FROM svc_shared_pool WHERE company_id = ? AND year_month = ?").get(companyId, yearMonth) as { b: string | null } | undefined;
  if (!r?.b) return null;
  try { const a = JSON.parse(r.b) as unknown; return Array.isArray(a) ? a.filter((x): x is number => Number.isInteger(x)) : null; } catch { return null; }
}

/** Turn the company-wide shared-pool toggle on/off for a (company, month). `branchIds` limits the pool to those branches (null/omitted = all). */
export function setSharedSvcMonth(args: {
  companyId: number; yearMonth: string; shared: boolean; userId: number; branchIds?: number[] | null;
}): void {
  const db = getDb();
  if (args.shared) {
    const all = (db.prepare("SELECT id FROM branches WHERE company_id = ?").all(args.companyId) as Array<{ id: number }>).map((b) => b.id);
    const sel = args.branchIds ? [...new Set(args.branchIds)].filter((id) => all.includes(id)).sort((a, b) => a - b) : null;
    const stored = sel && sel.length > 0 && sel.length < all.length ? JSON.stringify(sel) : null;   // everything selected = the original all-branches mode
    db.prepare(`
      INSERT INTO svc_shared_pool (company_id, year_month, enabled_by_user_id, enabled_at, branch_ids)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(company_id, year_month) DO UPDATE SET
        enabled_by_user_id = excluded.enabled_by_user_id, enabled_at = excluded.enabled_at, branch_ids = excluded.branch_ids
    `).run(args.companyId, args.yearMonth, args.userId, new Date().toISOString(), stored);
  } else {
    db.prepare("DELETE FROM svc_shared_pool WHERE company_id = ? AND year_month = ?")
      .run(args.companyId, args.yearMonth);
  }
}

// ── Per-branch SVC context (worked minutes + eligibility) ─────────────────
// The pool-INDEPENDENT half of a branch's monthly SVC: who is SVC-eligible here
// (members + mid-day transfer visitors), how many CLAMPED minutes each worked per
// day, their lateness, resignation-forfeit and food-clawback inputs. This mirrors
// steps 2–8 of computeMonthlySvcSummary — reusing the SAME minute helpers
// (buildScheduledByUser / computeSvcClampedMinutesByDay / netScheduledMinutes /
// computeFoodClawbacks) so the clamping is identical — and returns the
// intermediates. The company shared-pool mode ("รวมกอง") layers a POOLED daily
// amount across every branch on top of these (owner 2026-08-18).
//
// IMPORTANT: the branch page (computeMonthlySvcSummary) is untouched and remains
// the source of truth for a single branch. This context is used ONLY by the
// company shared-pool view, where the distribution is INTENTIONALLY different
// (one pool split across all branches). Keep the minute logic below in sync with
// computeMonthlySvcSummary if that engine's clamping rules change.
type BranchSvcContext = {
  totalCollected: number;
  amountByDate: Map<string, number>;
  staff: StaffMeta[];
  memberIds: Set<number>;
  visitorIds: Set<number>;
  workedByDay: Map<string, Map<number, number>>;      // clamped + capped + exec-credit
  otUserDates: Set<string>;                           // "uid:date" with approved OT (skip 480 cap)
  redeemedFood: Array<{ uid: number; d: string; credit: number }>;  // confirmed meals w/ credit
  lateByUser: Map<number, { lateMinutes: number; anyComputable: boolean }>;
  rosterScheduledByUser: Map<number, number>;         // real roster minutes (0 if none)
  forfeitedFromResign: Set<number>;
  linkedFromBy: Map<number, { branchId: number; branchName: string }>;   // people whose hours at another company's branch count here (owner 2026-12-01)
};

function computeBranchSvcContext(branchId: number, yearMonth: string): BranchSvcContext {
  const db = getDb();
  const start = `${yearMonth}-01`;
  const end = `${yearMonth}-31`;
  const [yyyy, mm] = yearMonth.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(yyyy, mm, 0)).getUTCDate();
  const monthStartIso = new Date(`${start}T00:00:00+07:00`).toISOString();
  const monthEndIso = new Date(`${yearMonth}-${String(daysInMonth).padStart(2, "0")}T23:59:59+07:00`).toISOString();

  // 1. Daily SVC amounts
  const dailyRows = db.prepare(`
    SELECT date, amount_baht FROM daily_service_charge
    WHERE branch_id = ? AND date >= ? AND date <= ?
  `).all(branchId, start, end) as Array<{ date: string; amount_baht: number }>;
  const amountByDate = new Map<string, number>();
  for (const r of dailyRows) amountByDate.set(r.date, r.amount_baht);
  const totalCollected = dailyRows.reduce((s, r) => s + r.amount_baht, 0);

  // 2. Branch roster (members) — same eligibility filters as computeMonthlySvcSummary.
  const staff = db.prepare(`
    SELECT u.id AS userId, u.display_name AS displayName,
           u.employment_type AS employmentType,
           u.shift_start_time AS shiftStartTime,
           u.weekly_off_days AS weeklyOffDays,
           COALESCE(u.track_attendance, 1) AS trackAttendance,
           u.salary_tax_mode AS taxMode,
           u.sso_start_month AS ssoStartMonth,
           u.title_prefix AS titlePrefix,
           u.employee_code AS employeeCode,
           u.hire_date AS hireDate,
           u.group_insurance_start_month AS groupInsuranceStartMonth
    FROM users u
    JOIN user_branches ub ON ub.user_id = u.id
    WHERE ub.branch_id = ? AND ${SVC_ELIGIBLE_WHERE}
    ORDER BY (u.employee_code IS NULL), u.employee_code COLLATE NOCASE ASC
  `).all(branchId, start, end) as StaffMeta[];

  // 2b. Mid-day transfer visitors — clocked here but members elsewhere.
  const memberIds = new Set(staff.map((s) => s.userId));
  const visitorIds = new Set<number>();
  const visitorRows = db.prepare(`
    SELECT u.id AS userId, u.display_name AS displayName,
           u.employment_type AS employmentType,
           u.shift_start_time AS shiftStartTime,
           u.weekly_off_days AS weeklyOffDays,
           COALESCE(u.track_attendance, 1) AS trackAttendance,
           u.salary_tax_mode AS taxMode,
           u.sso_start_month AS ssoStartMonth,
           u.title_prefix AS titlePrefix,
           u.employee_code AS employeeCode,
           u.hire_date AS hireDate,
           u.group_insurance_start_month AS groupInsuranceStartMonth
    FROM users u
    WHERE ${SVC_ELIGIBLE_WHERE}
      AND u.id IN (
        SELECT DISTINCT user_id FROM time_entries
        WHERE branch_id = ? AND ts >= ? AND ts <= ?
      )
  `).all(start, end, branchId, monthStartIso, monthEndIso) as StaffMeta[];
  for (const v of visitorRows) {
    if (memberIds.has(v.userId)) continue;
    visitorIds.add(v.userId);
    staff.push(v);
  }
  // 2c. Cross-company links (owner 2026-12-01) — same as computeMonthlySvcSummary.
  const linkInto = linkSpansIntoBranch(branchId, yearMonth);
  const linkOut = linkSpansOutOfBranch(branchId, yearMonth);
  const linkedFromBy = new Map<number, { branchId: number; branchName: string }>();
  for (const sp of linkInto) if (!linkedFromBy.has(sp.userId)) linkedFromBy.set(sp.userId, { branchId: sp.sourceBranchId, branchName: sp.sourceBranchName });
  for (const m of linkedStaffMeta(linkInto, start, end)) {
    if (!staff.some((x) => x.userId === m.userId)) staff.push(m);
    visitorIds.delete(m.userId);
  }
  // Accrual-month tax mode (owner 2026-09-03) — see computeMonthlySvcSummary.
  for (const s of staff) s.taxMode = svcEffectiveTaxMode(s.taxMode, s.ssoStartMonth, yearMonth);

  // 3. Time entries + roster windows + OT + break settings.
  const entries = entriesWithLinks(db.prepare(`
    SELECT user_id, ts, type FROM time_entries
    WHERE branch_id = ? AND ts >= ? AND ts <= ?
  `).all(branchId, monthStartIso, monthEndIso) as
    Array<{ user_id: number; ts: string; type: "in" | "out" }>, linkInto, linkOut);
  const scheduledByUser = buildScheduledByUser(branchId, start, end, { into: linkInto, out: linkOut });
  const otByUser = new Map<number, Map<string, string>>();
  for (const r of db.prepare(`
    SELECT user_id, work_date, requested_until FROM ot_requests
    WHERE status = 'approved' AND work_date >= ? AND work_date <= ?
  `).all(start, end) as Array<{ user_id: number; work_date: string; requested_until: string }>) {
    let m = otByUser.get(r.user_id);
    if (!m) { m = new Map(); otByUser.set(r.user_id, m); }
    m.set(r.work_date, r.requested_until);
  }
  const brk = (db.prepare(`
    SELECT break_threshold_minutes, break_deduction_minutes,
           long_shift_threshold_minutes, long_shift_break_minutes
    FROM payroll_settings LIMIT 1
  `).get() as BreakSettings | undefined) ?? {
    break_threshold_minutes: 300, break_deduction_minutes: 30,
    long_shift_threshold_minutes: 480, long_shift_break_minutes: 60
  };

  // 4. Clamped worked minutes per (date, user) — same gates as the branch engine.
  const excludeAbnormal = yearMonth >= SVC_SYSTEM_START_MONTH;
  const excludeNoSchedule = yearMonth >= "2026-07";
  const capNormalMinutes = yearMonth >= "2026-07";
  const excludedByUser = new Map<number, Array<{ date: string; reason: string }>>();
  const rosteredSomewhere = new Set<string>();
  {
    const ids = staff.map((s) => s.userId);
    if (ids.length > 0) {
      const ph = ids.map(() => "?").join(",");
      for (const r of db.prepare(`
        SELECT DISTINCT ra.user_id AS uid, ra.assignment_date AS d
        FROM roster_assignments ra
        JOIN shift_codes sc ON sc.id = ra.shift_code_id
        WHERE sc.kind = 'work' AND ra.assignment_date >= ? AND ra.assignment_date <= ?
          AND ra.user_id IN (${ph})
      `).all(start, end, ...ids) as Array<{ uid: number; d: string }>) {
        rosteredSomewhere.add(`${r.uid}:${r.d}`);
      }
    }
  }
  const ftUserIds = new Set<number>(
    staff.filter((s) => s.employmentType === "ft").map((s) => s.userId)
  );
  const workedByDay = computeSvcClampedMinutesByDay(
    entries, scheduledByUser, otByUser, brk, excludeAbnormal, excludeNoSchedule,
    rosteredSomewhere, ftUserIds, excludedByUser
  );
  // 4b. Execs (track_attendance=0) accrue from the roster.
  for (const s of staff) {
    if (s.trackAttendance !== 0) continue;
    const byDate = scheduledByUser.get(s.userId);
    if (!byDate) continue;
    for (const [d, windows] of byDate) {
      const net = windows.reduce((sum, w) => sum + netScheduledMinutes(w), 0);
      if (net <= 0) continue;
      let dayMap = workedByDay.get(d);
      if (!dayMap) { dayMap = new Map<number, number>(); workedByDay.set(d, dayMap); }
      dayMap.set(s.userId, Math.round(net));
    }
  }
  // 4c. Cap a normal day at 480 (OT excepted).
  if (capNormalMinutes) {
    for (const [d, dayMap] of workedByDay) {
      for (const [userId, mins] of dayMap) {
        if (mins > SVC_MAX_NORMAL_MINUTES && !otByUser.get(userId)?.has(d)) {
          dayMap.set(userId, SVC_MAX_NORMAL_MINUTES);
        }
      }
    }
  }

  // 4d. Days each user had approved OT here (skip the 480 cap on a combined day).
  const otUserDates = new Set<string>();
  for (const [uid, dates] of otByUser) for (const d of dates.keys()) otUserDates.add(`${uid}:${d}`);

  // 5. Food-credit redemptions at this branch (raw — the clawback decision is made
  //    at the company level so a mid-day-transfer full day isn't wrongly clawed).
  const redeemedFood = db.prepare(`
    SELECT user_id AS uid, order_date AS d, credits AS credit
      FROM mealpass_orders
     WHERE kind = 'meal' AND status = 'confirmed' AND branch_id = ?
       AND order_date >= ? AND order_date <= ?
       AND credits > 0
  `).all(branchId, start, end) as Array<{ uid: number; d: string; credit: number }>;

  // 6. Lateness per user (for the >20% forfeiture at company roll-up). Visitors'
  //    punches here are transfer-ins, not their own shift — skip (judged at home).
  const inEntries = entries.filter((e) => e.type === "in");
  const insByUser = new Map<number, Array<{ ts: string }>>();
  for (const e of inEntries) {
    if (!insByUser.has(e.user_id)) insByUser.set(e.user_id, []);
    insByUser.get(e.user_id)!.push({ ts: e.ts });
  }
  const userIds = staff.map((s) => s.userId);
  const rosterScheduledByUser = scheduledMinutesByUserForMonth(branchId, yearMonth, userIds);
  for (const [uid, from] of linkedFromBy) rosterScheduledByUser.set(uid, scheduledMinutesByUserForMonth(from.branchId, yearMonth, [uid]).get(uid) ?? 0);
  const excusedByUser = approvedExcusedDatesForMonth(db, yearMonth);
  const lateByUser = new Map<number, { lateMinutes: number; anyComputable: boolean }>();
  for (const s of staff) {
    const isVisitor = visitorIds.has(s.userId);
    const rosterShiftByDate = shiftStartByDateForUserMonth(linkedFromBy.get(s.userId)?.branchId ?? branchId, s.userId, yearMonth);
    let lateMinutes = 0;
    let anyComputable = false;
    for (const ev of (isVisitor ? [] : (insByUser.get(s.userId) ?? []))) {
      const bkk = new Date(new Date(ev.ts).getTime() + 7 * 60 * 60 * 1000);
      const dateBkk = bkk.toISOString().slice(0, 10);
      const effStart = rosterShiftByDate.get(dateBkk) ?? s.shiftStartTime;
      if (!effStart) continue;
      anyComputable = true;
      const startMin = hhmmToMin(effStart);
      if (startMin == null) continue;
      // อนุโลมการมาสายแล้ว (owner 2026-09-05) — วันนี้ไม่นับในเกณฑ์ 20%.
      if (excusedByUser.get(s.userId)?.has(dateBkk)) continue;
      const actualMin = bkk.getUTCHours() * 60 + bkk.getUTCMinutes();
      const diff = actualMin - startMin;
      if (diff > LATE_GRACE_MINUTES) lateMinutes += diff;
    }
    lateByUser.set(s.userId, { lateMinutes, anyComputable });
  }

  // 7. Resignation forfeits (company-wide query — same for every branch). Matched
  //    by the FINAL working month (proposed_last_day), so SVC is withheld only in
  //    the incomplete last month, not any earlier fully-worked month (owner 2026-09-20).
  const forfeitedFromResign = resignationForfeitUserIds(db, start, end);

  return {
    totalCollected, amountByDate, staff, memberIds, visitorIds, workedByDay,
    otUserDates, redeemedFood, lateByUser, rosterScheduledByUser, forfeitedFromResign, linkedFromBy
  };
}

/** Final per-user arithmetic shared by both company modes (owner 2026-08-18):
 *  forfeiture (late >20% OR resignation), food clawback, WHT, group insurance.
 *  Pool-DEPENDENT inputs (gross / byBranch / breakdown) are computed by the
 *  caller; the pool-independent late/schedule/resign/clawback/meta come from the
 *  branch contexts. skipGroupInsurance is set for a person who is a member of NO
 *  branch in this company (a cross-company visitor — their ฿350 is taken at home). */
function rollupCompanyRow(input: {
  userId: number; displayName: string; employmentType: string | null;
  byBranch: CompanySvcBranchShare[]; breakdown: CompanySvcRow["dailyBreakdown"];
  grossRaw: number; lateMinutes: number; anyComputable: boolean;
  realScheduledMinutes: number; fallbackScheduled: number;
  resignForfeit: boolean; rawFoodClawback: number;
  taxMode: "sso" | "wht"; giStartMonth: string | null; skipGroupInsurance: boolean;
  exempted: boolean;   // executive override — waive the automatic forfeiture (owner 2026-08-20)
  /** Attendance criteria for this person (owner 2026-10-07); null = the old late-minutes rule applies (months before SVC_ATTENDANCE_START_MONTH). */
  attendance: SvcAttendance | null;
  otherDeductionItems: SvcDeductionItem[];   // ad-hoc deductions (drinks etc.), before WHT
  yearMonth: string; whtRate: number;
}): CompanySvcRow {
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const grossBeforePenalty = round2(input.grossRaw);
  const scheduledMinutes = input.realScheduledMinutes > 0 ? input.realScheduledMinutes : input.fallbackScheduled;
  const lateRatio = scheduledMinutes > 0 ? input.lateMinutes / scheduledMinutes : 0;
  const lateForfeit = input.attendance == null && input.anyComputable && lateRatio > SC_INELIGIBILITY_THRESHOLD;
  const pen = decideSvcPenalty({
    attendance: input.attendance, lateForfeit, resignForfeit: input.resignForfeit, exempted: input.exempted
  });
  const { forfeited, exempted } = pen;
  const wouldReason = pen.reason;
  // 21–50% tier: only half of the accrual is paid out; the rest goes to the company pool.
  const gross = pen.halved ? round2(grossBeforePenalty * 0.5) : grossBeforePenalty;
  const penaltyAmount = pen.halved ? round2(grossBeforePenalty - gross) : 0;
  const byBranch = pen.halved && grossBeforePenalty > 0
    ? (() => {
        let running = 0;
        return input.byBranch.map((b, i) => {
          const scaled = i === input.byBranch.length - 1 ? round2(gross - running) : round2(b.grossAllocation * (gross / grossBeforePenalty));
          running = round2(running + scaled);
          return { ...b, grossAllocation: scaled };
        });
      })()
    : input.byBranch;
  const foodClawback = forfeited ? 0 : Math.min(round2(input.rawFoodClawback), gross);
  const afterFood = round2(gross - foodClawback);
  const rawOther = round2(input.otherDeductionItems.reduce((s, x) => s + x.amount, 0));
  const otherDeductions = forfeited ? 0 : Math.min(rawOther, Math.max(0, afterFood));
  const afterOther = round2(afterFood - otherDeductions);
  // Deduction order (owner 2026-08-20): food → other → group insurance → THEN tax.
  // GI is 0 when forfeited or for a cross-company visitor; the start month is a
  // PAYOUT round (compared against this accrual month's payout month).
  const groupInsurance = (input.skipGroupInsurance || forfeited) ? 0 : groupInsuranceDeduction({
    employmentType: input.employmentType,
    startMonth: input.giStartMonth,
    yearMonth: computePayoutDate(input.yearMonth).slice(0, 7),
    availablePayout: afterOther
  });
  // Pre-GI, pre-tax (kept so payslip/summary consumers subtract GI separately).
  const netAllocation = forfeited ? 0 : afterOther;
  const whtAmount = input.taxMode === "wht" ? round2(Math.max(0, round2(netAllocation - groupInsurance)) * input.whtRate) : 0;
  const netPayout = round2(netAllocation - groupInsurance - whtAmount);
  return {
    userId: input.userId, displayName: input.displayName, employmentType: input.employmentType,
    byBranch,
    grossAllocation: gross, lateMinutes: input.lateMinutes, scheduledMinutes, lateRatio,
    forfeited,
    forfeitReason: forfeited ? wouldReason : null,
    exempted,
    exemptReason: pen.exemptReason,
    halved: pen.halved, penaltyAmount, grossBeforePenalty, attendance: input.attendance,
    foodClawback,
    otherDeductions,
    otherDeductionItems: input.otherDeductionItems,
    netAllocation, taxMode: input.taxMode, whtAmount, groupInsurance, netPayout,
    dailyBreakdown: input.breakdown.slice().sort((x, y) => x.date.localeCompare(y.date))
  };
}

/** Fill each row's dayLedger: one entry per calendar day (owner 2026-08-20). A day
 *  with a share carries it; an empty day carries 0 + a remark explaining why —
 *  ยังไม่เริ่มงาน (before hire), วันลา (approved leave), วันหยุด (not rostered), or
 *  ไม่มียอด (rostered but earned nothing). Roster/leave are read across the company's
 *  branches. Mutates rows in place. */
function attachDayLedgers(rows: CompanySvcRow[], branchIds: number[], yearMonth: string): void {
  if (rows.length === 0) return;
  const db = getDb();
  const ids = rows.map((r) => r.userId);
  const ph = ids.map(() => "?").join(",");
  const start = `${yearMonth}-01`;
  const end = `${yearMonth}-31`;
  const [yy, mm] = yearMonth.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(yy, mm, 0)).getUTCDate();

  const hire = new Map<number, string | null>();
  for (const r of db.prepare(`SELECT id, hire_date AS h FROM users WHERE id IN (${ph})`)
    .all(...ids) as Array<{ id: number; h: string | null }>) hire.set(r.id, r.h);

  const workByUser = new Map<number, Set<string>>();
  const bClause = branchIds.length ? `AND ra.branch_id IN (${branchIds.map(() => "?").join(",")})` : "";
  for (const r of db.prepare(`
    SELECT DISTINCT ra.user_id AS uid, ra.assignment_date AS d
    FROM roster_assignments ra JOIN shift_codes sc ON sc.id = ra.shift_code_id
    WHERE sc.kind = 'work' AND ra.assignment_date >= ? AND ra.assignment_date <= ?
      AND ra.user_id IN (${ph}) ${bClause}
  `).all(start, end, ...ids, ...branchIds) as Array<{ uid: number; d: string }>) {
    let s = workByUser.get(r.uid); if (!s) { s = new Set(); workByUser.set(r.uid, s); } s.add(r.d);
  }

  // Linked people (owner 2026-12-01): their working days are rostered at the source branch.
  for (const row of rows) {
    if (!row.linkedFrom) continue;
    for (const r of db.prepare(`
      SELECT DISTINCT ra.assignment_date AS d
      FROM roster_assignments ra JOIN shift_codes sc ON sc.id = ra.shift_code_id
      WHERE sc.kind = 'work' AND ra.assignment_date >= ? AND ra.assignment_date <= ?
        AND ra.user_id = ? AND ra.branch_id = ?
    `).all(start, end, row.userId, row.linkedFrom.branchId) as Array<{ d: string }>) {
      let s = workByUser.get(row.userId); if (!s) { s = new Set(); workByUser.set(row.userId, s); } s.add(r.d);
    }
  }

  const leaveByUser = new Map<number, Set<string>>();
  for (const r of db.prepare(`
    SELECT user_id AS uid, date_from AS df, date_to AS dt
    FROM leave_requests WHERE status = 'approved' AND user_id IN (${ph})
      AND date_to >= ? AND date_from <= ?
  `).all(...ids, start, end) as Array<{ uid: number; df: string; dt: string }>) {
    let s = leaveByUser.get(r.uid); if (!s) { s = new Set(); leaveByUser.set(r.uid, s); }
    const df = r.df.slice(0, 10), dt = r.dt.slice(0, 10);
    for (let d = 1; d <= daysInMonth; d++) {
      const date = `${yearMonth}-${String(d).padStart(2, "0")}`;
      if (date >= df && date <= dt) s.add(date);
    }
  }

  for (const row of rows) {
    const shareByDate = new Map<string, number>();
    for (const b of row.dailyBreakdown) shareByDate.set(b.date, (shareByDate.get(b.date) ?? 0) + b.share);
    const hd = hire.get(row.userId) ?? null;
    const work = workByUser.get(row.userId) ?? new Set<string>();
    const leave = leaveByUser.get(row.userId) ?? new Set<string>();
    const ledger: NonNullable<CompanySvcRow["dayLedger"]> = [];
    for (let d = 1; d <= daysInMonth; d++) {
      const date = `${yearMonth}-${String(d).padStart(2, "0")}`;
      const share = shareByDate.get(date) ?? 0;
      let remark = "";
      if (share <= 0) {
        remark = hd && date < hd.slice(0, 10) ? "ยังไม่เริ่มงาน"
          : leave.has(date) ? "วันลา"
          : !work.has(date) ? "วันหยุด"
          : "ไม่มียอด";
      }
      ledger.push({ date, share, remark });
    }
    row.dayLedger = ledger;
  }
}

/** "รวมกอง" shared-pool company summary (owner 2026-08-18). Each DAY, every branch's
 *  SVC amount is POOLED and the 60% staff share is split across everyone who worked
 *  at ANY branch that day, weighted by their clamped worked minutes (ตามชั่วโมง
 *  ทำงานจริง). A worker at a branch that entered no SVC (e.g. a new HYPO) still gets
 *  a share of the pooled amount. Each person's share is attributed to the branch(es)
 *  they actually worked at ("ได้จากสาขาไหนเท่าไหร่"). Roll-up (forfeit / clawback /
 *  WHT / group insurance) is judged ONCE at company level. */
export function computeCompanySvcSummaryShared(companyId: number, yearMonth: string): CompanySvcSummary {
  const db = getDb();
  const branches = db.prepare(
    "SELECT id, name FROM branches WHERE company_id = ? ORDER BY display_order, name"
  ).all(companyId) as Array<{ id: number; name: string }>;
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const whtRate = (db.prepare("SELECT wht_rate FROM payroll_settings LIMIT 1")
    .get() as { wht_rate: number } | undefined)?.wht_rate ?? 0.03;

  const contexts = branches.map((b) => ({ branch: b, ctx: computeBranchSvcContext(b.id, yearMonth) }));
  const branchNameById = new Map(branches.map((b) => [b.id, b.name]));
  // Only the selected branches pool with each other (owner 2026-12-01); the others keep their own pool (placed workers only, no orphan floating).
  const poolIds = sharedPoolBranchIds(companyId, yearMonth);
  const inPool = (branchId: number) => poolIds == null || poolIds.includes(branchId);

  // Company roster + membership (member of ANY branch → not a cross-company visitor).
  const memberIdsCompany = new Set<number>();
  const metaByUser = new Map<number, StaffMeta>();
  for (const { ctx } of contexts) {
    for (const id of ctx.memberIds) memberIdsCompany.add(id);
    for (const s of ctx.staff) if (!metaByUser.has(s.userId)) metaByUser.set(s.userId, s);
  }

  // Union of every day that either has a pooled amount OR someone worked.
  const allDates = new Set<string>();
  for (const { ctx } of contexts) {
    for (const d of ctx.amountByDate.keys()) allDates.add(d);
    for (const d of ctx.workedByDay.keys()) allDates.add(d);
  }

  type Acc = {
    byBranch: Map<number, CompanySvcBranchShare>;
    gross: number;
    breakdown: CompanySvcRow["dailyBreakdown"];
  };
  const accByUser = new Map<number, Acc>();
  const ensureAcc = (uid: number): Acc => {
    let a = accByUser.get(uid);
    if (!a) { a = { byBranch: new Map(), gross: 0, breakdown: [] }; accByUser.set(uid, a); }
    return a;
  };

  // A person's approved-OT lets a combined day exceed the 480-min cap.
  const hasOt = (userId: number, date: string) =>
    contexts.some(({ ctx }) => ctx.otUserDates.has(`${userId}:${date}`));

  // Combined clamped minutes per (date, user) across all branches — the basis for
  // the company-level food-clawback so a full 8h split across two branches
  // (240+240) is NOT wrongly clawed (owner 2026-08-18). Per-branch minutes are
  // already 480-capped in each context, so the sum reflects real worked time.
  const combinedWorkedByDay = new Map<string, Map<number, number>>();
  for (const { ctx } of contexts) {
    for (const [date, dayMap] of ctx.workedByDay) {
      let m = combinedWorkedByDay.get(date);
      if (!m) { m = new Map(); combinedWorkedByDay.set(date, m); }
      for (const [uid, mins] of dayMap) m.set(uid, (m.get(uid) ?? 0) + mins);
    }
  }

  // Attribute one share to a user at a branch (accumulate gross + byBranch + a
  // "วิธีคำนวณ" breakdown row).
  const addShare = (
    userId: number, branchId: number, share: number, minutes: number,
    bd: { date: string; dayAmount: number; staffPool: number; userMinutes: number; totalMinutes: number; staffCount: number }
  ) => {
    if (share <= 0) return;
    const a = ensureAcc(userId);
    a.gross += share;
    const bn = branchNameById.get(branchId) ?? "";
    let bb = a.byBranch.get(branchId);
    if (!bb) { bb = { branchId, branchName: bn, grossAllocation: 0, daysWorked: 0, minutesWorked: 0 }; a.byBranch.set(branchId, bb); }
    bb.grossAllocation += share;
    bb.daysWorked += 1;
    bb.minutesWorked += minutes;
    a.breakdown.push({ date: bd.date, branchId, branchName: bn, dayAmount: bd.dayAmount, staffPool: bd.staffPool, userMinutes: minutes, totalMinutes: bd.totalMinutes, staffCount: bd.staffCount, share });
  };

  // Staff-pool ฿ that couldn't be paid to anyone (an amount recorded on a day no
  // eligible worker was present) — retained by the company so the books reconcile.
  let undistributedStaff = 0;

  const ensureBB = (a: Acc, branchId: number): CompanySvcBranchShare => {
    let bb = a.byBranch.get(branchId);
    if (!bb) { bb = { branchId, branchName: branchNameById.get(branchId) ?? "", grossAllocation: 0, daysWorked: 0, minutesWorked: 0 }; a.byBranch.set(branchId, bb); }
    return bb;
  };

  for (const date of allDates) {
    // Amounts entered per branch this day.
    const amountByBranch = new Map<number, number>();
    for (const { branch, ctx } of contexts) {
      const a = ctx.amountByDate.get(date) ?? 0;
      if (a > 0) amountByBranch.set(branch.id, a);
    }
    const pooled = [...amountByBranch.values()].reduce((s, a) => s + a, 0);
    if (pooled <= 0) continue;

    // Everyone who worked any branch that day, with 480-cap on their COMBINED day
    // (OT-exempt), scaled proportionally so the per-branch split stays intact.
    const rawUnits: Array<{ userId: number; branchId: number; minutes: number }> = [];
    const combinedByUser = new Map<number, number>();
    for (const { branch, ctx } of contexts) {
      const dayMap = ctx.workedByDay.get(date);
      if (!dayMap) continue;
      for (const [userId, mins] of dayMap) {
        if (mins <= 0) continue;
        if (!memberIdsCompany.has(userId) && !ctx.visitorIds.has(userId) && !ctx.linkedFromBy.has(userId)) continue;
        rawUnits.push({ userId, branchId: branch.id, minutes: mins });
        combinedByUser.set(userId, (combinedByUser.get(userId) ?? 0) + mins);
      }
    }
    const scaleByUser = new Map<number, number>();
    for (const [userId, combined] of combinedByUser) {
      scaleByUser.set(userId,
        combined > SVC_MAX_NORMAL_MINUTES && !hasOt(userId, date)
          ? SVC_MAX_NORMAL_MINUTES / combined : 1);
    }
    const units = rawUnits.map((u) => ({ ...u, minutes: u.minutes * (scaleByUser.get(u.userId) ?? 1) }));

    // Classify each unit (owner 2026-08-20):
    //  • "placed" — worked a branch that HAS an amount → shares ONLY that branch's
    //    pool (a NAMA worker never touches HYPO's money). Cross-company visitors at
    //    an amount branch are placed too (they get that branch's share).
    //  • "orphan" — a COMPANY MEMBER sent to a branch with NO amount that day → they
    //    still deserve a share, so they're folded into the amount branches. A
    //    cross-company visitor at a no-amount branch is dropped (only their branch).
    const placedByBranch = new Map<number, Array<{ userId: number; branchId: number; minutes: number }>>();
    const orphanUnits: Array<{ userId: number; branchId: number; minutes: number }> = [];
    for (const u of units) {
      if (amountByBranch.has(u.branchId)) {
        let arr = placedByBranch.get(u.branchId);
        if (!arr) { arr = []; placedByBranch.set(u.branchId, arr); }
        arr.push(u);
      } else if (memberIdsCompany.has(u.userId) && inPool(u.branchId)) {
        orphanUnits.push(u);
      }
    }
    const orphanMinTotal = orphanUnits.reduce((s, u) => s + u.minutes, 0);

    // Each amount branch's divisor = its own workers' minutes + ALL orphan minutes
    // (orphans "float" across every amount branch that HAD workers). A branch with
    // an amount but ZERO workers keeps divisor 0 → its pool is company-retained,
    // NOT redirected to an unrelated orphan who never worked there (consistent
    // whether or not an orphan happens to exist that day).
    const branchCalc = [...amountByBranch].map(([branchId, amount]) => {
      const placed = placedByBranch.get(branchId) ?? [];
      const placedMin = placed.reduce((s, u) => s + u.minutes, 0);
      // จำนวนพนักงานที่หารกองนี้ (ตัวหาร): คนประจำสาขา + คนข้ามสาขา (orphan) ที่มา
      // ร่วมหารด้วยเมื่อวันนั้นมีนาทีทำงานจริง.
      const orphanShare = inPool(branchId) ? orphanMinTotal : 0;   // a branch outside the pool takes no floating members
      const headcount = placedMin > 0 ? placed.length + (orphanShare > 0 ? orphanUnits.length : 0) : 0;
      return {
        branchId, amount, placed, staffPoolB: amount * SVC_STAFF_SHARE_RATIO,
        divisor: placedMin > 0 ? placedMin + orphanShare : 0,
        headcount
      };
    });

    // Placed workers draw ONLY from their own branch's pool.
    for (const bc of branchCalc) {
      if (bc.divisor <= 0) { undistributedStaff += bc.staffPoolB; continue; }
      for (const u of bc.placed) {
        const share = bc.staffPoolB * (u.minutes / bc.divisor);
        addShare(u.userId, bc.branchId, share, u.minutes,
          { date, dayAmount: bc.amount, staffPool: bc.staffPoolB, totalMinutes: bc.divisor, userMinutes: u.minutes, staffCount: bc.headcount });
      }
    }

    // Orphan members draw a slice from EVERY amount branch (their own branch had
    // none), attributed to the branch they physically worked at — one breakdown row
    // per source pool for transparency, but the branch day/minutes bumped once.
    for (const u of orphanUnits) {
      const a = ensureAcc(u.userId);
      let total = 0;
      for (const bc of branchCalc) {
        if (bc.divisor <= 0 || !inPool(bc.branchId)) continue;
        const s = bc.staffPoolB * (u.minutes / bc.divisor);
        if (s <= 0) continue;
        total += s;
        a.breakdown.push({
          date, branchId: u.branchId,
          branchName: `${branchNameById.get(u.branchId) ?? ""} · จากกอง ${branchNameById.get(bc.branchId) ?? ""}`,
          dayAmount: bc.amount, staffPool: bc.staffPoolB, userMinutes: u.minutes, totalMinutes: bc.divisor, staffCount: bc.headcount, share: s
        });
      }
      if (total <= 0) continue;
      a.gross += total;
      const bb = ensureBB(a, u.branchId);
      bb.grossAllocation += total;
      bb.daysWorked += 1;
      bb.minutesWorked += u.minutes;
    }
  }

  // Company-level food-credit clawback (owner 2026-08-18): judged against the
  // COMBINED daily minutes above, so a mid-day transfer that adds up to a full
  // shift is not clawed. Early-leave approvals are company-wide per month.
  const earlyLeaveKeys = approvedEarlyLeaveKeys(db, yearMonth);
  const allRedeemedFood = contexts.flatMap(({ ctx }) => ctx.redeemedFood);
  const staffIdsCompany = new Set([...metaByUser.keys()]);
  const clawbackByUser = computeFoodClawbacks(
    allRedeemedFood, combinedWorkedByDay, earlyLeaveKeys, (uid) => staffIdsCompany.has(uid)
  );

  const [yyyy, mm] = yearMonth.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(yyyy, mm, 0)).getUTCDate();
  const fallbackScheduled = daysInMonth * 8 * 60;

  const exemptedSet = listSvcForfeitExemptions(yearMonth);
  const deductionsByUser = listSvcDeductionsByUser(yearMonth);
  const linkedBy = new Map<number, { branchId: number; branchName: string }>();
  for (const { ctx } of contexts) for (const [uid, f] of ctx.linkedFromBy) if (!linkedBy.has(uid)) linkedBy.set(uid, f);
  const attendanceByUser = svcAttendanceApplies(yearMonth)
    ? computeSvcAttendance({ branchIds: branches.map((b) => b.id), yearMonth, userIds: [...accByUser.keys()].filter((u) => !linkedBy.has(u)) })
    : new Map<number, SvcAttendance>();
  if (svcAttendanceApplies(yearMonth)) {
    const bySrc = new Map<number, number[]>();
    for (const [uid, f] of linkedBy) if (accByUser.has(uid)) { const l = bySrc.get(f.branchId) ?? []; l.push(uid); bySrc.set(f.branchId, l); }
    for (const [bid, uids] of bySrc) for (const [uid, at] of computeSvcAttendance({ branchIds: [bid], yearMonth, userIds: uids })) attendanceByUser.set(uid, at);
  }
  const rows: CompanySvcRow[] = [...accByUser.keys()].map((userId) => {
    const a = accByUser.get(userId)!;
    const meta = metaByUser.get(userId);
    // Sum pool-independent inputs across the branches this person touched.
    let lateMinutes = 0, anyComputable = false, realScheduled = 0, resignForfeit = false;
    for (const { ctx } of contexts) {
      const lt = ctx.lateByUser.get(userId);
      if (lt) { lateMinutes += lt.lateMinutes; anyComputable = anyComputable || lt.anyComputable; }
      realScheduled += ctx.rosterScheduledByUser.get(userId) ?? 0;
      if (ctx.forfeitedFromResign.has(userId)) resignForfeit = true;
    }
    const rawFoodClawback = (clawbackByUser.get(userId) ?? []).reduce((s, cd) => s + cd.credit, 0);
    return rollupCompanyRow({
      userId,
      displayName: nameWithPrefix(meta?.titlePrefix ?? null, meta?.displayName ?? String(userId)),
      employmentType: meta?.employmentType ?? null,
      byBranch: [...a.byBranch.values()].sort((x, y) => branchOrder(branches, x.branchId) - branchOrder(branches, y.branchId)),
      breakdown: a.breakdown,
      grossRaw: a.gross, lateMinutes, anyComputable,
      realScheduledMinutes: realScheduled, fallbackScheduled,
      resignForfeit, rawFoodClawback,
      taxMode: meta?.taxMode === "wht" ? "wht" : "sso",
      giStartMonth: meta?.groupInsuranceStartMonth ?? null,
      skipGroupInsurance: !memberIdsCompany.has(userId),
      exempted: exemptedSet.has(userId),
      attendance: attendanceByUser.get(userId) ?? null,
      otherDeductionItems: linkedBy.has(userId) ? [] : (deductionsByUser.get(userId) ?? []),
      yearMonth, whtRate
    });
  }).map((r) => (linkedBy.has(r.userId) ? { ...r, linkedFrom: linkedBy.get(r.userId)! } : r))
    .sort((x, y) => y.netPayout - x.netPayout);

  attachDayLedgers(rows, branches.map((b) => b.id), yearMonth);

  const branchTotals = contexts.map(({ branch, ctx }) => ({
    branchId: branch.id, branchName: branch.name, totalCollected: ctx.totalCollected
  }));
  const totalCollected = branchTotals.reduce((s, b) => s + b.totalCollected, 0);
  return {
    companyId, yearMonth, shared: true,
    branches: branchTotals,
    totalCollected,
    staffPoolTotal: round2(totalCollected * SVC_STAFF_SHARE_RATIO),
    companyPoolTotal: round2(
      totalCollected * SVC_COMPANY_SHARE_RATIO
      + rows.reduce((s, r) => s + (r.forfeited ? r.grossAllocation : 0) + (r.penaltyAmount ?? 0), 0)
      + rows.reduce((s, r) => s + r.foodClawback, 0)
      + rows.reduce((s, r) => s + r.otherDeductions, 0)
      + undistributedStaff
    ),
    totalWht: round2(rows.reduce((s, r) => s + r.whtAmount, 0)),
    totalGroupInsurance: round2(rows.reduce((s, r) => s + r.groupInsurance, 0)),
    totalNetPayout: round2(rows.reduce((s, r) => s + r.netPayout, 0)),
    rows,
    payoutDate: computePayoutDate(yearMonth)
  };
}

/** display_order rank of a branch id (for stable byBranch ordering). */
function branchOrder(branches: Array<{ id: number }>, branchId: number): number {
  const i = branches.findIndex((b) => b.id === branchId);
  return i < 0 ? branches.length : i;
}

/** Company-wide SVC summary for a month (owner 2026-08-18). Dispatches to the
 *  "รวมกอง" shared-pool mode when the (company, month) is toggled on; otherwise the
 *  per-branch view (each branch's pool → its own workers, aggregated). Non-shared
 *  mode reuses the tested computeMonthlySvcSummary per branch. */
export function computeCompanySvcSummary(companyId: number, yearMonth: string): CompanySvcSummary {
  if (isSharedSvcMonth(companyId, yearMonth) && !isManualSvcMonth(yearMonth)) {
    return applyGrossOverrides(companyId, yearMonth, computeCompanySvcSummaryShared(companyId, yearMonth));
  }
  const db = getDb();
  const branches = db.prepare(
    "SELECT id, name FROM branches WHERE company_id = ? ORDER BY display_order, name"
  ).all(companyId) as Array<{ id: number; name: string }>;
  // NOTE (owner 2026-08-18): the "รวมกอง SVC ทั้งบริษัท" shared-pool mode
  // (isSharedSvcMonth) is layered on top as a follow-up. This function is the
  // per-branch company view (each branch's pool → its own workers, aggregated).

  const round2 = (n: number) => Math.round(n * 100) / 100;
  const whtRate = (db.prepare("SELECT wht_rate FROM payroll_settings LIMIT 1")
    .get() as { wht_rate: number } | undefined)?.wht_rate ?? 0.03;

  // Per-branch summaries (reuse the tested engine — the hard daily distribution).
  const perBranch = branches.map((b) => ({ branch: b, summary: computeMonthlySvcSummary(b.id, yearMonth) }));

  type Acc = {
    displayName: string; employmentType: string | null;
    byBranch: CompanySvcBranchShare[];
    gross: number; lateMinutes: number; resignForfeit: boolean; foodClawback: number;
    taxMode: "sso" | "wht";
    breakdown: CompanySvcRow["dailyBreakdown"];
  };
  const accByUser = new Map<number, Acc>();
  for (const { branch, summary } of perBranch) {
    for (const r of summary.rows) {
      let a = accByUser.get(r.userId);
      if (!a) {
        a = { displayName: r.displayName, employmentType: r.employmentType,
              byBranch: [], gross: 0, lateMinutes: 0, resignForfeit: false,
              foodClawback: 0, taxMode: r.taxMode, breakdown: [] };
        accByUser.set(r.userId, a);
      }
      a.byBranch.push({ branchId: branch.id, branchName: branch.name,
        grossAllocation: r.grossAllocation, daysWorked: r.daysWorked, minutesWorked: r.totalMinutesWorked });
      a.gross += r.grossAllocation;
      a.lateMinutes += r.lateMinutes;
      if (r.forfeitReason === "resignation") a.resignForfeit = true;
      a.foodClawback += r.foodClawback;
      for (const bd of r.dailyBreakdown) {
        a.breakdown.push({ ...bd, branchId: branch.id, branchName: branch.name });
      }
    }
  }

  // Real roster minutes across all company branches (owner 2026-08-18): sum each
  // branch's rostered minutes so the late-ratio denominator isn't inflated by a
  // per-branch fallback. Fallback (daysInMonth × 8h) applies ONCE, only if the
  // person has no roster anywhere.
  const [yyyy, mm] = yearMonth.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(yyyy, mm, 0)).getUTCDate();
  const fallbackScheduled = daysInMonth * 8 * 60;
  const userIds = [...accByUser.keys()];
  const linkedBy = new Map<number, { branchId: number; branchName: string }>();
  for (const { summary } of perBranch) for (const r of summary.rows) if (r.linkedFrom && !linkedBy.has(r.userId)) linkedBy.set(r.userId, r.linkedFrom);
  const rosterMinByUser = new Map<number, number>();
  for (const b of branches) {
    const m = scheduledMinutesByUserForMonth(b.id, yearMonth, userIds);
    for (const [uid, mins] of m) rosterMinByUser.set(uid, (rosterMinByUser.get(uid) ?? 0) + mins);
  }
  for (const [uid, f] of linkedBy) rosterMinByUser.set(uid, scheduledMinutesByUserForMonth(f.branchId, yearMonth, [uid]).get(uid) ?? 0);
  // Meta for the single group-insurance recompute + company membership. A person
  // who is a member of NO branch in this company (a cross-company visitor whose
  // punches only appear as transfer-ins) must NOT have the ฿350 GI withheld here —
  // it is taken once at their home company (owner 2026-08-02, mirrored to the
  // company view 2026-08-18).
  const metaByUser = new Map<number, { startMonth: string | null }>();
  const companyMemberIds = new Set<number>();
  if (userIds.length > 0) {
    const ph = userIds.map(() => "?").join(",");
    for (const r of db.prepare(
      `SELECT id, group_insurance_start_month AS sm FROM users WHERE id IN (${ph})`
    ).all(...userIds) as Array<{ id: number; sm: string | null }>) {
      metaByUser.set(r.id, { startMonth: r.sm });
    }
    for (const r of db.prepare(
      `SELECT DISTINCT ub.user_id AS uid FROM user_branches ub
        JOIN branches b ON b.id = ub.branch_id
       WHERE b.company_id = ? AND ub.user_id IN (${ph})`
    ).all(companyId, ...userIds) as Array<{ uid: number }>) {
      companyMemberIds.add(r.uid);
    }
  }

  const exemptedSet = listSvcForfeitExemptions(yearMonth);
  const deductionsByUser = listSvcDeductionsByUser(yearMonth);
  const attendanceByUser = svcAttendanceApplies(yearMonth)
    ? computeSvcAttendance({ branchIds: branches.map((b) => b.id), yearMonth, userIds: userIds.filter((u) => !linkedBy.has(u)) })
    : new Map<number, SvcAttendance>();
  if (svcAttendanceApplies(yearMonth)) {
    const bySrc = new Map<number, number[]>();
    for (const [uid, f] of linkedBy) { const l = bySrc.get(f.branchId) ?? []; l.push(uid); bySrc.set(f.branchId, l); }
    for (const [bid, uids] of bySrc) for (const [uid, at] of computeSvcAttendance({ branchIds: [bid], yearMonth, userIds: uids })) attendanceByUser.set(uid, at);
  }
  const rows: CompanySvcRow[] = userIds.map((userId) => {
    const a = accByUser.get(userId)!;
    return rollupCompanyRow({
      userId, displayName: a.displayName, employmentType: a.employmentType,
      byBranch: a.byBranch, breakdown: a.breakdown,
      grossRaw: a.gross, lateMinutes: a.lateMinutes, anyComputable: a.lateMinutes > 0,
      realScheduledMinutes: rosterMinByUser.get(userId) ?? 0, fallbackScheduled,
      resignForfeit: a.resignForfeit, rawFoodClawback: a.foodClawback,
      taxMode: a.taxMode,
      giStartMonth: metaByUser.get(userId)?.startMonth ?? null,
      skipGroupInsurance: !companyMemberIds.has(userId),
      exempted: exemptedSet.has(userId),
      attendance: attendanceByUser.get(userId) ?? null,
      otherDeductionItems: linkedBy.has(userId) ? [] : (deductionsByUser.get(userId) ?? []),
      yearMonth, whtRate
    });
  }).map((r) => (linkedBy.has(r.userId) ? { ...r, linkedFrom: linkedBy.get(r.userId)! } : r))
    .sort((x, y) => y.netPayout - x.netPayout);

  attachDayLedgers(rows, branches.map((b) => b.id), yearMonth);

  const branchTotals = perBranch.map(({ branch, summary }) => ({
    branchId: branch.id, branchName: branch.name, totalCollected: summary.totalCollected
  }));
  const totalCollected = branchTotals.reduce((s, b) => s + b.totalCollected, 0);
  return applyGrossOverrides(companyId, yearMonth, {
    companyId, yearMonth, shared: false,
    branches: branchTotals,
    totalCollected,
    staffPoolTotal: round2(totalCollected * SVC_STAFF_SHARE_RATIO),
    companyPoolTotal: round2(
      totalCollected * SVC_COMPANY_SHARE_RATIO
      + rows.reduce((s, r) => s + (r.forfeited ? r.grossAllocation : 0) + (r.penaltyAmount ?? 0), 0)
      + rows.reduce((s, r) => s + r.foodClawback, 0)
      + rows.reduce((s, r) => s + r.otherDeductions, 0)
    ),
    totalWht: round2(rows.reduce((s, r) => s + r.whtAmount, 0)),
    totalGroupInsurance: round2(rows.reduce((s, r) => s + r.groupInsurance, 0)),
    totalNetPayout: round2(rows.reduce((s, r) => s + r.netPayout, 0)),
    rows,
    payoutDate: computePayoutDate(yearMonth)
  });
}

export type BranchSvcPayoutRow = {
  userId: number; displayName: string; taxMode: "sso" | "wht";
  gross: number; net: number; wht: number; groupInsurance: number;
  // เบี้ยประชุม (owner 2026-09-07): meeting fees for meetings on/after the cutover
  // are paid WITH the service charge (same 20th, company-wide) instead of inside
  // the payroll round. Attributed to the person's HOME branch. Its own line so
  // accounting can post it under a distinct category. `net`/`wht` above already
  // INCLUDE the meeting fee (net += meetingFeeNet, wht += meetingFeeWht) so the
  // batch total + the cash actually paid are correct; these fields expose the
  // meeting-fee portion for a separate accounta category + payslip line.
  meetingFeeGross: number;   // pre-WHT meeting fee attributed to this branch
  meetingFeeWht: number;     // 3% for wht-mode staff, else 0
  meetingFeeNet: number;     // meetingFeeGross − meetingFeeWht (cash paid)
  // ตำแหน่งงานค่าตอบแทนพิเศษ (owner 2026-10-11): approved duty days of the month are paid WITH
  // the service charge, booked to the branch that owns the position. Same tax rule as the
  // meeting fee. `net`/`wht` above ALSO include it, these expose the portion for its own
  // accounta category and payslip line.
  dutyFeeGross: number;
  dutyFeeWht: number;
  dutyFeeNet: number;
};

/**
 * Per-user meeting-fee gross for a month (owner 2026-09-07) — SUM of ended
 * exec-meeting fees whose meeting_date is in `yearMonth`, but ONLY for months
 * on/after MEETING_FEE_SVC_START_MONTH (before that, meeting fees were paid via
 * payroll and must not be re-paid here). Keyed user_id → gross baht.
 */
/** True once the approver confirmed the month's meeting fees: the manual rows are then the only ones paid. */
export function isMeetingFeeConfirmed(yearMonth: string): boolean {
  try { return !!getDb().prepare("SELECT 1 FROM svc_meeting_fee_confirmed WHERE year_month = ?").get(yearMonth); }
  catch { return false; }
}

export function meetingFeeGrossByUser(yearMonth: string): Map<number, number> {
  const map = new Map<number, number>();
  // Computed (attendance-based) fees only exist on/after the cutover — before it
  // they were paid via payroll and must not be re-paid here.
  if (yearMonth >= MEETING_FEE_SVC_START_MONTH && !isMeetingFeeConfirmed(yearMonth)) {
    try {
      const rows = getDb().prepare(`
        SELECT a.user_id AS user_id, SUM((COALESCE(a.minutes, 0) / 15) * ${MEETING_FEE_PER_15MIN}) AS fee
        FROM exec_meeting_attendance a JOIN exec_meetings m ON m.id = a.meeting_id
        JOIN users eu ON eu.id = a.user_id
        WHERE a.ended_at IS NOT NULL AND COALESCE(a.minutes, 0) >= 15 AND COALESCE(eu.meeting_fee_exempt, 0) = 0
          AND substr(m.meeting_date, 1, 7) = ?
        GROUP BY a.user_id
      `).all(yearMonth) as Array<{ user_id: number; fee: number }>;
      for (const r of rows) {
        const g = Math.round((r.fee || 0) * 100) / 100;
        if (g > 0) map.set(r.user_id, g);
      }
    } catch { /* exec-meeting tables may not exist yet */ }
  }
  // Manual lump-sum meeting fees (owner 2026-09-20) are an explicit decision to
  // pay via SVC, so they apply to ANY month (the cutover doesn't gate them) and
  // add on top of any computed fee for the same person.
  try {
    for (const r of getDb().prepare(
      "SELECT user_id, amount FROM svc_manual_meeting_fees WHERE year_month = ? AND amount > 0"
    ).all(yearMonth) as Array<{ user_id: number; amount: number }>) {
      const add = Math.round((r.amount || 0) * 100) / 100;
      if (add > 0) map.set(r.user_id, Math.round(((map.get(r.user_id) ?? 0) + add) * 100) / 100);
    }
  } catch { /* table may not exist yet */ }
  return map;
}

/**
 * Per-BRANCH, per-user meeting-fee gross for a month (owner 2026-09-29). Same
 * totals as meetingFeeGrossByUser, but each fee is bucketed to the branch it books
 * to: a computed attendance fee goes to its per-meeting override branch
 * (exec_meeting_fee_branch) when set, else the person's home branch; a manual
 * lump-sum fee always goes to the home branch. Returns branchId → (userId → gross).
 */
export function meetingFeeGrossByBranchUser(yearMonth: string): Map<number, Map<number, number>> {
  const db = getDb();
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const out = new Map<number, Map<number, number>>();
  const homeCache = new Map<number, number | null>();
  const home = (uid: number): number | null => {
    if (!homeCache.has(uid)) homeCache.set(uid, homeBranchId(uid));
    return homeCache.get(uid) ?? null;
  };
  const add = (branchId: number | null, userId: number, gross: number) => {
    if (branchId == null || gross <= 0) return;
    const m = out.get(branchId) ?? new Map<number, number>();
    m.set(userId, round2((m.get(userId) ?? 0) + gross));
    out.set(branchId, m);
  };
  if (yearMonth >= MEETING_FEE_SVC_START_MONTH && !isMeetingFeeConfirmed(yearMonth)) {
    try {
      // Group by (user, override branch) so a person attending two meetings for two
      // different branches is split across both. fee_branch_id NULL → home branch.
      const rows = db.prepare(`
        SELECT a.user_id AS user_id, fb.branch_id AS feeBranch, SUM((COALESCE(a.minutes, 0) / 15) * ${MEETING_FEE_PER_15MIN}) AS fee
        FROM exec_meeting_attendance a
        JOIN exec_meetings m ON m.id = a.meeting_id
        JOIN users eu ON eu.id = a.user_id
        LEFT JOIN exec_meeting_fee_branch fb ON fb.meeting_id = a.meeting_id AND fb.user_id = a.user_id
        WHERE a.ended_at IS NOT NULL AND COALESCE(a.minutes, 0) >= 15 AND COALESCE(eu.meeting_fee_exempt, 0) = 0
          AND substr(m.meeting_date, 1, 7) = ?
        GROUP BY a.user_id, fb.branch_id
      `).all(yearMonth) as Array<{ user_id: number; feeBranch: number | null; fee: number }>;
      for (const r of rows) add(r.feeBranch ?? home(r.user_id), r.user_id, round2(r.fee || 0));
    } catch { /* exec-meeting tables may not exist yet */ }
  }
  try {
    for (const r of db.prepare(
      "SELECT user_id, amount FROM svc_manual_meeting_fees WHERE year_month = ? AND amount > 0"
    ).all(yearMonth) as Array<{ user_id: number; amount: number }>) {
      add(home(r.user_id), r.user_id, round2(r.amount || 0));
    }
  } catch { /* table may not exist yet */ }
  return out;
}

export type ManualMeetingFee = { amount: number; note: string | null };

/** Manual lump-sum meeting fees for a month, keyed user_id (owner 2026-09-20). */
export function listManualMeetingFees(yearMonth: string): Map<number, ManualMeetingFee> {
  const m = new Map<number, ManualMeetingFee>();
  for (const r of getDb().prepare(
    "SELECT user_id, amount, note FROM svc_manual_meeting_fees WHERE year_month = ?"
  ).all(yearMonth) as Array<{ user_id: number; amount: number; note: string | null }>) {
    m.set(r.user_id, { amount: r.amount, note: r.note });
  }
  return m;
}

/** Set (amount > 0) or clear (amount <= 0) a person's manual meeting fee for a
 *  month. Amount is GROSS (pre-WHT). */
export function setManualMeetingFee(args: {
  userId: number; yearMonth: string; amount: number; note?: string | null; byUserId: number;
}): void {
  const db = getDb();
  const amt = Math.round((args.amount || 0) * 100) / 100;
  if (amt > 0) {
    db.prepare(`
      INSERT INTO svc_manual_meeting_fees (user_id, year_month, amount, note, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(user_id, year_month) DO UPDATE SET
        amount = excluded.amount, note = excluded.note,
        created_by = excluded.created_by
    `).run(args.userId, args.yearMonth, amt, args.note?.trim() || null, args.byUserId);
  } else {
    db.prepare("DELETE FROM svc_manual_meeting_fees WHERE user_id = ? AND year_month = ?")
      .run(args.userId, args.yearMonth);
  }
}

/**
 * The approver confirms a month's meeting fees (owner 2026-10-20): `items` is the whole list of GROSS amounts to
 * pay (edited from the attendance summary). They are stored as the manual fees — rows not in the list are
 * cleared — and the month is flagged so the attendance-computed fees are no longer added on top.
 */
export function confirmMeetingFees(args: { yearMonth: string; items: Array<{ userId: number; amount: number }>; byUserId: number }): { people: number; total: number } {
  const db = getDb();
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const keep = new Map<number, number>();
  for (const i of args.items) { const a = round2(i.amount); if (a > 0) keep.set(i.userId, a); }
  db.transaction(() => {
    for (const r of db.prepare("SELECT user_id FROM svc_manual_meeting_fees WHERE year_month = ?").all(args.yearMonth) as Array<{ user_id: number }>)
      if (!keep.has(r.user_id)) setManualMeetingFee({ userId: r.user_id, yearMonth: args.yearMonth, amount: 0, byUserId: args.byUserId });
    for (const [userId, amount] of keep) setManualMeetingFee({ userId, yearMonth: args.yearMonth, amount, note: "เบี้ยประชุมตามการเข้าประชุม (ยืนยันแล้ว)", byUserId: args.byUserId });
    db.prepare(`INSERT INTO svc_meeting_fee_confirmed (year_month, confirmed_by, confirmed_at) VALUES (?, ?, datetime('now'))
                ON CONFLICT(year_month) DO UPDATE SET confirmed_by = excluded.confirmed_by, confirmed_at = excluded.confirmed_at`).run(args.yearMonth, args.byUserId);
  })();
  return { people: keep.size, total: round2([...keep.values()].reduce((s, v) => s + v, 0)) };
}

/** Home (primary, else lowest) branch id for a user — where their meeting fee books. */
function homeBranchId(userId: number): number | null {
  return (getDb().prepare(`
    SELECT COALESCE(
      (SELECT branch_id FROM user_branches WHERE user_id = ? AND is_primary = 1 LIMIT 1),
      (SELECT MIN(branch_id) FROM user_branches WHERE user_id = ?)
    ) AS b
  `).get(userId, userId) as { b: number | null }).b;
}

/** Per-person SVC payout for ONE branch — the authoritative amounts to pay and to
 *  post to ACCOUNTA (owner 2026-08-20). When the (company, month) is on the
 *  "คำนวณรวมทั้งบริษัท" (shared) mode, each person's net / WHT / group-insurance is
 *  split across the branches they earned at, in proportion to the gross they earned
 *  at each — so a worker who earned ฿1000 at NAMA and ฿500 at HYPO is booked
 *  2:1 across those two branches, and the sum across branches equals their total.
 *  Otherwise it's the plain per-branch summary (each branch's pool → its workers). */
export function computeBranchSvcPayout(branchId: number, yearMonth: string): BranchSvcPayoutRow[] {
  const db = getDb();
  const companyId = (db.prepare("SELECT company_id FROM branches WHERE id = ?")
    .get(branchId) as { company_id: number | null } | undefined)?.company_id ?? null;
  // Company rows are the authoritative figures (the page, the payslip and — from the
  // attendance-criteria start month — every payout), split back to this branch by each
  // person's per-branch share. Older non-shared months keep the per-branch rows so
  // figures already posted are reproduced unchanged.
  const shared = companyId != null && !isManualSvcMonth(yearMonth)
    && (isSharedSvcMonth(companyId, yearMonth) || svcAttendanceApplies(yearMonth));
  const round2 = (n: number) => Math.round(n * 100) / 100;

  const rowsByUser = new Map<number, BranchSvcPayoutRow>();
  const blank = (userId: number, displayName: string, taxMode: "sso" | "wht"): BranchSvcPayoutRow =>
    ({ userId, displayName, taxMode, gross: 0, net: 0, wht: 0, groupInsurance: 0,
       meetingFeeGross: 0, meetingFeeWht: 0, meetingFeeNet: 0, dutyFeeGross: 0, dutyFeeWht: 0, dutyFeeNet: 0 });

  if (!shared) {
    for (const r of computeMonthlySvcSummary(branchId, yearMonth).rows) {
      rowsByUser.set(r.userId, { ...blank(r.userId, r.displayName, r.taxMode),
        gross: r.grossAllocation, net: r.netPayout, wht: r.whtAmount, groupInsurance: r.groupInsurance });
    }
  } else {
    for (const r of computeCompanySvcSummary(companyId!, yearMonth).rows) {
      const tg = r.grossAllocation;
      if (tg <= 0) continue;
      // Cumulative (prefix-sum) rounding by the person's branch order so the split of
      // net / WHT / group-insurance across their branches reconciles EXACTLY to their
      // total (no satang drift): each branch gets round2(v·cumGross) − round2(v·priorGross).
      let prior = 0, thisGross = 0, found = false;
      for (const b of r.byBranch) {
        if (b.branchId === branchId) { thisGross = b.grossAllocation; found = true; break; }
        prior += b.grossAllocation;
      }
      if (!found || thisGross <= 0) continue;
      const alloc = (v: number) => round2(v * (prior + thisGross) / tg) - round2(v * prior / tg);
      rowsByUser.set(r.userId, { ...blank(r.userId, r.displayName, r.taxMode),
        gross: round2(thisGross), net: alloc(r.netPayout), wht: alloc(r.whtAmount), groupInsurance: alloc(r.groupInsurance) });
    }
  }

  // เบี้ยประชุม (owner 2026-09-07) — pay the month's meeting fees WITH the service
  // charge, attributed to each attendee's HOME branch (so it books once). Taxed like
  // SVC: WHT 3% for wht-mode, none for sso-mode. Folded into net/wht so the batch
  // total + cash paid include it; the meetingFee* fields expose it for a separate
  // accounta category. COMPUTED (attendance) fees only count on/after the cutover
  // (so pre-cutover fees already paid via payroll aren't re-paid), but a MANUAL
  // lump-sum fee applies to any month — meetingFeeGrossByUser combines both.
  // Fees already bucketed to the branch they book to (per-meeting override branch,
  // else the person's home branch) — so no home-branch filter here (owner 2026-09-29).
  const meetingFees = meetingFeeGrossByBranchUser(yearMonth).get(branchId) ?? new Map<number, number>();
  if (meetingFees.size > 0) {
    const whtRate = (db.prepare("SELECT wht_rate FROM payroll_settings LIMIT 1")
      .get() as { wht_rate: number } | undefined)?.wht_rate ?? 0.03;
    for (const [userId, gross] of meetingFees) {
      const u = db.prepare("SELECT display_name, title_prefix, salary_tax_mode, sso_start_month FROM users WHERE id = ?")
        .get(userId) as { display_name: string; title_prefix: string | null; salary_tax_mode: "sso" | "wht" | null; sso_start_month: string | null } | undefined;
      // Compose the same prefixed name the SVC path uses (owner 2026-09-29), so a
      // meeting-fee-only attendee (no service charge that month) isn't booked without
      // their คำนำหน้า while an SVC-earning attendee keeps theirs.
      const mfName = nameWithPrefix(u?.title_prefix ?? null, u?.display_name ?? "");
      const taxMode = svcEffectiveTaxMode(u?.salary_tax_mode ?? "sso", u?.sso_start_month ?? null, yearMonth);
      const mWht = taxMode === "wht" ? round2(gross * whtRate) : 0;
      const mNet = round2(gross - mWht);
      const row = rowsByUser.get(userId) ?? blank(userId, mfName, taxMode);
      row.meetingFeeGross = round2(row.meetingFeeGross + gross);
      row.meetingFeeWht = round2(row.meetingFeeWht + mWht);
      row.meetingFeeNet = round2(row.meetingFeeNet + mNet);
      row.net = round2(row.net + mNet);
      row.wht = round2(row.wht + mWht);
      if (!row.displayName) row.displayName = mfName;
      rowsByUser.set(userId, row);
    }
  }

  // ตำแหน่งงานค่าตอบแทนพิเศษ — approved duty days of this branch, same tax rule as the meeting fee.
  const dutyFees = dutyFeeGrossByBranchUser(yearMonth).get(branchId);
  if (dutyFees && dutyFees.size > 0) {
    const whtRate = (db.prepare("SELECT wht_rate FROM payroll_settings LIMIT 1")
      .get() as { wht_rate: number } | undefined)?.wht_rate ?? 0.03;
    for (const [userId, gross] of dutyFees) {
      const u = db.prepare("SELECT display_name, title_prefix, salary_tax_mode, sso_start_month FROM users WHERE id = ?")
        .get(userId) as { display_name: string; title_prefix: string | null; salary_tax_mode: "sso" | "wht" | null; sso_start_month: string | null } | undefined;
      const dName = nameWithPrefix(u?.title_prefix ?? null, u?.display_name ?? "");
      const taxMode = svcEffectiveTaxMode(u?.salary_tax_mode ?? "sso", u?.sso_start_month ?? null, yearMonth);
      const dWht = taxMode === "wht" ? round2(gross * whtRate) : 0;
      const dNet = round2(gross - dWht);
      const row = rowsByUser.get(userId) ?? blank(userId, dName, taxMode);
      row.dutyFeeGross = round2(row.dutyFeeGross + gross);
      row.dutyFeeWht = round2(row.dutyFeeWht + dWht);
      row.dutyFeeNet = round2(row.dutyFeeNet + dNet);
      row.net = round2(row.net + dNet);
      row.wht = round2(row.wht + dWht);
      if (!row.displayName) row.displayName = dName;
      rowsByUser.set(userId, row);
    }
  }

  // Withholding tax on everything paid on the same day (owner 2026-11-19: "รวมแล้วหักก่อนโอน"): for a
  // withholding-tax person the service charge, meeting fee and duty pay are summed FIRST and 3% is taken
  // once on the total, so the transfer equals 3% of the combined income instead of three separately rounded
  // pieces. The base per piece is unchanged (SVC after group insurance, the others in full); only the
  // rounding is pooled. Any satang difference goes to the last extra (duty, else meeting) so every
  // downstream read — the SVC page, the monthly summary, the payslip and the ACCOUNTA posting — still adds up.
  const pooledRate = (db.prepare("SELECT wht_rate FROM payroll_settings LIMIT 1")
    .get() as { wht_rate: number } | undefined)?.wht_rate ?? 0.03;
  for (const row of rowsByUser.values()) {
    if (row.taxMode !== "wht" || !(row.meetingFeeGross || row.dutyFeeGross)) continue;
    const svcBase = round2((row.net - row.meetingFeeNet - row.dutyFeeNet) + (row.wht - row.meetingFeeWht - row.dutyFeeWht));
    const diff = round2(round2((svcBase + row.meetingFeeGross + row.dutyFeeGross) * pooledRate) - row.wht);
    if (diff === 0) continue;
    if (row.dutyFeeGross) { row.dutyFeeWht = round2(row.dutyFeeWht + diff); row.dutyFeeNet = round2(row.dutyFeeNet - diff); }
    else { row.meetingFeeWht = round2(row.meetingFeeWht + diff); row.meetingFeeNet = round2(row.meetingFeeNet - diff); }
    row.wht = round2(row.wht + diff);
    row.net = round2(row.net - diff);
  }

  return [...rowsByUser.values()];
}

export type DutyFeeAgg = {
  userId: number; companyId: number | null; displayName: string;
  employmentType: string | null; taxMode: "sso" | "wht";
  dutyGross: number; dutyWht: number; dutyNet: number;
};

/** ตำแหน่งงานค่าตอบแทนพิเศษ paid with the svcMonth round, merged per (user, company) like
 *  meetingFeeByUserCompany — one map so the screen, the PDF and the export can never disagree.
 *  Key: `${userId}|${companyId ?? "null"}`. */
export function dutyFeeByUserCompany(svcMonth: string): Map<string, DutyFeeAgg> {
  const db = getDb();
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const out = new Map<string, DutyFeeAgg>();
  const companyOf = db.prepare("SELECT company_id FROM branches WHERE id = ?");
  const empTypeOf = db.prepare("SELECT employment_type FROM users WHERE id = ?");
  for (const branchId of dutyFeeGrossByBranchUser(svcMonth).keys()) {
    const companyId = (companyOf.get(branchId) as { company_id: number | null } | undefined)?.company_id ?? null;
    let rows: BranchSvcPayoutRow[] = [];
    try { rows = computeBranchSvcPayout(branchId, svcMonth); } catch { /* no payout for this branch */ }
    for (const p of rows) {
      if (!p.dutyFeeGross) continue;
      const k = `${p.userId}|${companyId ?? "null"}`;
      const cur = out.get(k) ?? {
        userId: p.userId, companyId, displayName: p.displayName,
        employmentType: (empTypeOf.get(p.userId) as { employment_type: string | null } | undefined)?.employment_type ?? null,
        taxMode: p.taxMode, dutyGross: 0, dutyWht: 0, dutyNet: 0
      };
      cur.dutyGross = round2(cur.dutyGross + p.dutyFeeGross);
      cur.dutyWht = round2(cur.dutyWht + p.dutyFeeWht);
      cur.dutyNet = round2(cur.dutyNet + p.dutyFeeNet);
      out.set(k, cur);
    }
  }
  return out;
}

export type MeetingFeeAgg = {
  userId: number; companyId: number | null; displayName: string;
  employmentType: string | null; taxMode: "sso" | "wht";
  mtgGross: number; mtgWht: number; mtgNet: number;
};

/**
 * เบี้ยประชุม paid with the svcMonth service-charge round, merged per (user,
 * company) across EVERY branch that has a fee that month — the per-meeting
 * override branch or the home branch — including a branch with no SVC and no
 * payroll round, so a fee pointed at a quiet branch is never dropped. The
 * payroll summary page and its export document both read this one map, so the
 * screen and the ภ.ง.ด.1 / bank sheet can never disagree (owner 2026-10-01).
 * Tax (wht/net) comes from computeBranchSvcPayout so it follows the real payout.
 * Key: `${userId}|${companyId ?? "null"}`.
 */
export function meetingFeeByUserCompany(svcMonth: string): Map<string, MeetingFeeAgg> {
  const db = getDb();
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const out = new Map<string, MeetingFeeAgg>();
  const companyOf = db.prepare("SELECT company_id FROM branches WHERE id = ?");
  const empTypeOf = db.prepare("SELECT employment_type FROM users WHERE id = ?");
  // The branch set comes from the fee bucketing itself, not from SVC/payroll activity.
  for (const branchId of meetingFeeGrossByBranchUser(svcMonth).keys()) {
    const companyId = (companyOf.get(branchId) as { company_id: number | null } | undefined)?.company_id ?? null;
    let rows: BranchSvcPayoutRow[] = [];
    try { rows = computeBranchSvcPayout(branchId, svcMonth); } catch { /* no payout for this branch */ }
    for (const p of rows) {
      if (!p.meetingFeeGross) continue;
      const k = `${p.userId}|${companyId ?? "null"}`;
      const cur = out.get(k) ?? {
        userId: p.userId, companyId, displayName: p.displayName,
        employmentType: (empTypeOf.get(p.userId) as { employment_type: string | null } | undefined)?.employment_type ?? null,
        taxMode: p.taxMode, mtgGross: 0, mtgWht: 0, mtgNet: 0
      };
      cur.mtgGross = round2(cur.mtgGross + p.meetingFeeGross);
      cur.mtgWht = round2(cur.mtgWht + p.meetingFeeWht);
      cur.mtgNet = round2(cur.mtgNet + p.meetingFeeNet);
      out.set(k, cur);
    }
  }
  return out;
}

/**
 * Authoritative per-person SVC for DISPLAY surfaces (payslip, summary), adapted
 * to the MonthlySvcRow shape so existing consumers are unchanged (owner
 * 2026-09-06). A person's SVC must read the SAME everywhere and match the real
 * payout, so this uses the COMPANY roll-up (computeCompanySvcSummary — รวมกอง /
 * shared-pool aware, cross-branch caps applied once) rather than the raw
 * per-branch engine, which can disagree in a shared-pool month or for someone
 * who works several branches. Falls back to the per-branch engine only for a
 * branch with no company. Read-only — never mutates any round.
 *
 * `staffPoolTotal` is returned for the admin-only pool-context line: the company
 * staff pool when company-scoped, else the branch pool.
 */
export function companySvcRowForUser(
  userId: number, branchId: number, yearMonth: string
): { row: MonthlySvcRow | null; staffPoolTotal: number } {
  const db = getDb();
  const companyId = (db.prepare("SELECT company_id AS c FROM branches WHERE id = ?")
    .get(branchId) as { c: number | null } | undefined)?.c ?? null;
  if (companyId == null) {
    const s = computeMonthlySvcSummary(branchId, yearMonth);
    return { row: s.rows.find((r) => r.userId === userId) ?? null, staffPoolTotal: s.staffPoolTotal };
  }
  const cs = computeCompanySvcSummary(companyId, yearMonth);
  const cr = cs.rows.find((r) => r.userId === userId);
  if (!cr) return { row: null, staffPoolTotal: cs.staffPoolTotal };
  const row: MonthlySvcRow = {
    userId: cr.userId,
    displayName: cr.displayName,
    employmentType: cr.employmentType,
    linkedFrom: cr.linkedFrom ?? null,
    shiftStartTime: null,
    totalMinutesWorked: cr.byBranch.reduce((s, b) => s + b.minutesWorked, 0),
    daysWorked: cr.byBranch.reduce((s, b) => s + b.daysWorked, 0),
    scheduledMinutes: cr.scheduledMinutes,
    lateMinutes: cr.lateMinutes,
    lateRatio: cr.lateRatio,
    // MonthlySvcRow.grossAllocation is the pre-penalty accrual; a halved company row
    // carries the halved figure, so hand back the full one + the withheld half.
    grossAllocation: cr.halved && cr.grossBeforePenalty != null ? cr.grossBeforePenalty : cr.grossAllocation,
    forfeited: cr.forfeited,
    forfeitReason: cr.forfeitReason,
    exempted: cr.exempted,
    exemptReason: cr.exemptReason,
    halved: cr.halved,
    penaltyAmount: cr.penaltyAmount,
    attendance: cr.attendance ?? null,
    netAllocation: cr.netAllocation,
    taxMode: cr.taxMode,
    whtAmount: cr.whtAmount,
    groupInsurance: cr.groupInsurance,
    netPayout: cr.netPayout,
    dailyBreakdown: cr.dailyBreakdown.map((b) => ({
      date: b.date, dayAmount: b.dayAmount, staffPool: b.staffPool,
      userMinutes: b.userMinutes, totalMinutes: b.totalMinutes, staffCount: b.staffCount, share: b.share
    })),
    excludedDays: [],
    foodClawback: cr.foodClawback,
    foodClawbackDays: [],
    otherDeductions: cr.otherDeductions,
    otherDeductionItems: cr.otherDeductionItems
  };
  return { row, staffPoolTotal: cs.staffPoolTotal };
}

/** Clamped worked minutes for ONE user on ONE day at a branch — the exact same
 *  engine the monthly SVC roll-up uses (pairShifts → roster-clamp → break-deduct
 *  → approved-OT extend). The clock-out food-credit warning calls this so the
 *  advisory it shows matches the clawback the monthly compute will apply. Returns
 *  0 for an abnormal/uncertified or no-shift day (same exclusion rules). */
export function svcWorkedMinutesForUserDate(
  branchId: number, userId: number, dateBkk: string
): number {
  const db = getDb();
  const dayStartIso = new Date(`${dateBkk}T00:00:00+07:00`).toISOString();
  const dayEndIso = new Date(`${dateBkk}T23:59:59+07:00`).toISOString();
  const entries = db.prepare(
    `SELECT user_id, ts, type FROM time_entries
      WHERE branch_id = ? AND user_id = ? AND ts >= ? AND ts <= ?`
  ).all(branchId, userId, dayStartIso, dayEndIso) as
    Array<{ user_id: number; ts: string; type: "in" | "out" }>;
  if (entries.length === 0) return 0;

  const scheduledByUser = buildScheduledByUser(branchId, dateBkk, dateBkk);
  const otByUser = new Map<number, Map<string, string>>();
  const ot = db.prepare(
    "SELECT requested_until FROM ot_requests WHERE status = 'approved' AND user_id = ? AND work_date = ?"
  ).get(userId, dateBkk) as { requested_until: string } | undefined;
  if (ot) { const m = new Map<string, string>(); m.set(dateBkk, ot.requested_until); otByUser.set(userId, m); }

  const brk = (db.prepare(`
    SELECT break_threshold_minutes, break_deduction_minutes,
           long_shift_threshold_minutes, long_shift_break_minutes
    FROM payroll_settings LIMIT 1
  `).get() as BreakSettings | undefined) ?? {
    break_threshold_minutes: 300, break_deduction_minutes: 30,
    long_shift_threshold_minutes: 480, long_shift_break_minutes: 60
  };
  // Mirror the monthly engine: a work shift ANYWHERE that day means a clock-in at
  // this branch with no local roster is a legit transfer, not an excluded
  // no-schedule day (owner 2026-08-02).
  const rosteredSomewhere = new Set<string>();
  const anyShift = db.prepare(`
    SELECT 1 FROM roster_assignments ra
    JOIN shift_codes sc ON sc.id = ra.shift_code_id
    WHERE ra.user_id = ? AND ra.assignment_date = ? AND sc.kind = 'work' LIMIT 1
  `).get(userId, dateBkk);
  if (anyShift) rosteredSomewhere.add(`${userId}:${dateBkk}`);
  // FT lateness doesn't dock SVC minutes (owner 2026-08-03) — mirror the monthly engine.
  const empRow = db.prepare("SELECT employment_type FROM users WHERE id = ?").get(userId) as
    { employment_type: string | null } | undefined;
  const ftUserIds = empRow?.employment_type === "ft" ? new Set<number>([userId]) : new Set<number>();
  const workedByDay = computeSvcClampedMinutesByDay(
    entries, scheduledByUser, otByUser, brk, true, true, rosteredSomewhere, ftUserIds, new Map()
  );
  return workedByDay.get(dateBkk)?.get(userId) ?? 0;
}

/** Empty summary helper — keeps the type stable when a branch has
 *  no staff or no daily entries yet. */
function emptySummary(
  branchId: number, yearMonth: string,
  totalCollected: number, daysInMonth: number, daysWithEntries: number
): MonthlySvcSummary {
  return {
    branchId, yearMonth, totalCollected,
    staffPoolTotal: totalCollected * SVC_STAFF_SHARE_RATIO,
    companyPoolFromSplit: totalCollected * SVC_COMPANY_SHARE_RATIO,
    companyPoolFromForfeit: 0,
    companyPoolFromClawback: 0,
    companyPoolTotal: totalCollected * SVC_COMPANY_SHARE_RATIO,
    totalWht: 0,
    totalGroupInsurance: 0,
    totalNetPayout: 0,
    rows: [],
    daysWithEntries,
    daysInMonth,
    payoutDate: computePayoutDate(yearMonth),
    manualEntry: false
  };
}

/** Manual (pre-system) monthly summary — the per-staff GROSS is TYPED by hand
 *  (svc_manual_allocations), not computed from clock/roster data (owner
 *  2026-07-21). WHT is still withheld for 'wht' staff and the rows post to
 *  ACCOUNTA exactly like a normal month (postSvcToAccounta reads this).
 *
 *  Roster: the current active SVC-eligible staff at the branch, PLUS anyone who
 *  already has a manual amount for the month (so a person who has since resigned
 *  still shows and still pays out on a historical month). No forfeiture, no late
 *  ratio, no daily breakdown — none of that data exists pre-system. */
function computeManualSvcSummary(branchId: number, yearMonth: string): MonthlySvcSummary {
  const db = getDb();
  const end = `${yearMonth}-31`;
  const [yyyy, mm] = yearMonth.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(yyyy, mm, 0)).getUTCDate();

  const staff = db.prepare(`
    SELECT u.id AS userId, u.display_name AS displayName,
           u.employment_type AS employmentType,
           u.shift_start_time AS shiftStartTime,
           u.weekly_off_days AS weeklyOffDays,
           COALESCE(u.track_attendance, 1) AS trackAttendance,
           u.salary_tax_mode AS taxMode,
           u.sso_start_month AS ssoStartMonth,
           u.title_prefix AS titlePrefix,
           u.employee_code AS employeeCode,
           u.hire_date AS hireDate,
           u.group_insurance_start_month AS groupInsuranceStartMonth
    FROM users u
    JOIN user_branches ub ON ub.user_id = u.id
    WHERE ub.branch_id = ? AND u.role IN ('staff', 'admin')
      AND u.is_test_account = 0
      AND (
        (u.receives_service_charge = 1
          AND u.status NOT IN ('disabled', 'resigned', 'terminated')
          AND (u.hire_date IS NULL OR u.hire_date <= ?))
        OR u.id IN (SELECT user_id FROM svc_manual_allocations WHERE branch_id = ? AND year_month = ?)
      )
    ORDER BY (u.employee_code IS NULL), u.employee_code COLLATE NOCASE ASC
  `).all(branchId, end, branchId, yearMonth) as StaffMeta[];
  // Accrual-month tax mode (owner 2026-09-03) — see computeMonthlySvcSummary.
  for (const s of staff) s.taxMode = svcEffectiveTaxMode(s.taxMode, s.ssoStartMonth, yearMonth);

  const gross = listManualAllocations(branchId, yearMonth);
  const whtRate = (db.prepare("SELECT wht_rate FROM payroll_settings LIMIT 1")
    .get() as { wht_rate: number } | undefined)?.wht_rate ?? 0.03;
  const round2 = (n: number) => Math.round(n * 100) / 100;

  const rows: MonthlySvcRow[] = staff.map((s) => {
    const g = round2(gross.get(s.userId) ?? 0);
    const taxMode: "sso" | "wht" = s.taxMode === "wht" ? "wht" : "sso";
    const whtAmount = taxMode === "wht" ? round2(g * whtRate) : 0;
    const netPayout = round2(g - whtAmount);
    return {
      userId: s.userId,
      displayName: nameWithPrefix(s.titlePrefix, s.displayName),
      employmentType: s.employmentType,
      shiftStartTime: s.shiftStartTime,
      totalMinutesWorked: 0,
      daysWorked: 0,
      scheduledMinutes: 0,
      lateMinutes: 0,
      lateRatio: 0,
      grossAllocation: g,
      forfeited: false,
      forfeitReason: null,
      exempted: false,
      exemptReason: null,
      netAllocation: g,
      taxMode,
      whtAmount,
      groupInsurance: 0, // pre-system months predate the group-insurance rule
      netPayout,
      dailyBreakdown: [],
      excludedDays: [],
      foodClawback: 0,
      foodClawbackDays: [],
      otherDeductions: 0,
      otherDeductionItems: []
    };
  });

  const staffPoolTotal = round2(rows.reduce((s, r) => s + r.grossAllocation, 0));
  const totalWht = round2(rows.reduce((s, r) => s + r.whtAmount, 0));
  const totalNetPayout = round2(rows.reduce((s, r) => s + r.netPayout, 0));

  return {
    branchId,
    yearMonth,
    // No POS total recorded pre-system — the entered amounts ARE the staff share.
    // Company pool / 60-40 split don't apply; the page renders manual-specific cards.
    totalCollected: staffPoolTotal,
    staffPoolTotal,
    companyPoolFromSplit: 0,
    companyPoolFromForfeit: 0,
    companyPoolFromClawback: 0,
    companyPoolTotal: 0,
    totalWht,
    totalGroupInsurance: 0,
    totalNetPayout,
    rows,
    daysWithEntries: 0,
    daysInMonth,
    payoutDate: computePayoutDate(yearMonth),
    manualEntry: true
  };
}

/** Compute the payout date for a given accrual month — the 20th of
 *  the following calendar month. Returns YYYY-MM-DD. */
export function computePayoutDate(yearMonth: string): string {
  const [yyyy, mm] = yearMonth.split("-").map(Number);
  const nextY = mm === 12 ? yyyy + 1 : yyyy;
  const nextM = mm === 12 ? 1 : mm + 1;
  return `${nextY}-${String(nextM).padStart(2, "0")}-20`;
}

function hhmmToMin(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]); const mi = Number(m[2]);
  if (h < 0 || h > 23 || mi < 0 || mi > 59) return null;
  return h * 60 + mi;
}

// ── Company-wide payout (รวมทั้งบริษัท) — orchestration helpers ──────────────
// In shared-pool ("รวมกอง") mode the finalize→pay→post flow is driven from the
// company page and fans out to each branch's svc_payout_batches row (there is no
// single company batch — mirrors company-wide FT payroll). These helpers give
// the page/route the participating branches, per-branch completeness and an
// aggregate status.

export type SvcBatchStatus = "draft" | "finalized" | "paid" | "posted";

/** Branches of the company that collected service charge in the month — the set
 *  a company-wide payout acts on. Computed months: branches with ≥1 daily row;
 *  manual months: branches with a hand-entered allocation. */
export function svcParticipatingBranches(companyId: number, yearMonth: string): Array<{ id: number; name: string }> {
  const db = getDb();
  if (isManualSvcMonth(yearMonth)) {
    return db.prepare(`
      SELECT b.id, b.name FROM branches b
      WHERE b.company_id = ?
        AND EXISTS (SELECT 1 FROM svc_manual_allocations m WHERE m.branch_id = b.id AND m.year_month = ?)
      ORDER BY b.display_order, b.name
    `).all(companyId, yearMonth) as Array<{ id: number; name: string }>;
  }
  return db.prepare(`
    SELECT b.id, b.name FROM branches b
    WHERE b.company_id = ?
      AND EXISTS (SELECT 1 FROM daily_service_charge d WHERE d.branch_id = b.id AND d.date >= ? AND d.date <= ?)
    ORDER BY b.display_order, b.name
  `).all(companyId, `${yearMonth}-01`, `${yearMonth}-31`) as Array<{ id: number; name: string }>;
}

/** How many calendar days of the month a branch has entered (computed months).
 *  complete = every day filled (วันหยุด/ปิดร้าน ต้องลง 0). Manual months have no
 *  daily ledger → always complete. */
export function svcMonthFill(branchId: number, yearMonth: string): { filled: number; days: number; complete: boolean } {
  if (isManualSvcMonth(yearMonth)) return { filled: 0, days: 0, complete: true };
  const [yyyy, mm] = yearMonth.split("-").map(Number);
  const days = new Date(Date.UTC(yyyy, mm, 0)).getUTCDate();
  const filled = (getDb().prepare(
    "SELECT COUNT(DISTINCT date) AS c FROM daily_service_charge WHERE branch_id = ? AND date >= ? AND date <= ?"
  ).get(branchId, `${yearMonth}-01`, `${yearMonth}-31`) as { c: number }).c;
  return { filled, days, complete: filled >= days };
}

/** The svc_payout_batches row for a (branch, month), if any. */
export function getSvcBatch(branchId: number, yearMonth: string): { id: number; status: SvcBatchStatus; posted_at: string | null } | undefined {
  return getDb().prepare(
    "SELECT id, status, posted_at FROM svc_payout_batches WHERE branch_id = ? AND year_month = ?"
  ).get(branchId, yearMonth) as { id: number; status: SvcBatchStatus; posted_at: string | null } | undefined;
}

// ── Actual transfer dates per batch (owner 2026-10-01) ───────────────────────
// ACCOUNTA must book on the day the money really left the bank. The computed
// 20th is only the DEFAULT; the "ทำจ่าย" click time is never used (it is when a
// button was pressed, not when the transfer happened). The meeting fee carries
// its own date because it is often transferred on a later day than the SVC.

export type SvcPayDates = {
  svcPayDate: string;        // YYYY-MM-DD — effective (explicit or default 20th)
  meetingPayDate: string;    // YYYY-MM-DD — effective (explicit, else = svcPayDate)
  svcPayDateSet: boolean;    // true when the owner set it explicitly
  meetingPayDateSet: boolean;
};

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** True only for a real calendar day ("2026-02-31" / "2026-13-05" are rejected,
 *  not just the shape) — the value goes straight into accounta_expenses dates. */
export function isValidIsoDay(s: string): boolean {
  if (!ISO_DAY.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Effective transfer dates for a batch, with defaults applied. */
export function svcBatchPayDates(batchId: number): SvcPayDates {
  const r = getDb().prepare(
    "SELECT year_month, svc_pay_date, meeting_pay_date FROM svc_payout_batches WHERE id = ?"
  ).get(batchId) as { year_month: string; svc_pay_date: string | null; meeting_pay_date: string | null } | undefined;
  const fallback = computePayoutDate(r?.year_month ?? "1970-01");
  const svcPayDate = r?.svc_pay_date && ISO_DAY.test(r.svc_pay_date) ? r.svc_pay_date : fallback;
  const meetingPayDate = r?.meeting_pay_date && ISO_DAY.test(r.meeting_pay_date) ? r.meeting_pay_date : svcPayDate;
  return { svcPayDate, meetingPayDate, svcPayDateSet: !!r?.svc_pay_date, meetingPayDateSet: !!r?.meeting_pay_date };
}

/** Set (or clear with null → back to default) a batch's transfer dates. Throws
 *  "bad_date" on a malformed value. The batch must already exist (finalized+). */
export function setSvcBatchPayDates(
  branchId: number, yearMonth: string, svcPayDate: string | null, meetingPayDate: string | null
): boolean {
  if (svcPayDate != null && !isValidIsoDay(svcPayDate)) throw new Error("bad_date");
  if (meetingPayDate != null && !isValidIsoDay(meetingPayDate)) throw new Error("bad_date");
  return getDb().prepare(
    "UPDATE svc_payout_batches SET svc_pay_date = ?, meeting_pay_date = ? WHERE branch_id = ? AND year_month = ?"
  ).run(svcPayDate, meetingPayDate, branchId, yearMonth).changes > 0;
}

const SVC_STAGE: Record<SvcBatchStatus, number> = { draft: 0, finalized: 1, paid: 2, posted: 3 };

export type CompanySvcPayoutState = {
  branches: Array<{ id: number; name: string; status: SvcBatchStatus; fill: { filled: number; days: number; complete: boolean } }>;
  status: SvcBatchStatus;                 // aggregate = least-advanced branch
  allComplete: boolean;                   // every participating branch's month is filled
  incomplete: Array<{ id: number; name: string; filled: number; days: number }>;
  payDates: SvcPayDates | null;           // effective transfer dates (null until a batch exists)
  hasMeetingFee: boolean;                 // any เบี้ยประชุม rides this month's round
};

/** Aggregate payout state for a company-wide month: each participating branch's
 *  batch status + completeness, the least-advanced status (so the page enables
 *  the right next step), and which branches aren't complete. */
export function companySvcPayoutState(companyId: number, yearMonth: string): CompanySvcPayoutState {
  // One batch lookup per branch — reused below for the transfer dates.
  const batchRows = svcParticipatingBranches(companyId, yearMonth).map((b) => ({ b, batch: getSvcBatch(b.id, yearMonth) }));
  const branches = batchRows.map(({ b, batch }) => ({
    id: b.id, name: b.name,
    status: (batch?.status ?? "draft") as SvcBatchStatus,
    fill: svcMonthFill(b.id, yearMonth)
  }));
  const status: SvcBatchStatus = branches.length === 0
    ? "draft"
    : branches.reduce<SvcBatchStatus>((min, b) => (SVC_STAGE[b.status] < SVC_STAGE[min] ? b.status : min), "posted");
  const incomplete = branches.filter((b) => !b.fill.complete).map((b) => ({ id: b.id, name: b.name, filled: b.fill.filled, days: b.fill.days }));
  // Transfer dates are set on every participating branch together, so read them
  // from the first branch that already has a batch row.
  const firstBatch = batchRows.map((r) => r.batch).find((b) => !!b);
  const payDates = firstBatch ? svcBatchPayDates(firstBatch.id) : null;
  const feeBranches = meetingFeeGrossByBranchUser(yearMonth);
  const hasMeetingFee = branches.some((b) => (feeBranches.get(b.id)?.size ?? 0) > 0);
  return { branches, status, allComplete: incomplete.length === 0, incomplete, payDates, hasMeetingFee };
}

// ── Manual GROSS override per person (owner 2026-09-03) ──────────────────────
// A hand-entered "ยอดก่อนโอน" for one person in a company-wide month, used when
// the real transfer didn't match the pooled split (ลืมบวก/ลืมหัก). The system
// re-derives WHT/net from it and scales that person's per-branch shares so the
// ACCOUNTA split stays correct.

export function listSvcGrossOverrides(companyId: number, yearMonth: string): Map<number, { gross: number; note: string | null }> {
  const rows = getDb().prepare(
    "SELECT user_id, gross_amount, note FROM svc_gross_overrides WHERE company_id = ? AND year_month = ?"
  ).all(companyId, yearMonth) as Array<{ user_id: number; gross_amount: number; note: string | null }>;
  const m = new Map<number, { gross: number; note: string | null }>();
  for (const r of rows) m.set(r.user_id, { gross: r.gross_amount, note: r.note });
  return m;
}

export function setSvcGrossOverride(args: { companyId: number; yearMonth: string; userId: number; gross: number; note: string | null; setBy: number }): void {
  getDb().prepare(`
    INSERT INTO svc_gross_overrides (company_id, year_month, user_id, gross_amount, note, set_by_user_id, set_at)
    VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(company_id, year_month, user_id) DO UPDATE SET
      gross_amount = excluded.gross_amount, note = excluded.note, set_by_user_id = excluded.set_by_user_id, set_at = CURRENT_TIMESTAMP
  `).run(args.companyId, args.yearMonth, args.userId, Math.round(args.gross * 100) / 100, args.note, args.setBy);
}

export function clearSvcGrossOverride(companyId: number, yearMonth: string, userId: number): void {
  getDb().prepare("DELETE FROM svc_gross_overrides WHERE company_id = ? AND year_month = ? AND user_id = ?")
    .run(companyId, yearMonth, userId);
}

function svcPrimaryBranchInCompany(userId: number, companyId: number): number | null {
  return (getDb().prepare(`
    SELECT ub.branch_id FROM user_branches ub JOIN branches b ON b.id = ub.branch_id
    WHERE ub.user_id = ? AND b.company_id = ?
    ORDER BY ub.is_primary DESC, ub.branch_id LIMIT 1
  `).get(userId, companyId) as { branch_id: number } | undefined)?.branch_id ?? null;
}

/** Post-process a company summary: replace each overridden person's gross with
 *  their manual value, scale their per-branch shares to it, and re-derive
 *  WHT/net (food/other/group-insurance stay as computed). Pure — no writes. */
export function applyGrossOverrides(companyId: number, yearMonth: string, summary: CompanySvcSummary): CompanySvcSummary {
  const overrides = listSvcGrossOverrides(companyId, yearMonth);
  if (overrides.size === 0) return summary;
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const whtRate = (getDb().prepare("SELECT wht_rate FROM payroll_settings LIMIT 1")
    .get() as { wht_rate: number } | undefined)?.wht_rate ?? 0.03;
  const branchName = new Map(summary.branches.map((b) => [b.branchId, b.branchName]));

  const rows = summary.rows.map((r) => {
    const ov = overrides.get(r.userId);
    if (!ov) return r;
    const newGross = round2(ov.gross);
    const oldGross = r.grossAllocation;

    // Scale the per-branch shares to the new gross, keeping proportions and
    // reconciling the last share so Σ byBranch === newGross exactly.
    let byBranch: CompanySvcBranchShare[];
    if (oldGross > 0 && r.byBranch.length > 0) {
      const factor = newGross / oldGross;
      let running = 0;
      byBranch = r.byBranch.map((bb, i) => {
        const scaled = i === r.byBranch.length - 1 ? round2(newGross - running) : round2(bb.grossAllocation * factor);
        running = round2(running + scaled);
        return { ...bb, grossAllocation: scaled };
      });
    } else {
      // No computed base — attribute the whole override to the person's home
      // branch so the ACCOUNTA split still has somewhere to land.
      const bid = svcPrimaryBranchInCompany(r.userId, companyId) ?? summary.branches[0]?.branchId ?? 0;
      byBranch = [{ branchId: bid, branchName: branchName.get(bid) ?? "", grossAllocation: newGross, daysWorked: 0, minutesWorked: 0 }];
    }

    // Re-derive net + WHT from the new gross (keep food clawback / other
    // deductions / group insurance as already computed).
    const afterFood = round2(newGross - r.foodClawback);
    const afterOther = round2(Math.max(0, afterFood - r.otherDeductions));
    const netAllocation = r.forfeited ? 0 : afterOther;
    const whtAmount = r.taxMode === "wht" ? round2(Math.max(0, round2(netAllocation - r.groupInsurance)) * whtRate) : 0;
    const netPayout = round2(netAllocation - r.groupInsurance - whtAmount);

    return {
      ...r, byBranch,
      grossAllocation: newGross, grossOriginal: oldGross, grossOverridden: true, overrideNote: ov.note,
      netAllocation, whtAmount, netPayout
    };
  });

  // Update the payout-facing totals (the pool figures stay — an override may not
  // reconcile to the pool, which is the whole point).
  const totalWht = round2(rows.reduce((s, r) => s + r.whtAmount, 0));
  const totalNetPayout = round2(rows.reduce((s, r) => s + r.netPayout, 0));
  return { ...summary, rows, totalWht, totalNetPayout };
}
