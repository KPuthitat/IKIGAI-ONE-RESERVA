// Leave and special-duty positions (owner 2026-12-20). A person on a leave request who also holds a ตำแหน่งงานค่าตอบแทนพิเศษ day inside
// the leave must have the day covered: they name a substitute in the system when they ask for leave, or press "ask the supervisor to
// arrange someone". Both become a change request on the day (the existing manager flow). Approving the leave applies the named
// substitute; rejecting or cancelling the leave withdraws the request.
import { getDb } from "./db";
import {
  EvidenceError, REPLACE_REASON_TH, decideDutyChange, listSubstituteCandidates, requestDutyChange, type ReplaceReason
} from "./special-duty-evidence";
import { pushChangeDecided, pushChangeRequested, pushReplacement } from "./special-duty-change-api";
import { sqlNameWithPrefix } from "./name";

export type DutyDayInLeave = { dayId: number; date: string; positionName: string; branchId: number; candidates: Array<{ id: number; name: string }> };

/** Special-duty days this person still has to do (holder, or substitute) inside a leave range, in months that are already running. */
export function dutyDaysInLeave(userId: number, from: string, to: string): DutyDayInLeave[] {
  const rows = getDb().prepare(`
    SELECT d.id AS dayId, d.duty_date AS date, p.name AS positionName, p.branch_id AS branchId
      FROM special_duty_days d
      JOIN special_duty_positions p ON p.id = d.position_id
      JOIN special_duty_months m ON m.branch_id = p.branch_id AND m.year_month = p.year_month
     WHERE COALESCE(d.performer_user_id, d.user_id) = ? AND d.duty_date >= ? AND d.duty_date <= ?
       AND d.status IN ('booked','assigned','covered') AND m.status IN ('special_published','in_progress')
     ORDER BY d.duty_date, d.id
  `).all(userId, from, to) as Array<{ dayId: number; date: string; positionName: string; branchId: number }>;
  return rows.map((r) => {
    let candidates: Array<{ id: number; name: string }> = [];
    try { candidates = listSubstituteCandidates(r.dayId, r.branchId).filter((c) => c.id !== userId); } catch { /* none */ }
    return { ...r, candidates };
  });
}

export type CoverChoice = { day_id: number; user_id: number | null };   // user_id null = ask the supervisor

/** Day ids inside the leave that have no choice yet. */
export function missingCover(userId: number, from: string, to: string, cover: CoverChoice[]): number[] {
  const have = new Set(cover.map((c) => c.day_id));
  return dutyDaysInLeave(userId, from, to).filter((d) => !have.has(d.dayId)).map((d) => d.dayId);
}

const reasonOf = (leaveType: string): ReplaceReason => leaveType === "sick" ? "sick" : leaveType === "pt_emergency" ? "emergency" : leaveType === "personal" || leaveType === "annual" ? "personal" : "other";

/** Raise one change request per covered day, tied to the leave. Returns the days that could not be raised (the leave itself is still valid). */
export function createCoverRequests(args: { leaveId: number; userId: number; leaveType: string; refNo: string; from: string; to: string; cover: CoverChoice[] }): Array<{ dayId: number; code: string }> {
  const db = getDb();
  const valid = new Set(dutyDaysInLeave(args.userId, args.from, args.to).map((d) => d.dayId));
  const failed: Array<{ dayId: number; code: string }> = [];
  for (const c of args.cover) {
    if (!valid.has(c.day_id)) continue;
    try {
      const id = requestDutyChange({ dayId: c.day_id, userId: args.userId, proposedUserId: c.user_id, reasonType: reasonOf(args.leaveType), note: `ลา ${args.refNo}` });
      db.prepare("UPDATE special_duty_change_requests SET leave_id = ? WHERE id = ?").run(args.leaveId, id);
      const v = db.prepare("SELECT p.year_month AS ym FROM special_duty_days d JOIN special_duty_positions p ON p.id = d.position_id WHERE d.id = ?").get(c.day_id) as { ym: string };
      const view = changeViewFor(id);
      if (view) pushChangeRequested(view, v.ym);
    } catch (e) {
      failed.push({ dayId: c.day_id, code: e instanceof EvidenceError ? e.code : "error" });
    }
  }
  return failed;
}

function changeViewFor(requestId: number) {
  const db = getDb();
  const r = db.prepare(`
    SELECT c.id, c.day_id AS dayId, c.status, c.requested_by AS requesterId, c.proposed_user_id AS proposedId, c.reason_type AS reasonType, c.reason_note AS reasonNote,
           c.decision_note AS decisionNote, c.created_at AS createdAt, d.duty_date AS date, p.name AS positionName,
           (SELECT ${sqlNameWithPrefix("u")} FROM users u WHERE u.id = c.requested_by) AS requesterName,
           (SELECT ${sqlNameWithPrefix("u")} FROM users u WHERE u.id = c.proposed_user_id) AS proposedName
      FROM special_duty_change_requests c JOIN special_duty_days d ON d.id = c.day_id JOIN special_duty_positions p ON p.id = d.position_id WHERE c.id = ?
  `).get(requestId) as (Record<string, unknown> & { reasonType: ReplaceReason; reasonNote: string | null }) | undefined;
  if (!r) return null;
  return { ...r, reasonText: `${REPLACE_REASON_TH[r.reasonType]}${r.reasonNote ? ` · ${r.reasonNote}` : ""}`, finalName: null } as unknown as Parameters<typeof pushChangeRequested>[0];
}

/** The leave was decided: approved → apply the named substitutes (a supervisor then only arranges the days nobody was named for);
 *  anything else → withdraw the requests. Never throws — the leave decision must not fail because of a duty day. */
export function onLeaveDecided(leaveId: number, decision: "approved" | "rejected" | "revision_requested" | "cancelled", actorId: number | null): void {
  const db = getDb();
  const reqs = db.prepare(`
    SELECT c.id, c.proposed_user_id AS proposed, c.requested_by AS requester, p.branch_id AS branchId, p.year_month AS ym
      FROM special_duty_change_requests c JOIN special_duty_days d ON d.id = c.day_id JOIN special_duty_positions p ON p.id = d.position_id
     WHERE c.leave_id = ? AND c.status = 'pending'
  `).all(leaveId) as Array<{ id: number; proposed: number | null; requester: number; branchId: number; ym: string }>;
  for (const r of reqs) {
    try {
      if (decision !== "approved") {
        db.prepare("UPDATE special_duty_change_requests SET status = 'cancelled' WHERE id = ?").run(r.id);
        continue;
      }
      if (r.proposed == null || actorId == null) {
        const v = changeViewFor(r.id);
        if (v) pushChangeRequested(v, r.ym);      // the leave is approved and the day still has nobody: remind the supervisors
        continue;
      }
      const out = decideDutyChange({ requestId: r.id, branchId: r.branchId, managerId: actorId, approve: true, note: "ตามใบลาที่อนุมัติแล้ว" });
      if (out.replacement) pushReplacement(out.replacement, r.ym);
      pushChangeDecided(out.requesterId, out.positionName, out.date, true, out.decisionNote, r.ym);
    } catch (e) {
      console.warn("[leave-duty-cover] could not apply", r.id, e);       // stays pending for the supervisor
    }
  }
}
