import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { getDb, logPersonaAction } from "@/lib/db";
import { fileOtRequest, OT_FILE_MESSAGES } from "@/lib/ot-file";

// POST /api/persona/ot-requests/file — the single OT form (owner 2026-12-09).
// kind: before | after | break. Advance vs backdated is decided server-side.
const Body = z.object({
  kind: z.enum(["before", "after", "break"]),
  work_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  from: z.string().nullish(),
  until: z.string().nullish(),
  reason: z.string().max(500).nullish()
});

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const d = parsed.data;
  const res = fileOtRequest(getDb(), {
    userId: user.id, branchId: user.activeBranchId ?? null,
    kind: d.kind, workDate: d.work_date, from: d.from ?? null, until: d.until ?? null, reason: d.reason ?? null
  });
  if (!res.ok) return NextResponse.json({ error: res.error, message: res.message ?? OT_FILE_MESSAGES[res.error] }, { status: 409 });
  logPersonaAction(user.id, `ot.file_${d.kind}_${res.timing}`, 0);
  return NextResponse.json({ ok: true, timing: res.timing, estCost: res.estCost, overBudget: res.overBudget, overQuota: res.overQuota });
}
