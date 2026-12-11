import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, isAdminCapable } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { newestId, pendingNotes, RELEASE_NOTES } from "@/lib/release-notes";

export const dynamic = "force-dynamic";
const today = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

// GET → the release notes this person has not acknowledged yet
export async function GET() {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ notes: [] }, { status: 401 });
  const row = getDb().prepare("SELECT release_ack AS a FROM users WHERE id = ?").get(user.id) as { a: string | null } | undefined;
  return NextResponse.json({ notes: pendingNotes(row?.a ?? null, isAdminCapable(user), today()) });
}

// POST {upTo} → acknowledge everything up to that note. Only the newest id is kept (overwritten) — no history.
export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const p = z.object({ upTo: z.string().min(1).max(40) }).safeParse(await req.json().catch(() => ({})));
  if (!p.success || !RELEASE_NOTES.some((n) => n.id === p.data.upTo)) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const db = getDb();
  const cur = (db.prepare("SELECT release_ack AS a FROM users WHERE id = ?").get(user.id) as { a: string | null } | undefined)?.a ?? null;
  if (cur == null || p.data.upTo > cur) db.prepare("UPDATE users SET release_ack = ? WHERE id = ?").run(p.data.upTo, user.id);
  return NextResponse.json({ ok: true, newest: newestId(RELEASE_NOTES) });
}
