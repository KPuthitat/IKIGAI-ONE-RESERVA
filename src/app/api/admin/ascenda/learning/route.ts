import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, isAdminCapable } from "@/lib/auth";
import { logPersonaAction } from "@/lib/db";
import { LearningError, LEARNING_ERROR_TH, createItem, listForAdmin, recipientsOf, markNotified, getItem, creditsForMonth, bangkokMonth } from "@/lib/learning";
import { learningFlex } from "@/lib/learning-notify";
import { pushIndividually } from "@/lib/special-duty-notify";
import { loadPickerStaff } from "@/lib/staff-picker";
import { publicBase } from "@/lib/purchase-track-link";

export const dynamic = "force-dynamic";

function gate() {
  const u = getSessionUser();
  if (!u) return { error: NextResponse.json({ error: "unauthenticated" }, { status: 401 }) } as const;
  if (!isAdminCapable(u)) return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) } as const;
  return { user: u } as const;
}

const Body = z.object({
  title: z.string().trim().min(1).max(200), url: z.string().trim().min(1).max(1000), note: z.string().max(1000).optional(),
  minutes: z.number().int().min(1).max(120), due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  questions: z.array(z.object({ question: z.string().max(300), choices: z.array(z.string().max(200)).max(4), correct: z.number().int().min(0).max(3) })).max(3),
  recipient_ids: z.array(z.number().int().positive()).min(1).max(500), notify: z.boolean().default(true)
});

// GET ?ym=YYYY-MM → items with progress + the month's credit per person + people who can be picked
export async function GET(req: Request) {
  const g = gate(); if ("error" in g) return g.error;
  const ym = new URL(req.url).searchParams.get("ym") || bangkokMonth(new Date().toISOString());
  const { staff, branches } = loadPickerStaff(g.user.activeBranchId ?? null, { allCompanies: true });
  return NextResponse.json({ ym, items: listForAdmin(), credits: creditsForMonth(ym), staff, branches });
}

// POST → create (and, unless notify=false, send the LINE card)
export async function POST(req: Request) {
  const g = gate(); if ("error" in g) return g.error;
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const d = parsed.data;
  try {
    const id = createItem({ title: d.title, url: d.url, note: d.note, minutes: d.minutes, dueDate: d.due_date ?? null, questions: d.questions, recipientIds: d.recipient_ids }, g.user.id);
    logPersonaAction(g.user.id, "learning_create", id);
    let pushed = 0, total = 0;
    if (d.notify) {
      const item = getItem(id); const rs = recipientsOf(id); total = rs.length;
      pushed = await pushIndividually(rs.map((r) => r.lineUserId), learningFlex({ title: item.title, minutes: item.minutes, note: item.note, dueDate: item.dueDate, reminder: false, url: `${publicBase()}/staff/ascenda/learning/${id}` }));
      markNotified(id, false);
    }
    return NextResponse.json({ ok: true, id, pushed, total });
  } catch (e) {
    if (e instanceof LearningError) return NextResponse.json({ error: e.code, message: LEARNING_ERROR_TH[e.code] }, { status: 400 });
    throw e;
  }
}
