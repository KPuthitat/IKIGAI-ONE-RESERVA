import { NextResponse } from "next/server";
import { getSessionUser, isAdminCapable } from "@/lib/auth";
import { logPersonaAction } from "@/lib/db";
import { LearningError, LEARNING_ERROR_TH, archiveItem, getItem, markNotified, progressOf, recipientsOf } from "@/lib/learning";
import { learningFlex } from "@/lib/learning-notify";
import { pushIndividually } from "@/lib/special-duty-notify";
import { publicBase } from "@/lib/purchase-track-link";

export const dynamic = "force-dynamic";

function fail(e: unknown) {
  if (e instanceof LearningError) return NextResponse.json({ error: e.code, message: LEARNING_ERROR_TH[e.code] }, { status: e.code === "not_found" ? 404 : 400 });
  throw e;
}
function gate() {
  const u = getSessionUser();
  if (!u) return { error: NextResponse.json({ error: "unauthenticated" }, { status: 401 }) } as const;
  if (!isAdminCapable(u)) return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) } as const;
  return { user: u } as const;
}

// GET → who has / has not finished
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const g = gate(); if ("error" in g) return g.error;
  try { return NextResponse.json({ item: getItem(Number(params.id)), progress: progressOf(Number(params.id)) }); } catch (e) { return fail(e); }
}

// POST {action:"remind"|"archive"}
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const g = gate(); if ("error" in g) return g.error;
  const id = Number(params.id);
  const { action } = (await req.json().catch(() => ({}))) as { action?: string };
  try {
    if (action === "archive") { archiveItem(id); logPersonaAction(g.user.id, "learning_archive", id); return NextResponse.json({ ok: true }); }
    if (action === "remind") {
      const item = getItem(id);
      if (item.status === "archived") throw new LearningError("archived");
      const rs = recipientsOf(id, "pending");
      const pushed = await pushIndividually(rs.map((r) => r.lineUserId), learningFlex({ title: item.title, minutes: item.minutes, note: "", dueDate: item.dueDate, reminder: true, url: `${publicBase()}/staff/ascenda/learning/${id}` }));
      markNotified(id, true);
      logPersonaAction(g.user.id, "learning_remind", id);
      return NextResponse.json({ ok: true, pushed, total: rs.length });
    }
    return NextResponse.json({ error: "bad_action" }, { status: 400 });
  } catch (e) { return fail(e); }
}
