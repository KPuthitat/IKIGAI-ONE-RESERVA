import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { findSimilarItems } from "@/lib/inventa-quick-item";

// GET /api/inventa/items/similar?name=… — the working branch's items with a name close to this one (asked before a new item is created).
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const name = (new URL(req.url).searchParams.get("name") ?? "").trim().slice(0, 200);
  return NextResponse.json({ ok: true, items: name ? findSimilarItems(getDb(), user.activeBranchId ?? null, name) : [] });
}
