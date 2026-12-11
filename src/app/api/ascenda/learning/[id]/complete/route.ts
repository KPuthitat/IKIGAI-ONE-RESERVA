import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { LearningError, LEARNING_ERROR_TH, completeItem } from "@/lib/learning";

export const dynamic = "force-dynamic";

const Body = z.object({ answers: z.array(z.number().int().min(0).max(3)).max(3), confirmed: z.boolean() });

// POST → claim the credit
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const u = getSessionUser();
  if (!u) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  try { return NextResponse.json({ ok: true, ...completeItem(Number(params.id), u.id, p.data.answers, p.data.confirmed) }); }
  catch (e) { if (e instanceof LearningError) return NextResponse.json({ error: e.code, message: LEARNING_ERROR_TH[e.code] }, { status: e.code === "not_found" ? 404 : 400 }); throw e; }
}
