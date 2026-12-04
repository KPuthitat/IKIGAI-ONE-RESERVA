// Paid-period lock for staff-filed time requests (owner 2026-12-04, policy
// "การลงเวลาเข้าออกงานอย่างมีวินัย" ข้อ 5): once a payroll period that covers a
// day has been marked PAID (ทำจ่าย, staff notified on LINE), the staff member can
// no longer file a time certification or an OT request for that day. Anything
// not filed before payout counts as waived.
//
// Scoped to periods the person actually has a payroll line in, so another
// branch's paid round never locks someone who wasn't paid in it.

import type Database from "better-sqlite3";

export const PAID_PERIOD_LOCKED_MESSAGE =
  "รอบเงินเดือนที่ครอบคลุมวันนี้ทำจ่ายไปแล้ว — ยื่นรับรองเวลาหรือขอค่าล่วงเวลาย้อนหลังไม่ได้ (ถือว่าพนักงานประสงค์ไม่รับ)";

/** True when `workDate` (YYYY-MM-DD, Bangkok) falls inside a PAID payroll period
 *  in which `userId` has a payroll line. */
export function isWorkDateInPaidPeriod(db: Database.Database, userId: number, workDate: string): boolean {
  const row = db.prepare(
    `SELECT 1 FROM payroll_periods p
       JOIN payroll_lines l ON l.period_id = p.id
      WHERE l.user_id = ? AND p.status = 'paid'
        AND p.period_start <= ? AND p.period_end >= ?
      LIMIT 1`
  ).get(userId, workDate, workDate);
  return !!row;
}
