// One OT form (owner 2026-12-09): before the shift / after the shift / through the
// break. The system — not the staffer — decides whether the request is in ADVANCE
// or BACKDATED from the date and time they enter:
//   • advance  : the work has not started yet → no reason needed.
//   • backdated: the work already happened (past day, or the window has begun) →
//     a reason (≥5 chars) is required, the person must have clocked in that day,
//     and it must be within 24h of that day's clock-out.
// Both need approval. Before/after go to ot_requests (early / late segment), the
// break goes to break_skip_requests; the existing approval + payroll flows apply.

import type Database from "better-sqlite3";
import { effectiveShiftStartForUserDate, scheduledShiftEndForUserDate } from "@/lib/roster";
import { isWorkDateInPaidPeriod } from "@/lib/paid-period-lock";
import { payCycleCheck, payCycleClosedMessage } from "@/lib/pay-cycle-lock";
import { estimateOt, otBudget } from "@/lib/ot-budget";
import { classifyOtQuota, otMonthCut, OT_BUDGET_CUT_MESSAGE, type OtQuotaKind } from "@/lib/ot-quota";
import {
  createBreakSkipRequest
} from "@/lib/break-skip";

import { otTiming, type OtKind, type OtTiming } from "@/lib/ot-timing";
export { otTiming };
export type { OtKind, OtTiming };

export type OtFileError =
  | "no_active_branch" | "too_far" | "period_paid" | "pay_cycle_closed" | "ot_budget_cut" | "bad_time" | "no_ot" | "no_shift"
  | "reason_required" | "not_worked" | "bad_break_range" | "already_approved" | "no_break" | "break_date";

export const OT_FILE_MESSAGES: Record<OtFileError, string> = {
  no_active_branch: "ยังไม่ได้เลือกสาขา — กรุณาลงเวลาเข้างานก่อน",
  too_far: "ขอล่วงหน้าได้ไม่เกิน 30 วัน",
  period_paid: "วันนั้นอยู่ในรอบเงินเดือนที่จ่ายแล้ว ขอไม่ได้",
  pay_cycle_closed: "เกินรอบจ่ายแล้ว — บริษัทไม่จ่าย OT ย้อนหลัง จึงขอไม่ได้",
  ot_budget_cut: OT_BUDGET_CUT_MESSAGE,
  bad_time: "กรอกเวลาให้ครบและถูกต้อง",
  no_ot: "เวลาที่ขอยังไม่เกินเวลาตามตาราง — ไม่มี OT ให้คิด",
  no_shift: "วันนั้นไม่มีกะในตาราง",
  reason_required: "ขอย้อนหลังต้องใส่เหตุผล (อย่างน้อย 5 ตัวอักษร)",
  not_worked: "ไม่พบการลงเวลาเข้างานของวันนั้น",
  bad_break_range: "ช่วงที่ทำงานต้องอยู่ภายในเวลาพัก (เริ่มก่อนสิ้นสุด)",
  already_approved: "วันนั้นได้รับอนุมัติแล้ว",
  no_break: "วันนั้นไม่มีเวลาพักในตารางเวร",
  break_date: "ช่วงพักขอล่วงหน้าไม่ได้ — ขอได้เฉพาะวันนี้หรือย้อนหลัง"
};

export type OtFileResult =
  | { ok: true; timing: OtTiming; estCost: number | null; overBudget: boolean; overQuota: OtQuotaKind | null }
  | { ok: false; error: OtFileError; message?: string };

function bkkNow(): { date: string; minutes: number } {
  const b = new Date(Date.now() + 7 * 3600_000);
  return { date: b.toISOString().slice(0, 10), minutes: b.getUTCHours() * 60 + b.getUTCMinutes() };
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function fileOtRequest(
  db: Database.Database,
  a: { userId: number; branchId: number | null; kind: OtKind; workDate: string; from?: string | null; until?: string | null; reason?: string | null }
): OtFileResult {
  if (a.branchId == null) return { ok: false, error: "no_active_branch" };
  const branchId = a.branchId;
  const now = bkkNow();
  const horizon = new Date(new Date(`${now.date}T00:00:00Z`).getTime() + 30 * 86400_000).toISOString().slice(0, 10);
  if (a.workDate > horizon) return { ok: false, error: "too_far" };
  if (isWorkDateInPaidPeriod(db, a.userId, a.workDate)) return { ok: false, error: "period_paid" };
  const cyc = payCycleCheck(db, { userId: a.userId, branchId, workDate: a.workDate, today: now.date });
  if (cyc.closed) return { ok: false, error: "pay_cycle_closed", message: payCycleClosedMessage(cyc) };

  const reason = a.reason?.trim() || null;

  if (a.kind === "break") {
    if (a.workDate > now.date) return { ok: false, error: "break_date" };
    const r = createBreakSkipRequest(db, { userId: a.userId, workDate: a.workDate, branchId, reason, from: a.from ?? null, until: a.until ?? null });
    if ("error" in r) {
      const map: Record<string, OtFileError> = {
        already_approved: "already_approved", no_break: "no_break",
        reason_required: "reason_required", not_worked: "not_worked", not_today: "break_date", pay_cycle_closed: "pay_cycle_closed", no_active_branch: "no_active_branch", bad_range: "bad_break_range"
      };
      return { ok: false, error: map[r.error] ?? "bad_time" };
    }
    const row = db.prepare("SELECT is_backdated b FROM break_skip_requests WHERE id = ?").get(r.id) as { b: number };
    return { ok: true, timing: row.b ? "backdated" : "advance", estCost: null, overBudget: false, overQuota: null };
  }

  const from = a.kind === "before" ? (a.from ?? null) : null;
  const until = a.kind === "after" ? (a.until ?? null) : null;
  if (a.kind === "before" && !(from && HHMM.test(from))) return { ok: false, error: "bad_time" };
  if (a.kind === "after" && !(until && HHMM.test(until))) return { ok: false, error: "bad_time" };

  const shiftStart = effectiveShiftStartForUserDate(a.userId, branchId, a.workDate);
  const shiftEnd = scheduledShiftEndForUserDate(a.userId, branchId, a.workDate);
  if (a.kind === "after" && shiftEnd && until! <= shiftEnd) return { ok: false, error: "no_ot" };
  if (a.kind === "before" && shiftStart && from! >= shiftStart) return { ok: false, error: "no_ot" };

  const timing = otTiming({
    kind: a.kind, workDate: a.workDate, todayBkk: now.date, nowMinutes: now.minutes,
    from, until, shiftStart, breakStart: null
  });
  if (timing === "backdated") {
    const dayStart = new Date(`${a.workDate}T00:00:00+07:00`).getTime();
    const worked = db.prepare(
      "SELECT 1 FROM time_entries WHERE branch_id = ? AND user_id = ? AND type = 'in' AND ts >= ? AND ts <= ? LIMIT 1"
    ).get(branchId, a.userId, new Date(dayStart).toISOString(), new Date(dayStart + 24 * 3600_000).toISOString());
    if (!worked) return { ok: false, error: "not_worked" };
    if ((reason?.length ?? 0) < 5) return { ok: false, error: "reason_required" };
  }

  // Labour budget gone for the month → the request is cut before it is even filed (an executive may still open it as a special case).
  try {
    const est0 = estimateOt(a.userId, branchId, a.workDate, from, until);
    if (otMonthCut({ userId: a.userId, branchId, workDate: a.workDate, estCost: est0.cost, todayIso: now.date })) return { ok: false, error: "ot_budget_cut", message: OT_BUDGET_CUT_MESSAGE };
  } catch (e) { console.warn("[ot-file] budget cut check failed:", e); }

  const nowIso = new Date().toISOString();
  const back = timing === "backdated" ? 1 : 0;
  const backReason = back ? reason : null;
  if (a.kind === "after") {
    db.prepare(`
      INSERT INTO ot_requests (user_id, branch_id, work_date, requested_until, status, created_at, is_backdated, backdate_reason)
      VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)
      ON CONFLICT (user_id, work_date) DO UPDATE SET
        requested_until = excluded.requested_until, branch_id = excluded.branch_id,
        status = 'pending', decided_by = NULL, decided_at = NULL,
        is_backdated = MAX(ot_requests.is_backdated, excluded.is_backdated),
        backdate_reason = COALESCE(excluded.backdate_reason, ot_requests.backdate_reason)
    `).run(a.userId, branchId, a.workDate, until, nowIso, back, backReason);
  } else {
    // early-only: requested_until '' = no late segment (same convention as admin add).
    db.prepare(`
      INSERT INTO ot_requests (user_id, branch_id, work_date, requested_until, requested_from, status, early_status, created_at, is_backdated, backdate_reason)
      VALUES (?, ?, ?, '', ?, 'pending', 'pending', ?, ?, ?)
      ON CONFLICT (user_id, work_date) DO UPDATE SET
        requested_from = excluded.requested_from, branch_id = excluded.branch_id,
        early_status = 'pending', decided_by = NULL, decided_at = NULL,
        is_backdated = MAX(ot_requests.is_backdated, excluded.is_backdated),
        backdate_reason = COALESCE(excluded.backdate_reason, ot_requests.backdate_reason)
    `).run(a.userId, branchId, a.workDate, from, nowIso, back, backReason);
  }

  // Cost vs the OT budget — flagged for the approver, never blocks the staffer.
  let estCost: number | null = null, over = false, quotaKind: OtQuotaKind | null = null;
  try {
    const est = estimateOt(a.userId, branchId, a.workDate, from, until);
    const bud = otBudget(branchId, a.workDate.slice(0, 7), now.date);
    estCost = est.cost;
    over = bud.headroom != null && est.cost > bud.headroom;
    db.prepare("UPDATE ot_requests SET est_cost = ?, over_budget = ?, over_budget_reason = NULL WHERE user_id = ? AND work_date = ?")
      .run(est.cost, over ? 1 : 0, a.userId, a.workDate);
    // over the day's quota / the month's OT envelope → an executive must approve (the request is still accepted)
    quotaKind = classifyOtQuota(branchId, a.workDate, est.cost, now.date, a.userId).kind;
    db.prepare("UPDATE ot_requests SET over_quota = ?, over_quota_kind = ? WHERE user_id = ? AND work_date = ?").run(quotaKind ? 1 : 0, quotaKind, a.userId, a.workDate);
  } catch (e) { console.warn("[ot-file] budget stamp failed:", e); }
  return { ok: true, timing, estCost, overBudget: over, overQuota: quotaKind };
}
