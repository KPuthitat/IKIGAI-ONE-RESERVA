import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, userHasBranch } from "@/lib/auth";
import { getDb, logPersonaAction } from "@/lib/db";
import { canManage, getManagerView } from "@/lib/special-duty-access";
import { getMonth, listPositions, setBookingCloseDate, SpecialDutyError } from "@/lib/special-duty";
import { checkAssignment } from "@/lib/special-duty-rules";
import { closeBooking, dayHolder, fillOpenDays, managerAssign, openDays, publishSchedule, removeDay, startFilling } from "@/lib/special-duty-fill";
import { bookingOpenFlex, noticeFlex, pushIndividually, pushWithOutcome, schedulePublishedFlex } from "@/lib/special-duty-notify";
import { audienceReport, AUDIENCE_REASON_TH, bookingAudience, branchHasRoster, openBookingOnPublish, releasedDays, restoreReleasedDay } from "@/lib/special-duty-roster";
import { decideSwap, listPendingForManager, swapNotices, SwapError } from "@/lib/special-duty-swap";
import { dutyMonthSummary, dutyOwnerAlerts } from "@/lib/special-duty-payout";
import { assignSubstitute, dayBelongsToBranch, EvidenceError, evidenceFlags, listEvidence, decideDutyChange, listPendingChanges, listSubstituteCandidates, markAbsent, markNotDone, REPLACE_REASONS, replaceDutyWorker, reviewEvidence, reviewTarget } from "@/lib/special-duty-evidence";
import { EVIDENCE_TEXT, RULE_TEXT, SWAP_TEXT, viewerOf } from "@/lib/special-duty-viewer";
import { pushChangeDecided, pushEvidenceReview, pushReplacement } from "@/lib/special-duty-change-api";
import { sqlNameWithPrefix } from "@/lib/name";

// Manager console for ตำแหน่งงานค่าตอบแทนพิเศษ (active branch).
//   GET  ?month=YYYY-MM[&candidates=<positionId>:<date>]
//   POST {month, action: close_booking | start_filling | suggest | apply_suggestions | assign | remove | publish, ...}

// Why a person does not fit a day, worded for the manager (RULE_TEXT is worded for the employee).
const RESTORE_TEXT: Record<string, string> = { released_not_found: "ไม่พบรายการที่ถูกปล่อย (อาจคืนไปแล้ว)", slot_taken: "ตำแหน่งนี้ในวันนั้นมีคนลงแล้ว", not_open_for_assignment: "เดือนนี้ปิดรอบแล้วหรือยังไม่เปิดให้มอบหมาย" };
const WHY_NOT: Record<string, string> = {
  date_in_past: "เป็นวันที่ผ่านมาแล้ว", before_position_start: "ก่อนวันเริ่มของตำแหน่งนี้", not_in_roster: "ไม่มีตารางทำงานวันนั้น", on_leave: "ลาในวันนั้น",
  group_not_eligible: "อยู่นอกกลุ่มงานของตำแหน่งนี้", too_many_per_day: "ได้ตำแหน่งครบจำนวนต่อวันแล้ว", slot_taken: "มีผู้ได้วันนี้แล้ว",
  not_in_branch: "ไม่ได้สังกัดสาขานี้"
};

const YM = z.string().regex(/^\d{4}-\d{2}$/);

function gate() {
  const user = getSessionUser();
  if (!user) return { error: NextResponse.json({ error: "unauthenticated" }, { status: 401 }) } as const;
  const branchId = user.activeBranchId;
  if (!branchId || !userHasBranch(user, branchId)) return { error: NextResponse.json({ error: "no_active_branch" }, { status: 400 }) } as const;
  const viewer = viewerOf(user);
  if (!canManage(viewer, branchId)) return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) } as const;
  return { user, branchId, viewer } as const;
}

export async function GET(req: Request) {
  const g = gate(); if ("error" in g) return g.error;
  const q = new URL(req.url).searchParams;
  const month = YM.safeParse(q.get("month"));
  if (!month.success) return NextResponse.json({ error: "invalid_month" }, { status: 400 });
  const m = getMonth(g.branchId, month.data);
  const photosOf = q.get("photos");
  if (photosOf) {
    const id = Number(photosOf);
    if (!dayBelongsToBranch(id, g.branchId)) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ photos: listEvidence(id).filter((x) => !x.deleted).map((x) => ({ id: x.id, uploadedAt: x.uploadedAt })), flags: evidenceFlags(id) });
  }
  const subsOf = q.get("substitutes");
  if (subsOf) return NextResponse.json({ candidates: listSubstituteCandidates(Number(subsOf), g.branchId) });
  const cand = q.get("candidates");
  if (cand) {
    const [pid, date] = cand.split(":");
    const users = getDb().prepare(`SELECT u.id, ${sqlNameWithPrefix("u")} AS name FROM users u
        WHERE u.role IN ('staff','admin') AND u.status NOT IN ('disabled','resigned','terminated') AND COALESCE(u.is_test_account,0) = 0
          AND EXISTS (SELECT 1 FROM user_branches ub WHERE ub.user_id = u.id AND ub.branch_id = ?) ORDER BY u.display_name`).all(g.branchId) as Array<{ id: number; name: string }>;
    // Everyone in the branch, with the reason when they do not fit — so the manager sees why a name is missing and may
    // knowingly override the soft rules (roster / group / leave / past day).
    const all = users.map((u) => {
      const r = checkAssignment({ userId: u.id, branchId: g.branchId, yearMonth: month.data, positionId: Number(pid), date });
      return { id: u.id, name: u.name, ok: r.ok, reasons: r.ok ? [] : [...new Set(r.errors.map((e) => WHY_NOT[e.code] ?? RULE_TEXT[e.code] ?? e.code))], overridable: r.ok ? true : checkAssignment({ userId: u.id, branchId: g.branchId, yearMonth: month.data, positionId: Number(pid), date, override: true }).ok };
    });
    return NextResponse.json({ candidates: all.filter((u) => u.ok).map(({ id, name }) => ({ id, name })), others: all.filter((u) => !u.ok) });
  }
  const filling = ["booking_closed", "filling"].includes(m.status);
  return NextResponse.json({
    month: m, positions: listPositions(g.branchId, month.data, { activeOnly: true }),
    rows: m.enabled ? getManagerView(g.viewer, g.branchId, month.data) : [],
    summary: m.enabled ? dutyMonthSummary(g.branchId, month.data) : null,
    alerts: m.enabled && ["special_published", "in_progress", "settled"].includes(m.status) ? dutyOwnerAlerts(g.branchId, month.data) : [],
    released: m.enabled && m.status !== "settled" ? releasedDays(g.branchId, month.data) : [],   // days the roster released: the manager can restore them
    swaps: m.enabled ? listPendingForManager(g.branchId, month.data) : [],
    changes: m.enabled ? listPendingChanges(g.branchId, month.data) : [],
    open: m.enabled && (filling || m.status === "booking_open") ? openDays(g.branchId, month.data)
      : m.enabled && ["special_published", "in_progress"].includes(m.status) ? openDays(g.branchId, month.data).filter((o) => o.date >= new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)) : []
  });
}

// People who will not get (or did not get) the booking card, each with the reason, worded for the manager.
function missedList(report: ReturnType<typeof audienceReport>, outcome?: Map<number, "sent" | "no_line" | "push_failed">) {
  return report
    .map((e) => ({ userId: e.userId, name: e.name, detail: e.detail, reason: e.reason !== "ok" ? e.reason : outcome?.get(e.userId) === "push_failed" ? "push_failed" : "ok" }))
    .filter((e) => e.reason !== "ok")
    .map((e) => ({ userId: e.userId, name: e.name, reason: e.reason, reasonText: e.detail ? `${AUDIENCE_REASON_TH[e.reason] ?? e.reason} — ${e.detail}` : AUDIENCE_REASON_TH[e.reason] ?? e.reason }));
}

const Body = z.object({
  month: YM,
  action: z.enum(["close_booking", "start_filling", "suggest", "apply_suggestions", "assign", "remove", "restore_released", "publish", "approve", "reject", "not_done", "absent", "substitute", "replace", "approve_change", "reject_change", "approve_swap", "reject_swap", "invite_booking", "open_booking", "set_close_date", "audience_check"]),
  position_id: z.number().int().optional(), date: z.string().optional(), user_id: z.number().int().optional(), override: z.boolean().optional(), audit_id: z.number().int().positive().optional(),
  close_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), swap_id: z.number().int().optional(), day_id: z.number().int().optional(), allow_unfilled: z.boolean().optional(), note: z.string().max(300).optional(), reason_type: z.enum(REPLACE_REASONS).optional(), request_id: z.number().int().optional()
});

export async function POST(req: Request) {
  const g = gate(); if ("error" in g) return g.error;
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const d = p.data; const ym = d.month; const branchId = g.branchId; const actorId = g.user.id;
  try {
    switch (d.action) {
      case "close_booking": closeBooking({ branchId, yearMonth: ym, actorId }); break;
      case "open_booking": {
        // This branch's own "open booking now" — for a branch whose roster was never "published" through the
        // roster screen (each branch is opened on its own; Nama opening does not open Hypo).
        const cur = getMonth(branchId, ym);
        if (!cur.enabled || cur.status !== "awaiting_roster") return NextResponse.json({ ok: false, error: "not_awaiting_roster" }, { status: 409 });
        if (!branchHasRoster(branchId, ym)) return NextResponse.json({ ok: false, error: "no_roster" }, { status: 409 });
        const r = openBookingOnPublish({ branchId, yearMonth: ym, actorId });
        // this branch's own closing day, when the manager chose one while opening
        if (r.opened && d.close_date) { try { setBookingCloseDate({ branchId, yearMonth: ym, date: d.close_date, actorId }); r.closeDate = d.close_date; } catch { /* keep the default day */ } }
        const branch = getDb().prepare("SELECT name FROM branches WHERE id = ?").get(branchId) as { name: string };
        const base = (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");
        const outcome = await pushWithOutcome(r.audience, bookingOpenFlex({ branchName: branch.name, yearMonth: ym, closeDate: r.closeDate, url: `${base}/staff/persona/special-duty?month=${ym}` }));
        const sent = [...outcome.values()].filter((v) => v === "sent").length;
        logPersonaAction(actorId, "special_duty.open_booking", branchId);
        return NextResponse.json({ ok: true, recipients: r.audience.length, sent, noLine: r.audience.filter((a) => !a.lineUserId).length, gaps: r.gaps.length, missed: missedList(audienceReport(branchId, ym), outcome) });
      }
      case "set_close_date": {
        if (!d.close_date) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        setBookingCloseDate({ branchId, yearMonth: ym, date: d.close_date, actorId });
        break;
      }
      case "invite_booking": {
        // Send (or re-send) the "come and choose your days" card to everyone on the roster who may take a position.
        const m = getMonth(branchId, ym);
        if (!m.enabled || m.status !== "booking_open") return NextResponse.json({ ok: false, error: "booking_not_open" }, { status: 409 });
        const branch = getDb().prepare("SELECT name FROM branches WHERE id = ?").get(branchId) as { name: string };
        const base = (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");
        const aud = bookingAudience(branchId, ym);
        const outcome = await pushWithOutcome(aud, bookingOpenFlex({ branchName: branch.name, yearMonth: ym, closeDate: m.bookingCloseDate, url: `${base}/staff/persona/special-duty?month=${ym}` }));
        const sent = [...outcome.values()].filter((v) => v === "sent").length;
        logPersonaAction(actorId, "special_duty.invite_booking", branchId);
        return NextResponse.json({ ok: true, recipients: aud.length, sent, noLine: aud.filter((a) => !a.lineUserId).length, missed: missedList(audienceReport(branchId, ym), outcome) });
      }
      case "audience_check": {
        // Who would not get the booking card (and why) — no message is sent.
        const rep = audienceReport(branchId, ym);
        return NextResponse.json({ ok: true, total: rep.length, reachable: rep.filter((e) => e.reason === "ok").length, missed: missedList(rep) });
      }
      case "start_filling": startFilling({ branchId, yearMonth: ym, actorId }); break;
      case "suggest": return NextResponse.json({ ok: true, plan: fillOpenDays({ branchId, yearMonth: ym, managerId: actorId, commit: false }) });
      case "apply_suggestions": return NextResponse.json({ ok: true, plan: fillOpenDays({ branchId, yearMonth: ym, managerId: actorId, commit: true }) });
      case "assign": {
        if (!d.position_id || !d.date || !d.user_id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const r = managerAssign({ branchId, yearMonth: ym, positionId: d.position_id, date: d.date, userId: d.user_id, managerId: actorId, override: d.override === true });
        if (!r.ok) return NextResponse.json({ ok: false, errors: r.errors.map((e) => ({ ...e, message: RULE_TEXT[e.code] ?? e.code })) }, { status: 422 });
        // Assigned after the schedule went out (a mid-month position, or a change during the month): tell only the person who got the day.
        const pos = listPositions(branchId, ym).find((x) => x.id === d.position_id);
        if (pos && ["special_published", "in_progress"].includes(getMonth(branchId, ym).status)) {
          const line = (getDb().prepare("SELECT line_user_id AS l FROM users WHERE id = ?").get(d.user_id) as { l: string | null } | undefined)?.l ?? null;
          const base = (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");
          pushIndividually([line], noticeFlex({ title: "ได้รับมอบหมายตำแหน่งงานค่าตอบแทนพิเศษ", lines: [`${pos.name} · ${d.date}`, pos.startDate ? `ตำแหน่งใหม่เริ่ม ${pos.startDate} · ค่าตอบแทน ${pos.dailyRate.toLocaleString("en-US")} บาท/วัน` : `เพิ่มระหว่างเดือน · ค่าตอบแทน ${pos.dailyRate.toLocaleString("en-US")} บาท/วัน`], url: `${base}/staff/persona/special-duty?month=${ym}`, button: "เปิดดู" }))
            .catch((e) => console.error("mid-month assign push", e));
        }
        break;
      }
      case "restore_released": {
        if (!d.audit_id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const r = restoreReleasedDay({ branchId, yearMonth: ym, auditId: d.audit_id, managerId: actorId, override: d.override === true });
        if (!r.ok) return NextResponse.json({ ok: false, errors: r.errors.map((e) => ({ ...e, message: RESTORE_TEXT[e.code] ?? (RULE_TEXT as Record<string, string>)[e.code] ?? e.code })) }, { status: 422 });
        logPersonaAction(actorId, "special_duty.restore_released", d.audit_id);
        // tell the person: the day they had was taken off and has now been given back
        const rel = getDb().prepare("SELECT before_json FROM special_duty_audit WHERE id = ? AND branch_id = ?").get(d.audit_id, branchId) as { before_json: string } | undefined;
        if (rel) {
          const j = JSON.parse(rel.before_json) as { positionId: number; date: string; userId: number };
          const pos = listPositions(branchId, ym).find((x) => x.id === j.positionId);
          const line = (getDb().prepare("SELECT line_user_id AS l FROM users WHERE id = ?").get(j.userId) as { l: string | null } | undefined)?.l ?? null;
          const base = (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");
          if (pos) pushIndividually([line], noticeFlex({ title: "คืนตำแหน่งงานค่าตอบแทนพิเศษให้แล้ว", lines: [`${pos.name} · ${j.date}`, "วันนี้ถูกถอดออกเพราะตารางงานเปลี่ยน ตอนนี้คืนให้แล้ว ส่งหลักฐานได้ตามปกติ"], url: `${base}/staff/persona/special-duty?month=${ym}`, button: "เปิดดู" }))
            .catch((e) => console.error("restore push", e));
        }
        break;
      }
      case "remove": {
        if (!d.day_id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        // Who held the day, to tell them if it is taken back after the schedule went out.
        const held = dayHolder(d.day_id, branchId);
        const wasPublished = ["special_published", "in_progress"].includes(getMonth(branchId, ym).status);
        const r = removeDay({ dayId: d.day_id, branchId, managerId: actorId });
        if (!r.ok) return NextResponse.json({ ok: false, error: r.code }, { status: 422 });
        if (held && wasPublished) {
          const base = (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");
          pushIndividually([held.lineUserId], noticeFlex({ title: "ยกเลิกการมอบหมายตำแหน่งงานค่าตอบแทนพิเศษ", lines: [`${held.positionName} · ${held.date}`, "หัวหน้าสาขาปรับตารางระหว่างเดือน — วันนี้ไม่ต้องปฏิบัติงานตำแหน่งนี้แล้ว"], url: `${base}/staff/persona/special-duty?month=${ym}`, button: "เปิดดู" }))
            .catch((e) => console.error("mid-month remove push", e));
        }
        break;
      }
      case "approve": case "reject": {
        if (!d.day_id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        reviewEvidence({ dayId: d.day_id, branchId, managerId: actorId, approve: d.action === "approve", note: d.note });
        const t = reviewTarget(d.day_id);
        pushEvidenceReview(d.action === "approve" ? "approved" : "rejected", t.performerId, t.positionName, t.date, d.note?.trim() || null, t.yearMonth);
        break;
      }
      case "not_done": {
        if (!d.day_id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        markNotDone({ dayId: d.day_id, branchId, managerId: actorId, note: d.note ?? "" });
        const t = reviewTarget(d.day_id);
        pushEvidenceReview("not_done", t.performerId, t.positionName, t.date, d.note?.trim() || null, t.yearMonth);
        break;
      }
      case "approve_swap": case "reject_swap": {
        if (!d.swap_id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const approve = d.action === "approve_swap";
        decideSwap({ swapId: d.swap_id, branchId, managerId: actorId, approve, note: d.note });
        const base = (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");
        for (const n of swapNotices(d.swap_id, approve ? "approved" : "rejected"))
          pushIndividually(n.to, noticeFlex({ title: n.title, lines: n.lines, url: `${base}/staff/persona/special-duty?month=${ym}`, button: "เปิดดู" })).catch((e) => console.error("swap push", e));
        break;
      }
      case "absent": {
        if (!d.day_id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        markAbsent({ dayId: d.day_id, branchId, managerId: actorId });
        break;
      }
      case "substitute": {
        if (!d.day_id || !d.user_id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        assignSubstitute({ dayId: d.day_id, branchId, performerId: d.user_id, managerId: actorId });
        break;
      }
      case "approve_change": case "reject_change": {
        if (!d.request_id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const approve = d.action === "approve_change";
        const r = decideDutyChange({ requestId: d.request_id, branchId, managerId: actorId, approve, toUserId: d.user_id ?? null, note: d.note });
        if (r.replacement) pushReplacement(r.replacement, ym);
        pushChangeDecided(r.requesterId, r.positionName, r.date, r.approved, r.decisionNote, ym);
        break;
      }
      case "replace": {
        // Change who does a day (sick leave or any reason) — the reason is mandatory and kept with the change.
        if (!d.day_id || !d.user_id || !d.reason_type) return NextResponse.json({ ok: false, error: "reason_required", message: EVIDENCE_TEXT.reason_required }, { status: 422 });
        const r = replaceDutyWorker({ dayId: d.day_id, branchId, toUserId: d.user_id, reasonType: d.reason_type, note: d.note, managerId: actorId });
        pushReplacement(r, ym);
        break;
      }
      case "publish": {
        const r = publishSchedule({ branchId, yearMonth: ym, actorId, allowUnfilled: d.allow_unfilled === true });
        if (!r.published) return NextResponse.json({ ok: false, error: "unfilled_days", unfilled: r.unfilled }, { status: 409 });
        const branch = getDb().prepare("SELECT name FROM branches WHERE id = ?").get(branchId) as { name: string };
        const base = (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");
        for (const duty of r.duties) {
          pushIndividually([duty.lineUserId], schedulePublishedFlex({ branchName: branch.name, yearMonth: ym, days: duty.days, url: `${base}/staff/persona/special-duty?month=${ym}` }))
            .catch((e) => console.error("special duty publish push", e));
        }
        break;
      }
    }
    logPersonaAction(actorId, `special_duty.${d.action}`, branchId);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof SpecialDutyError) return NextResponse.json({ ok: false, error: e.code }, { status: 409 });
    if (e instanceof SwapError) return NextResponse.json({ ok: false, error: e.code, message: SWAP_TEXT[e.code] ?? e.code }, { status: 422 });
    if (e instanceof EvidenceError) return NextResponse.json({ ok: false, error: e.code, message: EVIDENCE_TEXT[e.code] ?? e.code }, { status: 422 });
    throw e;
  }
}
