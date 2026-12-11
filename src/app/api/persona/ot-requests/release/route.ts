import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { otReleaseForDay } from "@/lib/ot-quota";

export const dynamic = "force-dynamic";

// GET ?date=YYYY-MM-DD → how many people the system releases for OT on that day at the active branch (owner 2026-12-11)
export async function GET(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const date = new URL(req.url).searchParams.get("date") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "invalid_date" }, { status: 400 });
  const branchId = user.activeBranchId ?? null;
  if (branchId == null) return NextResponse.json({ release: null });
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  try { return NextResponse.json({ release: otReleaseForDay(branchId, date, today, user.id) }); }
  catch { return NextResponse.json({ release: null }); }
}
