import { NextResponse } from "next/server";
import { z } from "zod";
import { logPersonaAction } from "@/lib/db";
import { sendSurveyCard, sendSurveyReminder } from "@/lib/survey-line";
import { closeSurvey, deleteSurvey, makeSurveyAnonymous, updateSurveyDetails, reopenSurvey, resultsOf, resultsText } from "@/lib/surveys";
import { adminGate, errorResponse } from "@/lib/surveys-api";

// GET  → the results of one survey (names are left out when it is anonymous), plus a plain-text digest
// POST {action: "close" | "reopen" | "line_card" (post the card to the staff group again) | "line_reminder" (post the who-has-not-answered reminder) | "delete" (permanent) | "make_anonymous" (hide who answered, one way)}

const Body = z.object({ action: z.enum(["close", "reopen", "line_card", "line_reminder", "delete", "make_anonymous", "update_details"]), description: z.string().max(1000).optional(), closes_on: z.string().nullable().optional() });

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
    if (p.data.action === "line_card" || p.data.action === "line_reminder") {
      const r = p.data.action === "line_card" ? await sendSurveyCard(id) : await sendSurveyReminder(id);
      logPersonaAction(g.user.id, `survey_${p.data.action}`, id);
      return NextResponse.json({ ok: true, line: r });
    }
    if (p.data.action === "update_details") { updateSurveyDetails(id, { description: p.data.description, closesOn: p.data.closes_on }); logPersonaAction(g.user.id, "survey_update_details", id); return NextResponse.json({ ok: true }); }
    if (p.data.action === "make_anonymous") { makeSurveyAnonymous(id); logPersonaAction(g.user.id, "survey_make_anonymous", id); return NextResponse.json({ ok: true }); }
    if (p.data.action === "delete") { deleteSurvey(id); logPersonaAction(g.user.id, "survey_delete", id); return NextResponse.json({ ok: true }); }
    if (p.data.action === "close") closeSurvey(id); else reopenSurvey(id);
    logPersonaAction(g.user.id, `survey_${p.data.action}`, id);
    return NextResponse.json({ ok: true });
  } catch (e) { return errorResponse(e); }
}
