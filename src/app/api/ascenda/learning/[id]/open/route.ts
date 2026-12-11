import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { LearningError, LEARNING_ERROR_TH, openItem } from "@/lib/learning";

export const dynamic = "force-dynamic";

// POST → starts the reading clock (server time) and returns the article link
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const u = getSessionUser();
  if (!u) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  try { return NextResponse.json({ ok: true, ...openItem(Number(params.id), u.id) }); }
  catch (e) { if (e instanceof LearningError) return NextResponse.json({ error: e.code, message: LEARNING_ERROR_TH[e.code] }, { status: e.code === "not_found" ? 404 : 400 }); throw e; }
}
