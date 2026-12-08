import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { viewerOf } from "@/lib/purchasing";
import { memoBranches } from "@/lib/memos-api";
import { mayShare, makeTrackToken, trackView, TRACK_DAYS } from "@/lib/purchase-track-link";

// POST { key: "m12" | "p7" } → the public track-and-trace link for that memo / PR (owner 2026-12-08). Only someone who can already see it on the tracker may make one.
export const dynamic = "force-dynamic";
const Body = z.object({ key: z.string().regex(/^[mp]\d{1,9}$/) });
export async function POST(req: Request) {
  // any signed-in person: the REQUESTER of a purchase is often plain staff, and may share only what they can already see (mayShare)
  const user = getSessionUser();
  if (!user) return NextResponse.json({ ok: false, error: "unauthenticated" }, { status: 401 });
  const viewer = viewerOf(user);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 });
  const kind = parsed.data.key[0] as "m" | "p", id = Number(parsed.data.key.slice(1));
  if (!mayShare(viewer, kind, id, memoBranches(viewer).map((b) => b.id))) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  if (!trackView(kind, id)) return NextResponse.json({ ok: false, error: "not_shareable", message: "ใบขอเบิกเงินสร้างลิงก์สาธารณะไม่ได้" }, { status: 400 });
  const origin = new URL(req.url).origin;
  return NextResponse.json({ ok: true, url: `${origin}/track/${encodeURIComponent(makeTrackToken(kind, id))}`, days: TRACK_DAYS });
}
