import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { submitAnswers } from "@/lib/surveys";
import { errorResponse } from "@/lib/surveys-api";

// POST {answers: {<question id>: value}} — the signed-in person answers (or changes their answer to) a survey.
const Body = z.object({ answers: z.record(z.unknown()) });

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  try { submitAnswers(Number(params.id), user.id, p.data.answers); return NextResponse.json({ ok: true }); } catch (e) { return errorResponse(e); }
}
