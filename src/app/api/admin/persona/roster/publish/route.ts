import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, userHasBranch } from "@/lib/auth";
import { getDb, logPersonaAction, type Branch } from "@/lib/db";
import { notifyToStaffGroup, rosterPublishedFlex } from "@/lib/line";
import { recordPublish } from "@/lib/roster";
import { getMonthState, publishMonth, relockMonth } from "@/lib/roster-lock";
import { openBookingOnPublish } from "@/lib/special-duty-roster";
import { bookingOpenFlex, pushIndividually } from "@/lib/special-duty-notify";

// POST /api/admin/persona/roster/publish
//
// Send a "monthly roster is ready / has been edited" notification to
// the global executive group. Distinct from the silent edit-log row
// that every assignment write inserts — this is the explicit
// "broadcast to staff" action the supervisor takes when the month is
// ready (or when they want to inform staff about a post-publish
// change).
//
// Body: { year_month: "YYYY-MM", kind: "publish" | "edit", note?: string }

const Body = z.object({
  year_month: z.string().regex(/^\d{4}-\d{2}$/, "invalid_year_month"),
  kind: z.enum(["publish", "edit", "relock"]),
  note: z.string().max(500).optional()
});

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "super_admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (!user.activeBranchId) return NextResponse.json({ error: "no_active_branch" }, { status: 400 });
  if (!userHasBranch(user, user.activeBranchId)) return NextResponse.json({ error: "branch_forbidden" }, { status: 403 });

  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", detail: parsed.error.flatten() }, { status: 400 });
  const d = parsed.data;

  const db = getDb();
  const branch = db.prepare("SELECT * FROM branches WHERE id = ?")
    .get(user.activeBranchId) as Branch | undefined;
  if (!branch) return NextResponse.json({ error: "branch_not_found" }, { status: 404 });

  // Month state (owner 2026-12-19): "publish" opens a draft month (clock-in works only after this); "edit" announces a
  // PIN-unlocked month's changes and locks it again; "relock" cancels an unlock that changed nothing.
  const st = getMonthState(branch.id, d.year_month);
  if (d.kind === "relock") {
    if (st.status !== "unlocked") return NextResponse.json({ error: "not_unlocked" }, { status: 409 });
    if (st.pending_edit) return NextResponse.json({ error: "has_edits_announce_instead" }, { status: 409 });
    relockMonth(branch.id, d.year_month);
    logPersonaAction(user.id, "roster.relock", branch.id);
    return NextResponse.json({ ok: true });
  }
  let editedSince: string | null = null;
  if (d.kind === "publish") {
    const r = publishMonth(branch.id, d.year_month, user.id);
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 409 });
  } else {
    if (st.status === "draft") return NextResponse.json({ error: "not_published" }, { status: 409 });
    if (!st.pending_edit) return NextResponse.json({ error: "nothing_to_announce" }, { status: 409 });
    editedSince = st.unlocked_at;
    relockMonth(branch.id, d.year_month);
  }

  // 1. Log first so audit captures the action even if LINE flakes.
  const logId = recordPublish(branch.id, d.year_month, d.kind, user.id, d.note ?? null);
  logPersonaAction(user.id, `roster.${d.kind}`, logId);

  // 2. Resolve the staff-facing calendar URL. Same pattern other
  //    Flex callers use — getPublicBaseUrl gives the env-driven base
  //    so the link works regardless of local/prod.
  const baseUrl = (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");
  const calendarUrl = `${baseUrl || ""}/staff/persona/calendar?month=${d.year_month}`;

  const flex = rosterPublishedFlex({
    branchName: branch.name,
    yearMonth: d.year_month,
    kind: d.kind,
    note: d.note ?? null,
    calendarUrl,
    headerColor: branch.brand_color
  });

  // Fire-and-forget — don't block the response on LINE delivery.
  // Routes through the NOKHOOK OS global group when configured (this is
  // a PERSONA-wide announcement, not a booking thing), falling back
  // to the branch's group when global isn't set up.
  notifyToStaffGroup(branch, flex, "global").catch((e) =>
    console.error("roster publish notify error", e)
  );

  // 2b. An announced edit also tells each person whose shifts were touched since the unlock, personally.
  if (d.kind === "edit") {
    try {
      const since = editedSince ?? new Date(Date.now() - 86400_000).toISOString();
      const who = getDb().prepare(`
        SELECT DISTINCT u.line_user_id AS id FROM roster_assignments ra JOIN users u ON u.id = ra.user_id
        WHERE ra.branch_id = ? AND ra.assignment_date LIKE ? AND COALESCE(ra.updated_at, ra.created_at) >= ?
          AND u.line_user_id IS NOT NULL AND TRIM(u.line_user_id) <> '' AND u.status NOT IN ('disabled', 'resigned', 'terminated')
      `).all(branch.id, `${d.year_month}-%`, since) as Array<{ id: string }>;
      pushIndividually(who.map((w) => w.id), flex).catch((e) => console.error("roster edit push error", e));
    } catch (e) { console.error("roster edit push error", e); }
  }

  // 3. ตำแหน่งงานค่าตอบแทนพิเศษ: the first publish opens booking for branches that enabled the
  //    month, and each eligible person is invited individually. Never blocks the publish.
  let specialDuty: { opened: boolean; gaps: number } = { opened: false, gaps: 0 };
  if (d.kind === "publish") {
    try {
      const r = openBookingOnPublish({ branchId: branch.id, yearMonth: d.year_month, actorId: user.id });
      specialDuty = { opened: r.opened, gaps: r.gaps.length };
      if (r.opened) {
        const url = `${baseUrl}/staff/persona/special-duty?month=${d.year_month}`;
        pushIndividually(r.audience.map((a) => a.lineUserId), bookingOpenFlex({ branchName: branch.name, yearMonth: d.year_month, closeDate: r.closeDate, url }))
          .catch((e) => console.error("special duty invite error", e));
      }
    } catch (e) { console.error("special duty open error", e); }
  }

  return NextResponse.json({ ok: true, log_id: logId, special_duty: specialDuty });
}
