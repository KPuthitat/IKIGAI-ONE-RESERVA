import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { getDb, logPersonaAction } from "@/lib/db";
import { sendLinePush } from "@/lib/line";
import { getPlatformChannel } from "@/lib/messaging-channels";
import { allRoutes, listDestinations } from "@/lib/line-routing";

// /api/admin/line-destinations — the register of LINE groups / people the system may message (owner 2026-12-13). Owner (super admin) only.
//   GET                          → { destinations, routes }
//   POST { kind:"group", line_id, name }   add a group by ID (groups the bot is invited to appear by themselves)
//   POST { kind:"user", user_id }          add a person (needs a linked LINE account)
//   POST { action:"test", id }             send a short test message to one destination
//   PATCH { id, name }                     rename;   DELETE ?id=                  remove (its routes go with it)
function gate() {
  const user = getSessionUser();
  if (!user) return { err: NextResponse.json({ error: "unauthenticated" }, { status: 401 }) };
  if (user.role !== "super_admin") return { err: NextResponse.json({ error: "forbidden_super_admin_only" }, { status: 403 }) };
  return { user };
}

export async function GET() {
  const g = gate(); if ("err" in g) return g.err;
  const db = getDb();
  const people = db.prepare("SELECT id, display_name AS name, nickname_th AS nick FROM users WHERE line_user_id IS NOT NULL AND line_user_id != '' AND status NOT IN ('disabled','resigned','terminated') AND COALESCE(is_test_account,0) = 0 ORDER BY display_name").all();
  return NextResponse.json({ ok: true, destinations: listDestinations(), routes: allRoutes(), people });
}

const Body = z.union([
  z.object({ action: z.literal("test"), id: z.number().int().positive() }),
  z.object({ kind: z.literal("group"), line_id: z.string().trim().regex(/^C[0-9a-f]{32}$/i, "Group ID ต้องขึ้นต้นด้วย C ตามด้วยตัวอักษร 32 ตัว"), name: z.string().trim().max(80).default("") }),
  z.object({ kind: z.literal("user"), user_id: z.number().int().positive() })
]);

export async function POST(req: Request) {
  const g = gate(); if ("err" in g) return g.err;
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: p.error.issues[0]?.message ?? "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  const d = p.data; const db = getDb();
  if ("action" in d) {
    const dest = db.prepare("SELECT line_id, name FROM line_destinations WHERE id = ?").get(d.id) as { line_id: string; name: string } | undefined;
    if (!dest) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const token = getPlatformChannel()?.channel_token?.trim();
    if (!token) return NextResponse.json({ error: "no_line", message: "ยังไม่ได้ตั้งค่า LINE OA ของระบบ" }, { status: 409 });
    const r = await sendLinePush(token, { to: dest.line_id, messages: [{ type: "text", text: "ทดสอบการแจ้งเตือนจาก NOKHOOK OS — ข้อความนี้ส่งจากหน้าตั้งค่าปลายทางไลน์" }] });
    return r.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "send_failed", message: "ส่งไม่สำเร็จ — ตรวจว่าบอทยังอยู่ในกลุ่ม" }, { status: 502 });
  }
  if (d.kind === "group") {
    db.prepare("INSERT INTO line_destinations (kind, line_id, name, bot_in) VALUES ('group', ?, ?, 1) ON CONFLICT(line_id) DO UPDATE SET name = CASE WHEN excluded.name != '' THEN excluded.name ELSE line_destinations.name END").run(d.line_id, d.name);
  } else {
    const u = db.prepare("SELECT id, display_name, line_user_id FROM users WHERE id = ?").get(d.user_id) as { id: number; display_name: string; line_user_id: string | null } | undefined;
    if (!u?.line_user_id) return NextResponse.json({ error: "no_line_user", message: "คนนี้ยังไม่ได้เชื่อมบัญชีไลน์" }, { status: 409 });
    db.prepare("INSERT INTO line_destinations (kind, line_id, name, user_id, bot_in) VALUES ('user', ?, ?, ?, 1) ON CONFLICT(line_id) DO NOTHING").run(u.line_user_id, u.display_name, u.id);
  }
  logPersonaAction(g.user.id, "line.destination.add", 0);
  return NextResponse.json({ ok: true });
}

export async function PATCH(req: Request) {
  const g = gate(); if ("err" in g) return g.err;
  const p = z.object({ id: z.number().int().positive(), name: z.string().trim().min(1).max(80) }).safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  getDb().prepare("UPDATE line_destinations SET name = ? WHERE id = ?").run(p.data.name, p.data.id);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request) {
  const g = gate(); if ("err" in g) return g.err;
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "invalid_id" }, { status: 400 });
  getDb().prepare("DELETE FROM line_destinations WHERE id = ?").run(id);
  logPersonaAction(g.user.id, "line.destination.remove", id);
  return NextResponse.json({ ok: true });
}
