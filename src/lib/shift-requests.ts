// Shift-change requests (owner 2026-06-05) — staff ask to add a working
// day (PT extra shift) or swap a day off for another (FT taking a day off
// without spending leave). v1 is RECORD + NOTIFY only: approval does not
// touch the roster or pay engine — an admin reflects it in the roster
// manually. Approval is by the same people who approve leave (a branch
// supervisor / admin); for v1 we keep the lifecycle simple (pending →
// approved/rejected/cancelled) without the leave system's escalation
// cron — the request shows in the admin review list until actioned.

import { markPendingEdit } from "./roster-lock";
import { getDb } from "./db";
import { sendLinePush } from "./line";
import { getPlatformChannel, isChannelReady } from "./messaging-channels";
import { notifyHrShiftRequest } from "./approval-notify";
import { nameWithPrefix } from "./name";
import { upsertAssignment, recordPublish, occupiedPositionIdsOnDate, userPositionOnDate } from "./roster";
import { recomputeLine } from "./payroll-compute";

export type ShiftRequestKind = "extra_shift" | "swap" | "change_shift";
export type ShiftRequestStatus = "pending" | "approved" | "rejected" | "cancelled";

export type ShiftRequestRow = {
  id: number;
  user_id: number;
  branch_id: number | null;
  kind: ShiftRequestKind;
  work_date: string;
  off_date: string | null;
  note: string | null;
  status: ShiftRequestStatus;
  ref_no: string | null;
  decided_by: number | null;
  decided_at: string | null;
  decision_note: string | null;
  created_at: string;
  // Staff-chosen slot for an extra shift (owner 2026-07-31) — nullable.
  position_id: number | null;
  shift_code_id: number | null;
  // change_shift only — the shift the person was rostered on when asking
  from_shift_code_id: number | null;
};

/** Extra display fields joined for the request lists (position + shift labels). */
export type ShiftRequestLabels = {
  position_title: string | null;
  shift_code: string | null;
  shift_name: string | null;
  from_shift_code: string | null;
};

const KIND_TH: Record<ShiftRequestKind, string> = {
  extra_shift: "ขอเพิ่มกะ",
  swap: "ขอสลับวันหยุด",
  change_shift: "ขอเปลี่ยนกะในวัน"
};

function bkkMonth(): string {
  return new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7).replace("-", "");
}

/** Best-effort LINE push to a single user's bound LINE id via the platform OA. */
function pushToUser(userId: number, text: string): void {
  try {
    const row = getDb().prepare("SELECT line_user_id FROM users WHERE id = ?")
      .get(userId) as { line_user_id: string | null } | undefined;
    const to = row?.line_user_id;
    if (!to) return;
    const ch = getPlatformChannel();
    if (!isChannelReady(ch) || !ch?.channel_token) return;
    void sendLinePush(ch.channel_token, { to, messages: [{ type: "text", text }] })
      .catch((e) => console.warn("[shift-req] push failed", e));
  } catch (e) {
    console.warn("[shift-req] push threw", e);
  }
}

/** Create a pending shift-change request + notify the staff's manager. */
export function createShiftRequest(
  actor: { id: number; activeBranchId: number | null },
  data: {
    kind: ShiftRequestKind; work_date: string; off_date: string | null; note: string | null;
    // Staff-chosen slot — only meaningful for extra_shift (owner 2026-07-31).
    position_id?: number | null; shift_code_id?: number | null;
    // change_shift: the shift on the roster that day (the position stays, the shift changes)
    from_shift_code_id?: number | null;
  }
): { id: number; ref_no: string } {
  const db = getDb();
  const withSlot = data.kind === "extra_shift" || data.kind === "change_shift";
  const posId = withSlot ? (data.position_id ?? null) : null;
  const shiftId = withSlot ? (data.shift_code_id ?? null) : null;
  const fromShiftId = data.kind === "change_shift" ? (data.from_shift_code_id ?? null) : null;
  const info = db.prepare(`
    INSERT INTO shift_change_requests
      (user_id, branch_id, kind, work_date, off_date, note, position_id, shift_code_id, from_shift_code_id, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', CURRENT_TIMESTAMP)
  `).run(
    actor.id, actor.activeBranchId ?? null, data.kind,
    data.work_date, data.kind === "swap" ? data.off_date : null, data.note,
    posId, shiftId, fromShiftId
  );
  const id = Number(info.lastInsertRowid);
  const ref_no = `SC${bkkMonth()}-${id}`;
  db.prepare("UPDATE shift_change_requests SET ref_no = ? WHERE id = ?").run(ref_no, id);

  // Notify the requester's direct manager (if any) so they can review.
  const mgr = db.prepare(
    "SELECT reports_to_user_id FROM users WHERE id = ?"
  ).get(actor.id) as { reports_to_user_id: number | null } | undefined;
  const me = db.prepare("SELECT display_name, title_prefix FROM users WHERE id = ?")
    .get(actor.id) as { display_name: string; title_prefix: string | null } | undefined;
  // Owner 2026-06-06: shift-change is personal — notify requester (DM)
  // + HR group only. Do NOT DM the manager separately; managers are in
  // the HR group and will see the request there.
  const myName = nameWithPrefix(me?.title_prefix ?? null, me?.display_name ?? "พนักงาน");
  void notifyHrShiftRequest({
    name: myName,
    refNo: ref_no,
    kind: data.kind,
    workDate: data.work_date,
    offDate: data.off_date ?? null,
    shiftChange: data.kind === "change_shift" ? shiftChangeText(fromShiftId, shiftId) : null
  }).catch((e) => console.warn("[shift-req] HR notify failed", e));
  // DM the requester — acknowledgement that their request was received.
  const kindLabel = KIND_TH[data.kind];
  const when = data.kind === "swap"
    ? `หยุด ${data.off_date} ทำงานแทน ${data.work_date}`
    : data.kind === "change_shift"
      ? `วันที่ ${data.work_date} · ${shiftChangeText(fromShiftId, shiftId)}`
      : `ทำงานเพิ่ม ${data.work_date}`;
  pushToUser(
    actor.id,
    `คำขอเปลี่ยนเวลางาน${kindLabel ? " (" + kindLabel + ")" : ""} ${ref_no ? "[" + ref_no + "]" : ""}\n${when}\nส่งคำขอแล้ว — รอหัวหน้างานอนุมัติในกลุ่ม HR`
  );
  return { id, ref_no };
}

/** "เปลี่ยนจากกะ 11:00 เป็นกะ 16:00" for a change_shift request. */
export function shiftChangeText(fromId: number | null, toId: number | null): string {
  const lab = (id: number | null) => {
    if (id == null) return "—";
    const r = getDb().prepare("SELECT code, name FROM shift_codes WHERE id = ?").get(id) as { code: string; name: string | null } | undefined;
    return r ? `${r.code}${r.name ? ` (${r.name})` : ""}` : "—";
  };
  return `เปลี่ยนจากกะ ${lab(fromId)} เป็นกะ ${lab(toId)}`;
}

/** The work shift a person is rostered on for a day (any position) — what a change_shift request starts from. */
export function currentWorkAssignment(branchId: number, userId: number, date: string): { position_id: number; shift_code_id: number } | undefined {
  return getDb().prepare(`
    SELECT ra.position_id, ra.shift_code_id FROM roster_assignments ra JOIN shift_codes sc ON sc.id = ra.shift_code_id
    WHERE ra.branch_id = ? AND ra.user_id = ? AND ra.assignment_date = ? AND sc.kind = 'work' ORDER BY ra.position_id LIMIT 1
  `).get(branchId, userId, date) as { position_id: number; shift_code_id: number } | undefined;
}

/** A staff member's own requests (newest first). */
export function listMyShiftRequests(userId: number): Array<ShiftRequestRow & ShiftRequestLabels> {
  return getDb().prepare(`
    SELECT r.*, p.title AS position_title, sc.code AS shift_code, sc.name AS shift_name, fsc.code AS from_shift_code
    FROM shift_change_requests r
    LEFT JOIN roster_positions p ON p.id = r.position_id
    LEFT JOIN shift_codes sc ON sc.id = r.shift_code_id
    LEFT JOIN shift_codes fsc ON fsc.id = r.from_shift_code_id
    WHERE r.user_id = ? ORDER BY r.created_at DESC LIMIT 100
  `).all(userId) as Array<ShiftRequestRow & ShiftRequestLabels>;
}

/** Pending requests for a branch — drives the admin review list. */
export function listPendingShiftRequests(branchId: number): Array<ShiftRequestRow & ShiftRequestLabels & {
  employee_name: string; title_prefix: string | null; employment_type: string | null;
}> {
  return getDb().prepare(`
    SELECT r.*, u.display_name AS employee_name, u.title_prefix, u.employment_type,
           p.title AS position_title, sc.code AS shift_code, sc.name AS shift_name, fsc.code AS from_shift_code
    FROM shift_change_requests r
    JOIN users u ON u.id = r.user_id
    LEFT JOIN roster_positions p ON p.id = r.position_id
    LEFT JOIN shift_codes sc ON sc.id = r.shift_code_id
    LEFT JOIN shift_codes fsc ON fsc.id = r.from_shift_code_id
    WHERE r.branch_id = ? AND r.status = 'pending'
    ORDER BY r.created_at ASC
  `).all(branchId) as Array<ShiftRequestRow & ShiftRequestLabels & {
    employee_name: string; title_prefix: string | null; employment_type: string | null;
  }>;
}

/** Decided (approved/rejected/cancelled) requests for a branch — the
 *  history view (owner 2026-06-17). Newest decision first; the client
 *  groups them by month + day. Joined with the decider's name. */
export function listDecidedShiftRequests(branchId: number, limit = 300): Array<ShiftRequestRow & ShiftRequestLabels & {
  employee_name: string; title_prefix: string | null; employment_type: string | null;
  decided_by_name: string | null;
}> {
  return getDb().prepare(`
    SELECT r.*, u.display_name AS employee_name, u.title_prefix, u.employment_type,
           du.display_name AS decided_by_name,
           p.title AS position_title, sc.code AS shift_code, sc.name AS shift_name, fsc.code AS from_shift_code
    FROM shift_change_requests r
    JOIN users u ON u.id = r.user_id
    LEFT JOIN users du ON du.id = r.decided_by
    LEFT JOIN roster_positions p ON p.id = r.position_id
    LEFT JOIN shift_codes sc ON sc.id = r.shift_code_id
    LEFT JOIN shift_codes fsc ON fsc.id = r.from_shift_code_id
    WHERE r.branch_id = ? AND r.status != 'pending'
    ORDER BY COALESCE(r.decided_at, r.created_at) DESC
    LIMIT ?
  `).all(branchId, limit) as Array<ShiftRequestRow & ShiftRequestLabels & {
    employee_name: string; title_prefix: string | null; employment_type: string | null;
    decided_by_name: string | null;
  }>;
}

/** Approve / reject a request + notify the requester. Returns false when
 *  the request isn't found or is no longer pending. */
export function decideShiftRequest(
  adminId: number, id: number, decision: "approved" | "rejected", note: string | null
): boolean {
  const db = getDb();
  const row = db.prepare(
    "SELECT user_id, branch_id, status, kind, work_date, off_date, ref_no, shift_code_id FROM shift_change_requests WHERE id = ?"
  ).get(id) as Pick<ShiftRequestRow, "user_id" | "branch_id" | "status" | "kind" | "work_date" | "off_date" | "ref_no" | "shift_code_id"> | undefined;
  if (!row || row.status !== "pending") return false;
  // Changing the shift of a day already on the roster is applied by the approval itself (owner 2026-12-25) — from the page and from the LINE group alike.
  if (decision === "approved" && row.kind === "change_shift" && !applyShiftChange(adminId, row)) return false;
  db.prepare(`
    UPDATE shift_change_requests
    SET status = ?, decided_by = ?, decided_at = CURRENT_TIMESTAMP, decision_note = ?
    WHERE id = ?
  `).run(decision, adminId, note, id);

  const label = KIND_TH[row.kind];
  const verdict = decision === "approved" ? "อนุมัติแล้ว ✓" : "ไม่อนุมัติ";
  pushToUser(
    row.user_id,
    `คำร้อง${label} (${row.ref_no}) — ${verdict}${note ? `\nหมายเหตุ: ${note}` : ""}`
  );
  return true;
}

/** Put the requested shift on the person's rostered day (same position), mark the month as edited, and recompute draft payroll lines for that date. */
function applyShiftChange(adminId: number, r: { user_id: number; branch_id: number | null; work_date: string; shift_code_id: number | null }): boolean {
  if (r.branch_id == null || r.shift_code_id == null) return false;
  const cur = currentWorkAssignment(r.branch_id, r.user_id, r.work_date);
  if (!cur) return false;   // the day is no longer on the roster
  const db = getDb();
  if (!db.prepare("SELECT 1 FROM shift_codes WHERE id = ? AND branch_id = ? AND active = 1 AND kind = 'work'").get(r.shift_code_id, r.branch_id)) return false;
  upsertAssignment({ branchId: r.branch_id, date: r.work_date, positionId: cur.position_id, userId: r.user_id, shiftCodeId: r.shift_code_id, actingUserId: adminId });
  recordPublish(r.branch_id, r.work_date.slice(0, 7), "edit", adminId, null);
  markPendingEdit(r.branch_id, r.work_date.slice(0, 7));
  for (const p of db.prepare("SELECT id FROM payroll_periods WHERE status = 'draft' AND period_start <= ? AND period_end >= ?").all(r.work_date, r.work_date) as Array<{ id: number }>) {
    try { recomputeLine(db, p.id, r.user_id); } catch { /* no line for this person in that period — skip */ }
  }
  return true;
}

/** Staff cancels their own still-pending request. */
export function cancelShiftRequest(userId: number, id: number): boolean {
  const db = getDb();
  const row = db.prepare(
    "SELECT user_id, status FROM shift_change_requests WHERE id = ?"
  ).get(id) as { user_id: number; status: string } | undefined;
  if (!row || row.user_id !== userId || row.status !== "pending") return false;
  db.prepare("UPDATE shift_change_requests SET status = 'cancelled' WHERE id = ?").run(id);
  return true;
}

/** True when the user has an APPROVED extra-shift / swap request for the date — the
 *  approval that lets them clock in on a day with no roster shift. */
export function hasApprovedShiftRequestOn(userId: number, workDate: string): boolean {
  return !!getDb().prepare(
    "SELECT 1 FROM shift_change_requests WHERE user_id = ? AND work_date = ? AND status = 'approved' LIMIT 1"
  ).get(userId, workDate);
}

export type OnBehalfResult =
  | { ok: true; id: number; refNo: string; recomputedPeriods: number[] }
  | { ok: false; error: "user_not_in_branch" | "invalid_slot" | "already_approved" | "slot_taken" };

/** An admin records an extra-shift request FOR an employee (owner 2026-10-04): created
 *  already APPROVED, the shift written to the roster (unless the person already has a
 *  shift that day), and every DRAFT payroll line covering the date recomputed so a
 *  monthly employee gets the rest-day pay. The caller has already checked the admin's PIN. */
export function recordExtraShiftOnBehalf(a: {
  branchId: number; adminId: number; userId: number; workDate: string;
  positionId: number; shiftCodeId: number; note: string;
}): OnBehalfResult {
  const db = getDb();
  if (!db.prepare("SELECT 1 FROM user_branches WHERE user_id = ? AND branch_id = ?").get(a.userId, a.branchId)) {
    return { ok: false, error: "user_not_in_branch" };
  }
  const pos = db.prepare("SELECT id FROM roster_positions WHERE id = ? AND branch_id = ? AND active = 1").get(a.positionId, a.branchId);
  const sc = db.prepare("SELECT id FROM shift_codes WHERE id = ? AND branch_id = ? AND active = 1 AND kind = 'work'").get(a.shiftCodeId, a.branchId);
  if (!pos || !sc) return { ok: false, error: "invalid_slot" };
  if (db.prepare("SELECT 1 FROM shift_change_requests WHERE user_id = ? AND work_date = ? AND kind = 'extra_shift' AND status = 'approved'").get(a.userId, a.workDate)) {
    return { ok: false, error: "already_approved" };
  }
  const alreadyRostered = userPositionOnDate(a.branchId, a.userId, a.workDate) != null;
  if (!alreadyRostered && occupiedPositionIdsOnDate(a.branchId, a.workDate).includes(a.positionId)) {
    return { ok: false, error: "slot_taken" };
  }
  const ym = a.workDate.slice(0, 7).replace("-", "");
  let id = 0;
  db.transaction(() => {
    const info = db.prepare(`
      INSERT INTO shift_change_requests
        (user_id, branch_id, kind, work_date, off_date, note, position_id, shift_code_id,
         status, decided_by, decided_at, decision_note, created_at)
      VALUES (?, ?, 'extra_shift', ?, NULL, ?, ?, ?, 'approved', ?, CURRENT_TIMESTAMP, ?, CURRENT_TIMESTAMP)
    `).run(a.userId, a.branchId, a.workDate, a.note, a.positionId, a.shiftCodeId, a.adminId, "แอดมินบันทึกแทนพนักงาน");
    id = Number(info.lastInsertRowid);
    db.prepare("UPDATE shift_change_requests SET ref_no = ? WHERE id = ?").run(`SC${ym}-${id}`, id);
    if (!alreadyRostered) {
      upsertAssignment({ branchId: a.branchId, date: a.workDate, positionId: a.positionId, userId: a.userId, shiftCodeId: a.shiftCodeId, actingUserId: a.adminId });
    }
  })();
  recordPublish(a.branchId, a.workDate.slice(0, 7), "edit", a.adminId, null);
  markPendingEdit(a.branchId, a.workDate.slice(0, 7));   // an approved request changes a published month: it waits for the edit announcement
  const recomputed: number[] = [];
  for (const p of db.prepare(
    "SELECT id FROM payroll_periods WHERE status = 'draft' AND period_start <= ? AND period_end >= ?"
  ).all(a.workDate, a.workDate) as Array<{ id: number }>) {
    try { recomputeLine(db, p.id, a.userId); recomputed.push(p.id); }
    catch { /* no line for this person in that period / not draft — skip */ }
  }
  return { ok: true, id, refNo: `SC${ym}-${id}`, recomputedPeriods: recomputed };
}

export type RosterFromRequestResult =
  | { ok: true; recomputedPeriods: number[] }
  | { ok: false; error: "not_found" | "not_approved" | "user_not_in_branch" | "invalid_slot" | "already_rostered" | "slot_taken" | "user_has_assignment" | "need_slot" };

/** An approved extra-shift / swap request whose shift never reached the roster (the plain "approve" does not write it): put the work-date shift on the
 *  roster from the request (owner 2026-11-30, Service Charge leak). The position and shift come from the request, or from the admin when the request
 *  carries none. Only the work date is written — a swap's off-day is left alone. Draft payroll lines covering the date are recomputed, as for an
 *  admin-recorded extra shift. The caller has checked the admin's PIN. */
export function rosterFromApprovedRequest(a: { branchId: number; adminId: number; requestId: number; positionId?: number | null; shiftCodeId?: number | null }): RosterFromRequestResult {
  const db = getDb();
  const r = db.prepare("SELECT id, user_id, branch_id, work_date, status, position_id, shift_code_id FROM shift_change_requests WHERE id = ?")
    .get(a.requestId) as { id: number; user_id: number; branch_id: number | null; work_date: string; status: string; position_id: number | null; shift_code_id: number | null } | undefined;
  if (!r || (r.branch_id != null && r.branch_id !== a.branchId)) return { ok: false, error: "not_found" };
  if (r.status !== "approved") return { ok: false, error: "not_approved" };
  if (!db.prepare("SELECT 1 FROM user_branches WHERE user_id = ? AND branch_id = ?").get(r.user_id, a.branchId)) return { ok: false, error: "user_not_in_branch" };
  const positionId = a.positionId ?? r.position_id, shiftCodeId = a.shiftCodeId ?? r.shift_code_id;
  if (!positionId || !shiftCodeId) return { ok: false, error: "need_slot" };
  if (!db.prepare("SELECT 1 FROM roster_positions WHERE id = ? AND branch_id = ? AND active = 1").get(positionId, a.branchId)
    || !db.prepare("SELECT 1 FROM shift_codes WHERE id = ? AND branch_id = ? AND active = 1 AND kind = 'work'").get(shiftCodeId, a.branchId)) return { ok: false, error: "invalid_slot" };
  const hasWork = db.prepare(`SELECT 1 FROM roster_assignments ra JOIN shift_codes sc ON sc.id = ra.shift_code_id WHERE ra.user_id = ? AND ra.branch_id = ? AND ra.assignment_date = ? AND sc.kind = 'work'`).get(r.user_id, a.branchId, r.work_date);
  if (hasWork) return { ok: false, error: "already_rostered" };
  if (userPositionOnDate(a.branchId, r.user_id, r.work_date) != null) return { ok: false, error: "user_has_assignment" };   // e.g. a day-off row: the admin decides in the roster
  if (occupiedPositionIdsOnDate(a.branchId, r.work_date).includes(positionId)) return { ok: false, error: "slot_taken" };
  upsertAssignment({ branchId: a.branchId, date: r.work_date, positionId, userId: r.user_id, shiftCodeId, actingUserId: a.adminId });
  recordPublish(a.branchId, r.work_date.slice(0, 7), "edit", a.adminId, null);
  markPendingEdit(a.branchId, r.work_date.slice(0, 7));
  const recomputed: number[] = [];
  for (const p of db.prepare("SELECT id FROM payroll_periods WHERE status = 'draft' AND period_start <= ? AND period_end >= ?").all(r.work_date, r.work_date) as Array<{ id: number }>) {
    try { recomputeLine(db, p.id, r.user_id); recomputed.push(p.id); } catch { /* no line for this person in that period / not draft — skip */ }
  }
  return { ok: true, recomputedPeriods: recomputed };
}

export function shiftRequestKindLabel(kind: ShiftRequestKind): string {
  return KIND_TH[kind];
}

export type RevokeResult =
  | { ok: true; recomputedPeriods: number[] }
  | { ok: false; error: "not_found" | "not_approved" | "reason_required" | "period_locked" };

/** Take back an APPROVED request (owner 2026-11-04: ลาวันที่ 24 → ยกเลิก → ไปลาวันที่ 23 แทน, but the day kept
 *  showing "ทำงานวันหยุด" because the approved extra-shift stayed). The request becomes 'cancelled' with the reason
 *  kept, DRAFT payroll lines covering the date are recomputed so the rest-day premium goes away, and the employee
 *  is told. The roster is NOT touched — the admin keeps or removes the shift there. A date already inside a closed
 *  payroll period is refused, because that money has been fixed. */
export function revokeApprovedShiftRequest(a: { branchId: number; adminId: number; id: number; reason: string }): RevokeResult {
  const db = getDb();
  const row = db.prepare("SELECT id, user_id, branch_id, kind, work_date, off_date, status, ref_no, decision_note FROM shift_change_requests WHERE id = ?")
    .get(a.id) as { id: number; user_id: number; branch_id: number | null; kind: ShiftRequestKind; work_date: string; off_date: string | null; status: string; ref_no: string | null; decision_note: string | null } | undefined;
  if (!row || row.branch_id !== a.branchId) return { ok: false, error: "not_found" };
  if (row.status !== "approved") return { ok: false, error: "not_approved" };
  const reason = a.reason.trim();
  if (reason.length < 3) return { ok: false, error: "reason_required" };
  const dates = [row.work_date, ...(row.off_date ? [row.off_date] : [])];
  for (const d of dates) {
    const locked = db.prepare(`
      SELECT 1 FROM payroll_periods p JOIN payroll_lines l ON l.period_id = p.id AND l.user_id = ?
       WHERE p.status != 'draft' AND p.period_start <= ? AND p.period_end >= ? LIMIT 1
    `).get(row.user_id, d, d);
    if (locked) return { ok: false, error: "period_locked" };
  }
  const note = [row.decision_note, `ยกเลิกการอนุมัติ: ${reason}`].filter(Boolean).join(" · ");
  db.prepare("UPDATE shift_change_requests SET status = 'cancelled', decided_by = ?, decided_at = CURRENT_TIMESTAMP, decision_note = ? WHERE id = ?")
    .run(a.adminId, note, row.id);
  const recomputed: number[] = [];
  for (const d of dates) {
    for (const p of db.prepare("SELECT id FROM payroll_periods WHERE status = 'draft' AND period_start <= ? AND period_end >= ?").all(d, d) as Array<{ id: number }>) {
      if (recomputed.includes(p.id)) continue;
      try { recomputeLine(db, p.id, row.user_id); recomputed.push(p.id); }
      catch { /* no line for this person in that period — skip */ }
    }
  }
  pushToUser(row.user_id, `คำร้อง${KIND_TH[row.kind]} (${row.ref_no ?? "#" + row.id}) — ยกเลิกการอนุมัติแล้ว\nหมายเหตุ: ${reason}`);
  return { ok: true, recomputedPeriods: recomputed };
}
