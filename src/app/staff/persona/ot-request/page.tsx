// /staff/persona/ot-request — ฟอร์มเดียวขอทำงานล่วงเวลา (owner 2026-12-09): ก่อนเข้างาน / หลังเลิกงาน /
// ช่วงพัก. ระบบแยกเองว่าเป็น "ล่วงหน้า" หรือ "ย้อนหลัง" จากวันและเวลาที่กรอก. ทั้งสองแบบต้องอนุมัติ;
// ย้อนหลังต้องใส่เหตุผล และห้ามเกินรอบจ่าย (บริษัทไม่จ่ายย้อนหลัง).
import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { breakWindowForUserDate, effectiveShiftStartForUserDate, scheduledShiftEndForUserDate } from "@/lib/roster";
import { payCycleCheck, payCycleClosedMessage } from "@/lib/pay-cycle-lock";
import { canFileOtBatch } from "@/lib/ot-batch";
import { daysWithoutOtRequest } from "@/lib/ot-missing";
import OtMissingList from "./OtMissingList";
import OtRequestClient, { type DayInfo, type MyRow } from "./OtRequestClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ขอทำงานล่วงเวลา · PERSONA" };

export default function StaffOtRequestPage() {
  const user = requireUser();
  const db = getDb();
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const branchId = user.activeBranchId ?? null;
  const shift = (n: number) => new Date(new Date(`${today}T00:00:00Z`).getTime() + n * 86400_000).toISOString().slice(0, 10);

  const days: DayInfo[] = [];
  if (branchId != null) {
    for (let n = -120; n <= 14; n++) {
      const date = shift(n);
      const br = breakWindowForUserDate(user.id, branchId, date);
      days.push({
        date,
        shiftStart: effectiveShiftStartForUserDate(user.id, branchId, date),
        shiftEnd: scheduledShiftEndForUserDate(user.id, branchId, date),
        breakStart: br?.start ?? null,
        breakEnd: br?.end ?? null,
        closedMessage: (() => { const c = payCycleCheck(db, { userId: user.id, branchId, workDate: date, today }); return c.closed ? payCycleClosedMessage(c) : null; })()
      });
    }
  }

  const since = shift(-120);
  const ot = db.prepare(
    `SELECT work_date, requested_from, requested_until, status, early_status, is_backdated, backdate_reason, est_cost, note
       FROM ot_requests WHERE user_id = ? AND work_date >= ? ORDER BY work_date DESC LIMIT 40`
  ).all(user.id, since) as Array<{ work_date: string; requested_from: string | null; requested_until: string; status: string; early_status: string | null; is_backdated: number; backdate_reason: string | null; est_cost: number | null; note: string | null }>;
  const bs = db.prepare(
    `SELECT work_date, break_label, status, is_backdated, reason, from_time, until_time FROM break_skip_requests WHERE user_id = ? AND work_date >= ? ORDER BY work_date DESC LIMIT 40`
  ).all(user.id, since) as Array<{ work_date: string; break_label: string | null; status: string; is_backdated: number; reason: string | null; from_time: string | null; until_time: string | null }>;

  const missing = branchId != null ? daysWithoutOtRequest(db, { userId: user.id, branchId, today }) : [];
  const mine: MyRow[] = [];
  for (const r of ot) {
    if (r.requested_from) mine.push({ key: `e${r.work_date}`, date: r.work_date, kind: "before", detail: `เข้า ${r.requested_from}`, status: r.early_status ?? "pending", backdated: !!r.is_backdated, reason: r.backdate_reason, cost: r.est_cost, rejectReason: r.note });
    if (r.requested_until) mine.push({ key: `l${r.work_date}`, date: r.work_date, kind: "after", detail: `ออก ${r.requested_until}`, status: r.status, backdated: !!r.is_backdated, reason: r.backdate_reason, cost: r.est_cost, rejectReason: r.note });
  }
  for (const r of bs) mine.push({ key: `b${r.work_date}`, date: r.work_date, kind: "break", detail: r.from_time && r.until_time ? `ทำช่วงพัก ${r.from_time}–${r.until_time} (พัก ${r.break_label ?? ""})` : `ไม่พัก ${r.break_label ?? ""}`, status: r.status, backdated: !!r.is_backdated, reason: r.reason, cost: null });
  mine.sort((a, b) => (a.date < b.date ? 1 : -1));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-slate-800">ขอทำงานล่วงเวลา</h1>
        <Link href="/staff/persona" className="text-sm text-brand hover:underline">← ลงเวลา</Link>
      </div>
      <p className="text-sm text-slate-500 -mt-2">
        ฟอร์มเดียวสำหรับค่าล่วงเวลา ก่อนเข้างาน หลังเลิกงาน และช่วงพัก — ขอล่วงหน้าได้ ขอย้อนหลังได้ <b>ตราบที่ยังไม่เกินรอบจ่าย</b> ของวันนั้น (บริษัทไม่จ่ายย้อนหลัง)
        ทั้งสองแบบต้องให้หัวหน้าอนุมัติ ส่วนย้อนหลังต้องใส่เหตุผลด้วย
      </p>
      {canFileOtBatch(user, branchId) && (
        <Link href="/staff/persona/ot-batch" className="card flex items-center justify-between text-sm font-medium text-brand">
          <span>หัวหน้างาน: ขอทำงานล่วงเวลาให้ทีม</span><span aria-hidden>→</span>
        </Link>
      )}
      <OtMissingList days={missing} />
      <OtRequestClient days={days} mine={mine} today={today} hasActiveBranch={branchId != null} />
    </div>
  );
}
