import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, userHasBranch } from "@/lib/auth";
import { logPersonaAction } from "@/lib/db";
import { hasAdminPin, verifyAdminPin } from "@/lib/admin-pin";
import { recordPublish } from "@/lib/roster";
import { unlockMonth } from "@/lib/roster-lock";

// POST /api/admin/persona/roster/unlock  body { year_month, reason, pin }
// A published roster month is locked. Editing it needs the admin's PIN and a written reason; the edit then takes
// effect at once and the month shows "รอประกาศแก้ไข" until the admin presses "ประกาศแก้ไข" (owner 2026-12-19).

const Body = z.object({
  year_month: z.string().regex(/^\d{4}-\d{2}$/),
  reason: z.string().min(3).max(500),
  pin: z.string().max(12)
});

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "super_admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (!user.activeBranchId) return NextResponse.json({ error: "no_active_branch" }, { status: 400 });
  if (!userHasBranch(user, user.activeBranchId)) return NextResponse.json({ error: "branch_forbidden" }, { status: 403 });
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });

  if (!hasAdminPin(user.id)) return NextResponse.json({ error: "no_pin" }, { status: 403 });
  if (!verifyAdminPin(user.id, parsed.data.pin).ok) return NextResponse.json({ error: "bad_pin" }, { status: 403 });

  const r = unlockMonth(user.activeBranchId, parsed.data.year_month, user.id, parsed.data.reason);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.error === "not_published" ? 409 : 400 });
  recordPublish(user.activeBranchId, parsed.data.year_month, "edit", user.id, `ปลดล็อก: ${parsed.data.reason.trim()}`);
  logPersonaAction(user.id, "roster.unlock", user.activeBranchId);
  return NextResponse.json({ ok: true });
}
