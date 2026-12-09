import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, userHasBranch } from "@/lib/auth";
import { getDb, logPersonaAction } from "@/lib/db";
import { closedWeekdaysOf, listClosedDates, liveBookingsByDate } from "@/lib/branch-closures";
import { setClosedDates } from "@/lib/purchase-quota";
import { eventNotesByDate } from "@/lib/event-notes";

// The active branch's closed dates for one month (owner 2026-12-09: set in RESERVA, one source for booking, forecast and quota).
//   GET  ?month=YYYY-MM          → { dates, weekly, bookings: {date: n}, holidays: {date: name}, notes: {date: [..]} }
//   POST { month, dates: [...] } → replace that month's closed dates; also tells how many live bookings sit on them
export const dynamic = "force-dynamic";
const Month = z.string().regex(/^\d{4}-\d{2}$/);
const Body = z.object({ month: Month, dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(31) }).strict();

function gate() {
  const user = getSessionUser();
  if (!user) return { error: NextResponse.json({ error: "unauthenticated" }, { status: 401 }) };
  if (user.role !== "admin" && user.role !== "super_admin") return { error: NextResponse.json({ error: "ต้องเป็นแอดมิน" }, { status: 403 }) };
  const branchId = user.activeBranchId ?? null;
  if (branchId == null) return { error: NextResponse.json({ error: "no_active_branch" }, { status: 400 }) };
  if (user.role !== "super_admin" && !userHasBranch(user, branchId)) return { error: NextResponse.json({ error: "ไม่มีสิทธิ์เข้าสาขานี้" }, { status: 403 }) };
  return { user, branchId };
}

export function GET(req: Request) {
  const g = gate(); if ("error" in g) return g.error;
  const m = Month.safeParse(new URL(req.url).searchParams.get("month"));
  if (!m.success) return NextResponse.json({ error: "invalid_month" }, { status: 400 });
  const ym = m.data, first = `${ym}-01`, last = `${ym}-31`;
  const holidays: Record<string, string> = {};
  for (const h of getDb().prepare("SELECT date, name_th FROM public_holidays WHERE date BETWEEN ? AND ?").all(first, last) as Array<{ date: string; name_th: string }>) holidays[h.date] = h.name_th;
  let notes: Record<string, string[]> = {};
  try { notes = eventNotesByDate(g.branchId, first, last); } catch { notes = {}; }
  return NextResponse.json({ ok: true, dates: listClosedDates(g.branchId, ym), weekly: closedWeekdaysOf(g.branchId), bookings: liveBookingsByDate(g.branchId, ym), holidays, notes });
}

export async function POST(req: Request) {
  const g = gate(); if ("error" in g) return g.error;
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  const dates = setClosedDates(g.branchId, p.data.month, p.data.dates, g.user.id);
  logPersonaAction(g.user.id, "reserva.closed_dates", g.branchId);
  const live = liveBookingsByDate(g.branchId, p.data.month);
  const conflicts = dates.filter((d) => (live[d] ?? 0) > 0).map((d) => ({ date: d, bookings: live[d] }));
  return NextResponse.json({ ok: true, dates, conflicts });
}
