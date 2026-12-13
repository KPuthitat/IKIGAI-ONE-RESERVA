import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";

// POST /api/persona/ot-requests/confirm { work_date, worked } — at clock-out on a day an overtime request already covers, the person says whether they
// really worked overtime (owner 2026-12-13: the system always asks). The answer is shown to the approver; it never approves or changes pay by itself.
const Body = z.object({ work_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), worked: z.boolean() });

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const r = getDb().prepare("UPDATE ot_requests SET staff_answer = ?, staff_answer_at = ? WHERE user_id = ? AND work_date = ? AND requested_until != ''")
    .run(p.data.worked ? "yes" : "no", new Date().toISOString(), user.id, p.data.work_date);
  if (!r.changes) return NextResponse.json({ error: "not_found", message: "ไม่พบคำขอทำงานล่วงเวลาของวันนั้น" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
