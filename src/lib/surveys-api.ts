// Shared helpers for the survey routes (Next route files may only export handlers).
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, isAdminCapable } from "./auth";
import { SurveyError, SURVEY_ERROR_TH } from "./surveys";

export function adminGate() {
  const user = getSessionUser();
  if (!user) return { error: NextResponse.json({ error: "unauthenticated" }, { status: 401 }) } as const;
  if (!isAdminCapable(user)) return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) } as const;
  return { user } as const;
}

export const SurveyBody = z.object({
  title: z.string().max(200),
  description: z.string().max(1000).optional(),
  anonymous: z.boolean().optional(),
  branch_id: z.number().int().positive().nullable().optional(),
  user_ids: z.array(z.number().int().positive()).max(500).optional(),
  send_line: z.boolean().optional(),
  closes_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  questions: z.array(z.object({
    kind: z.enum(["single", "multi", "count", "text"]),
    label: z.string().max(400),
    options: z.array(z.string().max(200)).max(30).optional(),
    max_count: z.number().int().min(1).max(20).optional(),
    required: z.boolean().optional()
  })).max(30)
});

export function errorResponse(e: unknown) {
  if (e instanceof SurveyError) {
    const status = e.code === "not_found" ? 404 : e.code === "closed" ? 409 : e.code === "not_audience" ? 403 : 400;
    return NextResponse.json({ error: e.code, message: SURVEY_ERROR_TH[e.code] }, { status });
  }
  throw e;
}
