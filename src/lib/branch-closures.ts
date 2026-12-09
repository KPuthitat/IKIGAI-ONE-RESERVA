// When a branch is closed (owner 2026-12-09): the weekly closed weekdays (RESERVA settings) plus specific closed dates
// (branch_closed_dates, also set in RESERVA). One source for the customer booking form, the booking API, the sales forecast
// and the purchase quota — public holidays are NOT closures (a service business often sells more on them).
import { getDb } from "./db";
import { closedWeekdaysOf, listClosedDates } from "./purchase-quota";

export type ClosureKind = "weekly" | "date";
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Why the branch is closed on this date, or null when it is open. */
export function closureOn(branchId: number, iso: string): ClosureKind | null {
  if (!ISO.test(iso)) return null;
  if (closedWeekdaysOf(branchId).includes(new Date(`${iso}T00:00:00Z`).getUTCDay())) return "weekly";
  return getDb().prepare("SELECT 1 FROM branch_closed_dates WHERE branch_id = ? AND date = ?").get(branchId, iso) ? "date" : null;
}

/** The specific closed dates from `fromIso` on (for the customer form). */
export function closedDatesFrom(branchId: number, fromIso: string, days = 400): string[] {
  const end = new Date(new Date(`${fromIso}T00:00:00Z`).getTime() + days * 86400000).toISOString().slice(0, 10);
  return (getDb().prepare("SELECT date FROM branch_closed_dates WHERE branch_id = ? AND date BETWEEN ? AND ? ORDER BY date").all(branchId, fromIso, end) as Array<{ date: string }>).map((r) => r.date);
}

/** Bookings still alive on each date of a month (so whoever closes a day is warned). */
export function liveBookingsByDate(branchId: number, ym: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of getDb().prepare("SELECT booking_date AS d, COUNT(*) AS n FROM bookings WHERE branch_id = ? AND substr(booking_date,1,7) = ? AND status IN ('pending_review','confirmed','seated') GROUP BY booking_date").all(branchId, ym) as Array<{ d: string; n: number }>) out[r.d] = r.n;
  return out;
}

export { closedWeekdaysOf, listClosedDates };
