import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { estimateOt, otBudget } from "@/lib/ot-budget";
import { isWorkDateInPaidPeriod, PAID_PERIOD_LOCKED_MESSAGE } from "@/lib/paid-period-lock";

// POST /api/persona/ot-requests — a staff member records that they had
// pre-approved OT for a day (entered at clock-out when น้องฮูก asks).
// Creates a PENDING request; a supervisor/admin must approve before it
// counts toward pay. One request per (user, day) — re-submitting updates
// it back to pending.
//
// No per-request LINE push (owner 2026-06-08): pending OT now surfaces in
// the DAILY pending-requests digest sent to the HR group (see
// pending-digest.ts) — bundled to save LINE quota instead of one push per
// request.

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const Body = z.object({
  work_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  requested_until: z.string().regex(HHMM),
  reason: z.string().max(500).nullish()
});

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });

  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_body", detail: parsed.error.flatten() }, { status: 400 });
  }
  const { work_date, requested_until } = parsed.data;
  const selfReason = parsed.data.reason?.trim() || null;
  const branchId = user.activeBranchId ?? null;
  const db = getDb();
  // Policy ข้อ 5 (owner 2026-12-04): no OT request for a day in an already-PAID period.
  if (isWorkDateInPaidPeriod(db, user.id, work_date)) {
    return NextResponse.json({ error: "period_paid", message: PAID_PERIOD_LOCKED_MESSAGE }, { status: 409 });
  }

  // Not on the supervisor's list (owner 2026-12-13): the person must say why. A day already covered by a pending/approved request is left as it is.
  if ((selfReason?.length ?? 0) < 5) return NextResponse.json({ error: "reason_required", message: "กรุณาระบุเหตุผลที่ต้องทำงานล่วงเวลา (อย่างน้อย 5 ตัวอักษร)" }, { status: 400 });
  const had = db.prepare("SELECT status, requested_until FROM ot_requests WHERE user_id = ? AND work_date = ?").get(user.id, work_date) as { status: string; requested_until: string } | undefined;
  if (had && had.requested_until !== "" && (had.status === "approved" || had.status === "pending")) return NextResponse.json({ ok: true, alreadyCovered: true });

  // The OT quota is advice, not a wall (owner 2026-12-12): a request is always accepted; going beyond the day's / month's quota is stamped below so the approver sees it.

  db.prepare(`
    INSERT INTO ot_requests (user_id, branch_id, work_date, requested_until, status, created_at, source, self_reason)
    VALUES (?, ?, ?, ?, 'pending', ?, 'self', ?)
    ON CONFLICT (user_id, work_date) DO UPDATE SET
      requested_until = excluded.requested_until,
      branch_id = excluded.branch_id,
      status = 'pending',
      decided_by = NULL,
      decided_at = NULL,
      source = 'self',
      self_reason = excluded.self_reason
  `).run(user.id, branchId, work_date, requested_until, new Date().toISOString(), selfReason);

  // OT against the labour budget (owner 2026-12-09): stamp the estimated cost and whether it goes beyond the headroom, so the approver sees it. Never blocks a staff request.
  try {
    if (branchId != null) {
      const est = estimateOt(user.id, branchId, work_date, null, requested_until);
      const bud = otBudget(branchId, work_date.slice(0, 7), new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10));
      db.prepare("UPDATE ot_requests SET est_cost = ?, over_budget = ?, over_budget_reason = NULL WHERE user_id = ? AND work_date = ?").run(est.cost, bud.headroom != null && est.cost > bud.headroom ? 1 : 0, user.id, work_date);
    }
  } catch (e) { console.warn("[ot-request] budget stamp failed:", e); }

  // No immediate LINE push — pending OT is summarised in the daily
  // pending-requests digest to the HR group (owner 2026-06-08).
  return NextResponse.json({ ok: true });
}
