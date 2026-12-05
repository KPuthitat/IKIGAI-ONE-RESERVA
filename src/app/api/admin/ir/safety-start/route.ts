import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth";
import { getSafetyStartDate, setSafetyStartDate } from "@/lib/safety-stats";
import { logPersonaAction } from "@/lib/db";

// First day the staff-accident statistics count from (owner 2026-12-05: the effective date of the latest
// insurance policy year; the count resets every 1 Jan after that year). Company-wide.
//   GET  → { startDate }
//   POST { startDate: "YYYY-MM-DD" }

export const dynamic = "force-dynamic";

const Body = z.object({ startDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict();

export function GET() {
  requirePermission("ir.manage");
  return NextResponse.json({ ok: true, startDate: getSafetyStartDate() });
}

export async function POST(req: Request) {
  const user = requirePermission("ir.manage");
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", message: "วันที่ไม่ถูกต้อง" }, { status: 400 });
  const d = parsed.data.startDate;
  if (Number.isNaN(Date.parse(`${d}T00:00:00Z`)) || new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) !== d) {
    return NextResponse.json({ error: "invalid_date", message: "วันที่ไม่ถูกต้อง" }, { status: 400 });
  }
  setSafetyStartDate(d);
  logPersonaAction(user.id, "ir.safety_start_set", 0);
  return NextResponse.json({ ok: true, startDate: getSafetyStartDate() });
}
