import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { dutyDaysInLeave } from "@/lib/leave-duty-cover";

// GET /api/persona/leave/duty-days?from=YYYY-MM-DD&to=YYYY-MM-DD
// The caller's special-duty days inside a leave range, each with the people who could stand in.
export async function GET(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const u = new URL(req.url);
  const from = u.searchParams.get("from") ?? "", to = u.searchParams.get("to") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return NextResponse.json({ days: [] });
  return NextResponse.json({ days: dutyDaysInLeave(user.id, from, to) });
}
