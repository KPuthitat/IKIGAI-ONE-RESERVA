// Who is about to fall out of the Service Charge? (owner 2026-11-30, น้องตกหล่น SVC)
// SVC is counted only on days with a work shift on the roster; a clock-in on a day with no shift earns nothing, a day with a missing clock-in/out
// is dropped, and a person with no roster days at all cannot be assessed. None of this is visible until the month is calculated — this check
// shows it while the roster can still be fixed. READ-ONLY: it never changes the roster or the calculation.
import { getDb } from "./db";
import { pairShifts, pairShifts as pair, deductBreak } from "./payroll-compute";
import { SVC_ELIGIBLE_WHERE, computeMonthlySvcSummary, isManualSvcMonth, SVC_MAX_NORMAL_MINUTES, SVC_STAFF_SHARE_RATIO } from "./service-charge";

export type LeakPerson = { userId: number; name: string; employeeCode: string | null };
export type UnrosteredDay = LeakPerson & {
  date: string; clockIn: string | null; clockOut: string | null; approvedRequest: boolean;
  /** the approved request itself, so the shift can be put on the roster from it */
  request: { id: number; kind: "extra_shift" | "swap" | "change_shift"; positionId: number | null; shiftCodeId: number | null } | null;
};
export type MissingPunchDay = LeakPerson & {
  date: string; kind: "no_out" | "no_in"; clockIn: string | null; clockOut: string | null;
  /** the person's time certification (รับรองเวลา) for this day: pending = waiting for the approver, approved = still incomplete, rejected, null = none filed */
  cert: "pending" | "approved" | "rejected" | null;
  /** the matching punch sits on the neighbouring calendar day (a shift over midnight): "YYYY-MM-DD HH:MM" */
  nearby: string | null;
};
export type LeakCheck = {
  branchId: number; yearMonth: string; today: string;
  /** clock-ins on a day with no work shift at ANY branch → the day earns no SVC */
  unrostered: UnrosteredDay[];
  /** …of which an approved extra-shift request exists but the shift is not on the roster */
  unrosteredApproved: UnrosteredDay[];
  /** a day with a clock-in but no clock-out (or a lone clock-out) → the day is dropped */
  missingPunch: MissingPunchDay[];
  /** SVC-eligible people with no roster day at all this month */
  noRoster: LeakPerson[];
  /** the same for the following month — to be fixed before it starts */
  next: { yearMonth: string; assignments: number; noRoster: LeakPerson[] };
  total: number;
};

const bkk = (iso: string) => new Date(new Date(iso).getTime() + 7 * 3600_000).toISOString();
const bkkDate = (iso: string) => bkk(iso).slice(0, 10);
const bkkDateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const bkkTime = (iso: string) => bkk(iso).slice(11, 16);
const nextMonthOf = (ym: string) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7); };
const lastDay = (ym: string) => { const [y, m] = ym.split("-").map(Number); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`; };

type Staff = { id: number; name: string; code: string | null };
function eligible(branchId: number, ym: string, extraIds: number[]): Staff[] {
  const start = `${ym}-01`, end = lastDay(ym);
  const rows = getDb().prepare(`
    SELECT u.id, COALESCE(u.title_prefix, '') || u.display_name AS name, u.employee_code AS code
      FROM users u
     WHERE ${SVC_ELIGIBLE_WHERE}
       AND (u.id IN (SELECT user_id FROM user_branches WHERE branch_id = ?) ${extraIds.length ? `OR u.id IN (${extraIds.map(() => "?").join(",")})` : ""})
     ORDER BY (u.employee_code IS NULL), u.employee_code COLLATE NOCASE, u.display_name`).all(start, end, branchId, ...extraIds) as Array<{ id: number; name: string; code: string | null }>;
  return rows;
}

function rosterDays(ym: string, ids: number[]): Set<string> {
  if (!ids.length) return new Set();
  const out = new Set<string>();
  for (const r of getDb().prepare(`
    SELECT DISTINCT ra.user_id AS uid, ra.assignment_date AS d FROM roster_assignments ra JOIN shift_codes sc ON sc.id = ra.shift_code_id
     WHERE sc.kind = 'work' AND ra.assignment_date >= ? AND ra.assignment_date <= ? AND ra.user_id IN (${ids.map(() => "?").join(",")})`).all(`${ym}-01`, lastDay(ym), ...ids) as Array<{ uid: number; d: string }>) out.add(`${r.uid}:${r.d}`);
  return out;
}

export function svcLeakCheck(branchId: number, yearMonth: string, today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)): LeakCheck {
  const db = getDb();
  const start = `${yearMonth}-01`, end = lastDay(yearMonth);
  const monthStartIso = new Date(`${start}T00:00:00+07:00`).toISOString();
  const monthEndIso = new Date(`${end}T23:59:59+07:00`).toISOString();

  const entries = db.prepare("SELECT user_id, ts, type FROM time_entries WHERE branch_id = ? AND ts >= ? AND ts <= ?").all(branchId, monthStartIso, monthEndIso) as Array<{ user_id: number; ts: string; type: "in" | "out" }>;
  const staff = eligible(branchId, yearMonth, [...new Set(entries.map((e) => e.user_id))]);
  const byId = new Map(staff.map((s) => [s.id, s]));
  const person = (id: number): LeakPerson => ({ userId: id, name: byId.get(id)?.name ?? `#${id}`, employeeCode: byId.get(id)?.code ?? null });
  const ids = staff.map((s) => s.id);
  const rostered = rosterDays(yearMonth, ids);   // any branch — a genuine transfer is not a leak
  const approved = new Map<string, NonNullable<UnrosteredDay["request"]>>();
  for (const r of db.prepare("SELECT id, user_id, work_date, kind, position_id, shift_code_id FROM shift_change_requests WHERE status = 'approved' AND (branch_id IS NULL OR branch_id = ?) AND work_date >= ? AND work_date <= ? ORDER BY id").all(branchId, start, end) as Array<{ id: number; user_id: number; work_date: string; kind: "extra_shift" | "swap"; position_id: number | null; shift_code_id: number | null }>)
    approved.set(`${r.user_id}:${r.work_date}`, { id: r.id, kind: r.kind, positionId: r.position_id, shiftCodeId: r.shift_code_id });

  const certRows = db.prepare("SELECT requested_by AS uid, work_date AS d, status FROM time_certifications WHERE kind = 'missing' AND work_date >= ? AND work_date <= ?").all(start, end) as Array<{ uid: number; d: string; status: "pending" | "approved" | "rejected" }>;
  const certOf = (uid: number, d: string): MissingPunchDay["cert"] => {
    const st = certRows.filter((r) => r.uid === uid && r.d === d).map((r) => r.status);
    return st.includes("approved") ? "approved" : st.includes("pending") ? "pending" : st.includes("rejected") ? "rejected" : null;
  };
  const unrostered: UnrosteredDay[] = [], missingPunch: MissingPunchDay[] = [];
  const byUserDay = new Map<string, Array<{ user_id: number; ts: string; type: "in" | "out" }>>();
  for (const e of entries) { if (!byId.has(e.user_id)) continue; const k = `${e.user_id}:${bkkDate(e.ts)}`; (byUserDay.get(k) ?? byUserDay.set(k, []).get(k)!).push(e); }
  for (const [key, list] of byUserDay) {
    const [uid, date] = [Number(key.split(":")[0]), key.split(":")[1]];
    const { shifts, unpaired } = pairShifts(list);
    const ins = list.filter((e) => e.type === "in").map((e) => e.ts).sort(), outs = list.filter((e) => e.type === "out").map((e) => e.ts).sort();
    const clockIn = ins.length ? bkkTime(ins[0]) : null, clockOut = outs.length ? bkkTime(outs[outs.length - 1]) : null;
    if (list.length > 0 && (unpaired > 0 || shifts.length === 0)) {
      if (date < today) {   // today may still be at work
        const kind = unpaired > 0 ? "no_out" as const : "no_in" as const;
        const day = new Date(`${date}T00:00:00Z`).getTime();
        const other = bkkDateOf(day + (kind === "no_out" ? 86400_000 : -86400_000));
        const near = byUserDay.get(`${uid}:${other}`)?.filter((e) => e.type === (kind === "no_out" ? "out" : "in")).map((e) => e.ts).sort();
        const nearTs = near?.length ? (kind === "no_out" ? near[0] : near[near.length - 1]) : null;
        missingPunch.push({ ...person(uid), date, kind, clockIn, clockOut, cert: certOf(uid, date), nearby: nearTs ? `${bkkDate(nearTs)} ${bkkTime(nearTs)}` : null });
      }
      continue;   // payroll-style: the day is dropped, the no-schedule rule is not stacked on top
    }
    if (shifts.length > 0 && !rostered.has(key)) unrostered.push({ ...person(uid), date, clockIn, clockOut, approvedRequest: approved.has(key), request: approved.get(key) ?? null });
  }
  const order = (a: { date: string; name: string }, b: { date: string; name: string }) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name, "th");
  unrostered.sort(order); missingPunch.sort(order);

  const members = staff.filter((s) => db.prepare("SELECT 1 FROM user_branches WHERE user_id = ? AND branch_id = ?").get(s.id, branchId));
  const noRoster = members.filter((s) => ![...rostered].some((k) => k.startsWith(`${s.id}:`))).map((s) => person(s.id));

  const next = nextMonthOf(yearMonth);
  const nextStaff = eligible(branchId, next, []);
  const nextRostered = rosterDays(next, nextStaff.map((s) => s.id));
  const nextAssignments = (db.prepare(`SELECT COUNT(*) n FROM roster_assignments ra JOIN shift_codes sc ON sc.id = ra.shift_code_id WHERE ra.branch_id = ? AND sc.kind = 'work' AND ra.assignment_date >= ? AND ra.assignment_date <= ?`).get(branchId, `${next}-01`, lastDay(next)) as { n: number }).n;
  const nextNoRoster = nextStaff.filter((s) => db.prepare("SELECT 1 FROM user_branches WHERE user_id = ? AND branch_id = ?").get(s.id, branchId)).filter((s) => ![...nextRostered].some((k) => k.startsWith(`${s.id}:`))).map((s) => ({ userId: s.id, name: s.name, employeeCode: s.code }));

  const unrosteredApproved = unrostered.filter((u) => u.approvedRequest);
  return { branchId, yearMonth, today, unrostered, unrosteredApproved, missingPunch, noRoster, next: { yearMonth: next, assignments: nextAssignments, noRoster: nextNoRoster }, total: unrostered.length + missingPunch.length + noRoster.length + nextNoRoster.length };
}

// ── how much did they lose? (owner 2026-11-30: "ต้องโอนให้น้องคนละเท่าไหร่") ─────────────────────────────────────
// For every leaked day, what the person would have received had the day counted, by the same rule the calculation uses:
//   share = day's SVC × 60 % × minutes ÷ (minutes already counted that day + these minutes).
// An ESTIMATE of the gross share: it leaves out the month-level things (the attendance tier, 3 % withholding, group insurance, food clawback), and for a day with a
// missing clock-in/out the length of the shift is assumed to be 8 hours until the real time is confirmed. Once the roster/punch is fixed the SVC page shows the exact figure.

export type LostDay = { date: string; kind: "unrostered" | "missing"; minutes: number; assumed: boolean; dayAmount: number; amount: number };
export type LostPerson = LeakPerson & { days: LostDay[]; total: number };

export function estimateLostSvc(check: LeakCheck): LostPerson[] {
  if (isManualSvcMonth(check.yearMonth)) return [];
  const db = getDb();
  const summary = computeMonthlySvcSummary(check.branchId, check.yearMonth);
  const counted = new Map<string, { dayAmount: number; totalMinutes: number }>();
  for (const r of summary.rows) for (const d of r.dailyBreakdown) if (!counted.has(d.date)) counted.set(d.date, { dayAmount: d.dayAmount, totalMinutes: d.totalMinutes });
  const brk = (db.prepare("SELECT break_threshold_minutes, break_deduction_minutes, long_shift_threshold_minutes, long_shift_break_minutes FROM payroll_settings LIMIT 1").get() as Parameters<typeof deductBreak>[1] | undefined)
    ?? { break_threshold_minutes: 300, break_deduction_minutes: 30, long_shift_threshold_minutes: 480, long_shift_break_minutes: 60 } as Parameters<typeof deductBreak>[1];
  const amountOf = (date: string) => (db.prepare("SELECT amount_baht AS a FROM daily_service_charge WHERE branch_id = ? AND date = ?").get(check.branchId, date) as { a: number } | undefined)?.a ?? 0;
  const minutesOf = (uid: number, date: string): number => {
    const from = new Date(`${date}T00:00:00+07:00`).toISOString(), to = new Date(`${date}T23:59:59.999+07:00`).toISOString();
    const es = db.prepare("SELECT user_id, ts, type FROM time_entries WHERE branch_id = ? AND user_id = ? AND ts >= ? AND ts <= ?").all(check.branchId, uid, from, to) as Array<{ user_id: number; ts: string; type: "in" | "out" }>;
    const total = pair(es).shifts.reduce((s, x) => s + x.durationMinutes, 0);
    return Math.min(SVC_MAX_NORMAL_MINUTES, deductBreak(total, brk).workedMinutes);
  };
  const people = new Map<number, LostPerson>();
  const add = (p: LeakPerson, date: string, kind: LostDay["kind"]) => {
    const unrostered = kind === "unrostered";
    const real = unrostered ? minutesOf(p.userId, date) : 0;
    const minutes = real > 0 ? real : SVC_MAX_NORMAL_MINUTES, assumed = real <= 0;
    const c = counted.get(date); const dayAmount = c?.dayAmount ?? amountOf(date);
    const base = c?.totalMinutes ?? 0;
    const amount = dayAmount > 0 ? Math.round(dayAmount * SVC_STAFF_SHARE_RATIO * (minutes / (base + minutes)) * 100) / 100 : 0;
    const e = people.get(p.userId) ?? { userId: p.userId, name: p.name, employeeCode: p.employeeCode, days: [], total: 0 };
    e.days.push({ date, kind, minutes, assumed, dayAmount, amount }); e.total = Math.round((e.total + amount) * 100) / 100;
    people.set(p.userId, e);
  };
  for (const u of check.unrostered) add(u, u.date, "unrostered");
  for (const m of check.missingPunch) add(m, m.date, "missing");
  return [...people.values()].map((p) => ({ ...p, days: p.days.sort((a, b) => a.date.localeCompare(b.date)) })).sort((a, b) => b.total - a.total);
}
