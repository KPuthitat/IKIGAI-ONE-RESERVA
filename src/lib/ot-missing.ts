// Days the person stayed past the end of their shift but has NO overtime request (owner 2026-12-13): offered as "ขออนุมัติย้อนหลัง".
// The window is the pay-cycle rule (a closed cycle / paid period cannot be filed), not a fixed number of days.
import type Database from "better-sqlite3";
import { scheduledShiftEndForUserDate } from "@/lib/roster";
import { isWorkDateInPaidPeriod } from "@/lib/paid-period-lock";
import { payCycleCheck } from "@/lib/pay-cycle-lock";

export type MissingOtDay = { date: string; shiftEnd: string; actualOut: string };
const hhmm = (s: string) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
const GRACE_MIN = 5;

export function daysWithoutOtRequest(db: Database.Database, a: { userId: number; branchId: number; today: string; lookbackDays?: number }): MissingOtDay[] {
  const out: MissingOtDay[] = [];
  const have = db.prepare("SELECT 1 FROM ot_requests WHERE user_id = ? AND work_date = ? AND requested_until != '' AND status IN ('pending','approved')");
  const lastOut = db.prepare("SELECT MAX(ts) t FROM time_entries WHERE branch_id = ? AND user_id = ? AND type = 'out' AND ts >= ? AND ts < ?");
  for (let n = 1; n <= (a.lookbackDays ?? 31); n++) {
    const date = new Date(new Date(`${a.today}T00:00:00Z`).getTime() - n * 86400_000).toISOString().slice(0, 10);
    const end = scheduledShiftEndForUserDate(a.userId, a.branchId, date);
    if (!end) continue;
    const t0 = new Date(`${date}T00:00:00+07:00`).getTime();
    const t = (lastOut.get(a.branchId, a.userId, new Date(t0).toISOString(), new Date(t0 + 86400_000).toISOString()) as { t: string | null }).t;
    if (!t) continue;
    const b = new Date(new Date(t).getTime() + 7 * 3600_000);
    const outHH = `${String(b.getUTCHours()).padStart(2, "0")}:${String(b.getUTCMinutes()).padStart(2, "0")}`;
    if (hhmm(outHH) <= hhmm(end) + GRACE_MIN) continue;
    if (have.get(a.userId, date)) continue;
    if (isWorkDateInPaidPeriod(db, a.userId, date)) continue;
    if (payCycleCheck(db, { userId: a.userId, branchId: a.branchId, workDate: date, today: a.today }).closed) continue;
    out.push({ date, shiftEnd: end, actualOut: outHH });
  }
  return out;
}
