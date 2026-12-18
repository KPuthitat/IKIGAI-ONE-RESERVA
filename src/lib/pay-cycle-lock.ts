// Backdated requests may not go past the pay cycle (owner 2026-12-11): once the pay date of the cycle that covers a work day has passed (or its payroll
// round is finalized / paid), the company does not pay retroactively — so an OT / break-skip request for that day is refused up front, and the staff form
// says so as soon as such a date is picked.
//
// The cycle is the person's own: weekly (Mon–Sun, paid on the company's pay weekday after the week ends) or monthly (the calendar month, paid on the 5th
// of the next month) — by users.pay_cycle, else full-timers monthly and part-timers weekly. A real payroll_periods row that covers the day (same cycle,
// not cancelled) overrides the computed pay date, and a finalized / paid one closes the day at once.

import type Database from "better-sqlite3";

export type PayCycleCheck = { closed: boolean; payDate: string; periodStart: string; periodEnd: string; cycle: "weekly" | "monthly" };

const DAY = 86400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const utc = (d: string) => new Date(`${d}T00:00:00Z`).getTime();
const TH_MON = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
export const thDate = (d: string): string => { const [y, m, day] = d.split("-").map(Number); return `${day} ${TH_MON[m - 1]} ${y + 543}`; };

export function payCycleClosedMessage(c: Pick<PayCycleCheck, "payDate">): string {
  return `เกินรอบจ่ายแล้ว — วันนั้นอยู่ในรอบที่จ่ายไปเมื่อ ${thDate(c.payDate)} บริษัทไม่จ่ายย้อนหลัง จึงขอ OT ย้อนหลังไม่ได้`;
}

/** Which cycle covers `workDate` for this person and when it is paid; `closed` when that pay date is before `today` or the round is already finalized / paid. */
export function payCycleCheck(db: Database.Database, a: { userId: number; branchId: number | null; workDate: string; today: string }): PayCycleCheck {
  const u = db.prepare("SELECT employment_type AS et, pay_cycle AS pc FROM users WHERE id = ?").get(a.userId) as { et: string | null; pc: string | null } | undefined;
  const cycle: "weekly" | "monthly" = u?.pc === "monthly" ? "monthly" : u?.pc === "weekly" ? "weekly" : u?.et === "ft" ? "monthly" : "weekly";

  let periodStart: string, periodEnd: string, payDate: string;
  if (cycle === "monthly") {
    const [y, m] = a.workDate.split("-").map(Number);
    periodStart = `${a.workDate.slice(0, 7)}-01`;
    periodEnd = iso(Date.UTC(y, m, 0));
    const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
    payDate = `${ny}-${String(nm).padStart(2, "0")}-05`;
  } else {
    const dow = new Date(utc(a.workDate)).getUTCDay();                 // 0 = Sunday
    const monday = utc(a.workDate) - ((dow + 6) % 7) * DAY;
    periodStart = iso(monday); periodEnd = iso(monday + 6 * DAY);
    const co = a.branchId == null ? undefined : db.prepare("SELECT c.pay_cycle_weekday AS d FROM branches b JOIN companies c ON c.id = b.company_id WHERE b.id = ?").get(a.branchId) as { d: number | null } | undefined;
    const wd = co?.d != null && co.d >= 0 && co.d <= 6 ? co.d : 1;     // company pay weekday, default Monday
    payDate = iso(monday + 6 * DAY + (wd === 0 ? 7 : wd) * DAY);       // the first such weekday after the Sunday that ends the week
  }

  // a real round for this cycle overrides the computed pay date; a finalized / paid one closes the day outright
  const real = db.prepare(
    `SELECT pay_date, status FROM payroll_periods WHERE cycle = ? AND status != 'cancelled' AND period_start <= ? AND period_end >= ? ORDER BY (status IN ('finalized','paid')) DESC, id LIMIT 1`
  ).get(cycle, a.workDate, a.workDate) as { pay_date: string | null; status: string } | undefined;
  if (real?.pay_date) payDate = real.pay_date;
  const sealed = real?.status === "finalized" || real?.status === "paid";
  return { closed: sealed || payDate < a.today, payDate, periodStart, periodEnd, cycle };
}
