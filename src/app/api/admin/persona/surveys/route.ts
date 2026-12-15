import { NextResponse } from "next/server";
import { getDb, logPersonaAction } from "@/lib/db";
import { createSurvey, listForAdmin } from "@/lib/surveys";
import { sendSurveyCard } from "@/lib/survey-line";
import { adminGate, errorResponse, SurveyBody } from "@/lib/surveys-api";

// GET  → every survey with its answered / audience counts, plus the branches a survey can be limited to
// POST {title, description?, anonymous?, branch_id?, closes_on?, questions[]} → create (open at once)

export async function GET() {
  const g = adminGate(); if ("error" in g) return g.error;
  const branches = getDb().prepare("SELECT id, name FROM branches WHERE status != 'closed' ORDER BY display_order, name").all() as Array<{ id: number; name: string }>;
  return NextResponse.json({ ok: true, surveys: listForAdmin(), branches });
}

export async function POST(req: Request) {
  const g = adminGate(); if ("error" in g) return g.error;
  const p = SurveyBody.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  const d = p.data;
  try {
    const id = createSurvey({
      title: d.title, description: d.description, anonymous: d.anonymous, branchId: d.branch_id ?? null, closesOn: d.closes_on ?? null,
      questions: d.questions.map((q) => ({ kind: q.kind, label: q.label, options: q.options, maxCount: q.max_count, required: q.required }))
    }, g.user.id);
    logPersonaAction(g.user.id, "survey_create", id);
    // the LINE card goes out at once unless the admin turned it off; a missing group is reported, never an error
    const line = d.send_line === false ? { ok: false, skipped: "off" } : await sendSurveyCard(id).catch((e) => ({ ok: false, error: String(e) }));
    return NextResponse.json({ ok: true, id, line });
  } catch (e) { return errorResponse(e); }
}
