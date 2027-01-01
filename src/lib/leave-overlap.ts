// One person cannot file a second leave for a date that already has one, of any type (owner 2027-01-02: a 0.25-day leave followed by a full-day leave
// on the same date was counted twice, 1.25 days).
import { getDb } from "./db";

type Row = { id: number; date_from: string; date_to: string; days: number; hours: number | null; status: string };
const addDay = (ymd: string) => { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
/** What one date of a request weighs: a one-day request its days (or hours / 8), each date of a longer request a whole day. */
const perDate = (r: { days: number; hours: number | null; date_from: string; date_to: string }) => r.date_from === r.date_to ? (r.hours != null ? r.hours / 8 : r.days) : 1;

/** The first date in [from, to] that already has a leave request of this person (any type, whole or partial day, pending or approved); null when the dates are free.
 *  Owner 2027-01-02: no second leave on the same day, whatever the type — a wrong one is cancelled or corrected, not added to. */
export function leaveOverlap(userId: number, from: string, to: string, _days?: number, _hours?: number | null, excludeId?: number): { date: string; existing: Array<{ id: number; from: string; to: string; days: number; status: string }> } | null {
  const rows = getDb().prepare("SELECT id, date_from, date_to, days, hours, status FROM leave_requests WHERE user_id = ? AND status IN ('pending','approved') AND NOT (date_to < ? OR date_from > ?) AND id != ? ORDER BY date_from")
    .all(userId, from, to, excludeId ?? 0) as Row[];
  if (rows.length === 0) return null;
  const date = rows[0].date_from > from ? rows[0].date_from : from;
  const here = rows.filter((r) => r.date_from <= date && r.date_to >= date);
  return { date, existing: here.map((r) => ({ id: r.id, from: r.date_from, to: r.date_to, days: Math.round(perDate(r) * 100) / 100, status: r.status })) };
}

export const overlapMessage = (o: NonNullable<ReturnType<typeof leaveOverlap>>) =>
  `วันที่ ${o.date} มีใบลาอยู่แล้ว (${o.existing.map((e) => `${e.days} วัน${e.status === "pending" ? " รออนุมัติ" : " อนุมัติแล้ว"}`).join(", ")}) ยื่นลาซ้ำวันเดียวกันไม่ได้ ถ้าต้องการแก้ ให้ยกเลิกใบลาเดิมก่อนแล้วยื่นใหม่`;
