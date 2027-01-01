// One person cannot have more than a whole day of leave on the same date (owner 2027-01-02: a 0.25-day leave followed by a full-day leave on the same date
// was counted twice, 1.25 days). Partial-day requests may share a date as long as they add up to at most one day.
import { getDb } from "./db";

type Row = { id: number; date_from: string; date_to: string; days: number; hours: number | null; status: string };
const addDay = (ymd: string) => { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
/** What one date of a request weighs: a one-day request its days (or hours / 8), each date of a longer request a whole day. */
const perDate = (r: { days: number; hours: number | null; date_from: string; date_to: string }) => r.date_from === r.date_to ? (r.hours != null ? r.hours / 8 : r.days) : 1;

/** The first date in [from, to] where the new request would push the person over one day of leave, with the requests already there; null when fine. */
export function leaveOverlap(userId: number, from: string, to: string, days: number, hours: number | null, excludeId?: number): { date: string; existing: Array<{ id: number; from: string; to: string; days: number; status: string }> } | null {
  const rows = getDb().prepare("SELECT id, date_from, date_to, days, hours, status FROM leave_requests WHERE user_id = ? AND status IN ('pending','approved') AND NOT (date_to < ? OR date_from > ?) AND id != ?")
    .all(userId, from, to, excludeId ?? 0) as Row[];
  if (rows.length === 0) return null;
  const mine = perDate({ days, hours, date_from: from, date_to: to });
  for (let d = from; d <= to; d = addDay(d)) {
    const here = rows.filter((r) => r.date_from <= d && r.date_to >= d);
    if (here.length === 0) continue;
    if (here.reduce((t, r) => t + perDate(r), mine) > 1.0001) return { date: d, existing: here.map((r) => ({ id: r.id, from: r.date_from, to: r.date_to, days: Math.round(perDate(r) * 100) / 100, status: r.status })) };
  }
  return null;
}

export const overlapMessage = (o: NonNullable<ReturnType<typeof leaveOverlap>>) =>
  `วันที่ ${o.date} มีใบลาอยู่แล้ว (${o.existing.map((e) => `${e.days} วัน${e.status === "pending" ? " รออนุมัติ" : ""}`).join(", ")}) รวมกับใบนี้เกิน 1 วัน ถ้าต้องการแก้ ให้ยกเลิกใบลาเดิมก่อน`;
