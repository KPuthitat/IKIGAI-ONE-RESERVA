import { NextResponse } from "next/server";
import { z } from "zod";
import { logPersonaAction } from "@/lib/db";
import { closeSurvey, reopenSurvey, resultsOf, resultsText } from "@/lib/surveys";
import { adminGate, errorResponse } from "@/lib/surveys-api";

// GET  → the results of one survey (names are left out when it is anonymous), plus a plain-text digest
// POST {action: "close" | "reopen"}

const Body = z.object({ action: z.enum(["close", "reopen"]) });

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const g = adminGate(); if ("error" in g) return g.error;
  try { const r = resultsOf(Number(params.id)); return NextResponse.json({ ok: true, results: r, text: resultsText(r) }); } catch (e) { return errorResponse(e); }
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const g = adminGate(); if ("error" in g) return g.error;
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const id = Number(params.id);
  try {
    if (p.data.action === "close") closeSurvey(id); else reopenSurvey(id);
    logPersonaAction(g.user.id, `survey_${p.data.action}`, id);
    return NextResponse.json({ ok: true });
  } catch (e) { return errorResponse(e); }
}
