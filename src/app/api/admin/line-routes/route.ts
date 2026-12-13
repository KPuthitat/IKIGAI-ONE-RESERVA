import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { getDb, logPersonaAction } from "@/lib/db";
import { eventByKey, setRoute } from "@/lib/line-routing";

// PUT /api/admin/line-routes { event_key, branch_id (0 = company-wide), destination_ids } — where one notification goes (owner 2026-12-13). Owner only.
// An empty list removes the route, so the notification goes back to its old setting.
const Body = z.object({ event_key: z.string().min(1).max(60), branch_id: z.number().int().min(0), destination_ids: z.array(z.number().int().positive()).max(20) });

export async function PUT(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (user.role !== "super_admin") return NextResponse.json({ error: "forbidden_super_admin_only" }, { status: 403 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const d = p.data;
  if (!eventByKey(d.event_key)) return NextResponse.json({ error: "unknown_event", message: "ไม่รู้จักการแจ้งเตือนนี้" }, { status: 400 });
  if (d.branch_id !== 0 && !getDb().prepare("SELECT 1 FROM branches WHERE id = ?").get(d.branch_id)) return NextResponse.json({ error: "unknown_branch" }, { status: 400 });
  setRoute(d.event_key, d.branch_id, d.destination_ids);
  logPersonaAction(user.id, "line.route.set", d.branch_id);
  return NextResponse.json({ ok: true });
}
