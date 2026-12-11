// การขอไม่พัก (ทำงานช่วงพัก) — owner 2026-09-13.
//
// พนักงานที่ไม่ต้องการพักในวันนั้น กดขอ "ทำงานช่วงพัก" ก่อนถึงเวลาพักของวันนั้น →
// หัวหน้า/แอดมินสาขา (หรือผู้ดูแลสูงสุด) อนุมัติ (อนุมัติย้อนหลังได้). วันที่อนุมัติแล้ว
// ระบบเงินเดือนจะ"ไม่หักเวลาพัก" ของวันนั้น เวลาพักที่คืนมาจึงถูกนับเป็นเวลาทำงาน และ
// ส่วนที่เกิน 8 ชม. จะจ่ายเป็นค่าล่วงเวลา (OT) — ทั้งประจำและพาร์ทไทม์. เลียนแบบ
// ot_requests: หนึ่งแถวต่อ (user, วัน) ยื่นซ้ำได้และรีเซ็ตเป็น pending.

import type Database from "better-sqlite3";
import { payCycleCheck } from "@/lib/pay-cycle-lock";
import {
  breakWindowForUserDate, scheduledShiftEndForUserDate
} from "@/lib/roster";

export type BreakSkipStatus = "pending" | "approved" | "rejected";

export type BreakSkipRow = {
  id: number;
  user_id: number;
  branch_id: number | null;
  work_date: string;
  break_label: string | null;
  reason: string | null;
  status: BreakSkipStatus;
  decided_by: number | null;
  decided_at: string | null;
  decision_note: string | null;
  created_at: string;
  /** 1 = filed after the break started / for a past day (needs a reason). */
  is_backdated: number;
  /** The part of the break actually worked ('HH:MM'); both NULL = the whole break. */
  from_time: string | null;
  until_time: string | null;
};

/** Today's date + wall-clock minutes in Asia/Bangkok. */
function bkkNow(): { date: string; minutes: number } {
  const b = new Date(Date.now() + 7 * 60 * 60 * 1000);
  return {
    date: b.toISOString().slice(0, 10),
    minutes: b.getUTCHours() * 60 + b.getUTCMinutes()
  };
}

export function hhmmToMin(hhmm: string | null | undefined): number | null {
  if (!hhmm) return null;
  const m = /^(\d{2}):(\d{2})/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export type CreateBreakSkipError =
  | "already_approved" | "no_active_branch" | "not_today" | "no_break"
  | "reason_required" | "not_worked" | "bad_range" | "pay_cycle_closed";

/** A past request is accepted for this long after the clock-out (owner 2026-12-09). */
export const BACKDATE_WINDOW_HOURS = 24;

export function prevDay(dateBkk: string): string {
  const d = new Date(`${dateBkk}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Epoch ms of the reference moment for the 24h window of `workDate`: the last
 * clock-out punch of that day (up to 36h after midnight, to cover late shifts),
 * else the scheduled shift end, else the end of the day.
 */
export function windowReferenceMs(db: Database.Database, userId: number, branchId: number, workDate: string): number {
  const dayStart = new Date(`${workDate}T00:00:00+07:00`).getTime();
  const row = db.prepare(
    "SELECT MAX(ts) AS tout FROM time_entries WHERE branch_id = ? AND user_id = ? AND type = 'out' AND ts >= ? AND ts <= ?"
  ).get(branchId, userId, new Date(dayStart).toISOString(), new Date(dayStart + 36 * 3600_000).toISOString()) as { tout: string | null };
  if (row.tout) return new Date(row.tout).getTime();
  const end = hhmmToMin(scheduledShiftEndForUserDate(userId, branchId, workDate));
  if (end != null) return dayStart + end * 60_000;
  return dayStart + 24 * 3600_000;
}

/**
 * File (or re-file) a "work through the break" request. Rules:
 *   • normal: work_date is TODAY and it is filed BEFORE the break starts — no
 *     reason needed.
 *   • backdated (owner 2026-12-09): after the break started, or for YESTERDAY,
 *     or ANY past day — no time limit (owner 2026-12-11). Needs a reason
 *     (≥5 chars), the person must have actually worked that day, and the row is
 *     flagged is_backdated so the approver sees it.
 *   • the day must have a scheduled break window at this branch.
 * One row per (user, work_date): a pending/rejected row is overwritten, an
 * already-approved day is locked. Returns the row id or a typed error.
 */
export function createBreakSkipRequest(
  db: Database.Database,
  args: { userId: number; workDate: string; branchId: number | null; reason: string | null; from?: string | null; until?: string | null }
): { id: number } | { error: CreateBreakSkipError } {
  if (args.branchId == null) return { error: "no_active_branch" };
  const now = bkkNow();
  if (args.workDate > now.date) return { error: "not_today" };   // never in advance of the day; any past day is allowed (owner 2026-12-11: no time limit)

  const cyc = payCycleCheck(db, { userId: args.userId, branchId: args.branchId, workDate: args.workDate, today: now.date });
  if (cyc.closed) return { error: "pay_cycle_closed" };
  const win = breakWindowForUserDate(args.userId, args.branchId, args.workDate);
  if (!win) return { error: "no_break" };
  const breakStartMin = hhmmToMin(win.start);
  const isPast = args.workDate !== now.date;
  const lateToday = !isPast && breakStartMin != null && now.minutes >= breakStartMin;
  const backdated = isPast || lateToday;
  if (backdated) {
    // Must have actually clocked in that day (a still-open shift counts).
    const dayStart = new Date(`${args.workDate}T00:00:00+07:00`).getTime();
    const worked = db.prepare(
      "SELECT 1 FROM time_entries WHERE branch_id = ? AND user_id = ? AND type = 'in' AND ts >= ? AND ts <= ? LIMIT 1"
    ).get(args.branchId, args.userId, new Date(dayStart).toISOString(), new Date(dayStart + 24 * 3600_000).toISOString());
    if (!worked) return { error: "not_worked" };
    if ((args.reason?.trim().length ?? 0) < 5) return { error: "reason_required" };
  }
  // Only part of the break worked (owner 2026-12-10)? Then the range must sit inside the break window; no range = the whole break.
  const rf = args.from?.trim() || null, ru = args.until?.trim() || null;
  if (rf || ru) {
    const a = hhmmToMin(rf), b = hhmmToMin(ru), ws = hhmmToMin(win.start), we = hhmmToMin(win.end);
    if (a == null || b == null || ws == null || we == null || b <= a || a < ws || b > we) return { error: "bad_range" };
  }
  const label = `${win.start}–${win.end}`;

  const existing = db.prepare(
    "SELECT id, status FROM break_skip_requests WHERE user_id = ? AND work_date = ?"
  ).get(args.userId, args.workDate) as { id: number; status: BreakSkipStatus } | undefined;
  if (existing?.status === "approved") return { error: "already_approved" };

  const reason = args.reason?.trim() || null;
  if (existing) {
    db.prepare(`
      UPDATE break_skip_requests
      SET branch_id = ?, break_label = ?, reason = ?, is_backdated = ?, from_time = ?, until_time = ?, status = 'pending',
          decided_by = NULL, decided_at = NULL, decision_note = NULL, created_at = ?
      WHERE id = ?
    `).run(args.branchId, label, reason, backdated ? 1 : 0, rf, ru, new Date().toISOString(), existing.id);
    return { id: existing.id };
  }
  const r = db.prepare(`
    INSERT INTO break_skip_requests (user_id, branch_id, work_date, break_label, reason, is_backdated, from_time, until_time, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
  `).run(args.userId, args.branchId, args.workDate, label, reason, backdated ? 1 : 0, rf, ru, new Date().toISOString());
  return { id: Number(r.lastInsertRowid) };
}

/** Approve / reject a pending request. True when a pending row changed. */
export function decideBreakSkip(
  db: Database.Database, id: number, deciderId: number, approve: boolean, note: string | null
): boolean {
  const r = db.prepare(`
    UPDATE break_skip_requests
    SET status = ?, decided_by = ?, decided_at = ?, decision_note = ?
    WHERE id = ? AND status = 'pending'
  `).run(approve ? "approved" : "rejected", deciderId, new Date().toISOString(), note, id);
  return r.changes > 0;
}

/** A staffer's own requests, newest first. */
export function listMyBreakSkips(db: Database.Database, userId: number, limit = 60): BreakSkipRow[] {
  return db.prepare(
    "SELECT * FROM break_skip_requests WHERE user_id = ? ORDER BY work_date DESC, id DESC LIMIT ?"
  ).all(userId, limit) as BreakSkipRow[];
}

export type BreakSkipWithName = BreakSkipRow & {
  display_name: string; title_prefix: string | null; branch_name: string | null;
};

/**
 * Pending (and optionally recently decided) requests for a reviewer. null
 * branchIds = super-admin (all branches); otherwise scope to those branches (a
 * NULL-branch row is visible to everyone).
 */
export function listBreakSkipsForReview(
  db: Database.Database, branchIds: number[] | null, includeDecided = false
): BreakSkipWithName[] {
  const statusClause = includeDecided ? "" : "AND e.status = 'pending'";
  let branchClause = "";
  const params: unknown[] = [];
  if (branchIds != null) {
    if (branchIds.length === 0) return [];
    branchClause = `AND (e.branch_id IS NULL OR e.branch_id IN (${branchIds.map(() => "?").join(",")}))`;
    params.push(...branchIds);
  }
  return db.prepare(`
    SELECT e.*, u.display_name, u.title_prefix, b.name AS branch_name
    FROM break_skip_requests e
    JOIN users u ON u.id = e.user_id
    LEFT JOIN branches b ON b.id = e.branch_id
    WHERE 1=1 ${statusClause} ${branchClause}
    ORDER BY (e.status = 'pending') DESC, e.work_date DESC, e.id DESC
    LIMIT 300
  `).all(...params) as BreakSkipWithName[];
}

/** Count of pending requests a reviewer can act on (for a nav badge). */
export function pendingBreakSkipCount(db: Database.Database, branchIds: number[] | null): number {
  if (branchIds != null && branchIds.length === 0) return 0;
  const branchClause = branchIds != null
    ? `AND (branch_id IS NULL OR branch_id IN (${branchIds.map(() => "?").join(",")}))` : "";
  const params = branchIds ?? [];
  return (db.prepare(
    `SELECT COUNT(*) AS c FROM break_skip_requests WHERE status = 'pending' ${branchClause}`
  ).get(...params) as { c: number }).c;
}

// NOTE: the payroll engine reads approved break-skip dates with inline SQL in
// computePayrollPeriod / recomputeLine (same style as ot_requests), so no
// month/range helper lives here.
