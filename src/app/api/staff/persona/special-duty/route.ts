import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, userHasBranch } from "@/lib/auth";
import { AccessError, getAnonymousSlots, getMyDuties, getPublishedSchedule } from "@/lib/special-duty-access";
import { getMonth } from "@/lib/special-duty";
import { setUserBookings } from "@/lib/special-duty-rules";
import { RULE_TEXT, viewerOf } from "@/lib/special-duty-viewer";

// GET  ?month=YYYY-MM          → anonymous slot states for the caller + their own duties
// PUT  {month, position_id, dates[]} → replace the caller's days for one position (all or nothing)

const YM = z.string().regex(/^\d{4}-\d{2}$/);

export async function GET(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (!user.activeBranchId || !userHasBranch(user, user.activeBranchId)) return NextResponse.json({ error: "no_active_branch" }, { status: 400 });
  const month = YM.safeParse(new URL(req.url).searchParams.get("month"));
  if (!month.success) return NextResponse.json({ error: "invalid_month" }, { status: 400 });
  const v = viewerOf(user);
  const branchId = user.activeBranchId;
  const m = getMonth(branchId, month.data);
  if (!m.enabled) return NextResponse.json({ error: "month_off" }, { status: 409 });
  const mine = getMyDuties(v, branchId, month.data);
  const revealed = ["special_published", "in_progress", "settled"].includes(m.status);
  // Last month's duties still waiting for the evidence photos (owner 2026-12-02): they can only be sent on LAST month's page, which nothing linked to.
  const prevYm = (() => { const [y, mo] = month.data.split("-").map(Number); return new Date(Date.UTC(y, mo - 2, 1)).toISOString().slice(0, 7); })();
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  let prevPending: { month: string; count: number } | null = null;
  try {
    if (!revealed && getMonth(branchId, prevYm).enabled) {
      const n = getMyDuties(v, branchId, prevYm).filter((d) => d.iDoIt && ["booked", "assigned", "covered"].includes(d.status) && d.date <= today).length;
      if (n > 0) prevPending = { month: prevYm, count: n };
    }
  } catch { /* the banner is a convenience — never break the page */ }
  try {
    // Booking stages show the anonymous calendar; once published the names of the own branch are shown instead.
    if (revealed) return NextResponse.json({ status: m.status, slots: null, mine, schedule: getPublishedSchedule(v, branchId, month.data), prevPending });
    return NextResponse.json({ status: m.status, slots: getAnonymousSlots(v, branchId, month.data), mine, schedule: null, prevPending });
  } catch (e) {
    if (e instanceof AccessError) return NextResponse.json({ error: e.code }, { status: e.code === "forbidden" ? 403 : 409 });
    throw e;
  }
}

const Put = z.object({ month: YM, position_id: z.number().int().positive(), dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(31) });

export async function PUT(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (!user.activeBranchId || !userHasBranch(user, user.activeBranchId)) return NextResponse.json({ error: "no_active_branch" }, { status: 400 });
  const p = Put.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const r = setUserBookings({ userId: user.id, branchId: user.activeBranchId, yearMonth: p.data.month, positionId: p.data.position_id, dates: p.data.dates });
  if (r.ok) return NextResponse.json({ ok: true });
  return NextResponse.json({ ok: false, errors: r.errors.map((e) => ({ ...e, message: RULE_TEXT[e.code] ?? e.code })) }, { status: 422 });
}
