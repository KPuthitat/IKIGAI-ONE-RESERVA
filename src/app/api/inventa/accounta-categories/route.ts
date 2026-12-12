import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";

// The ACCOUNTA expense categories (names only) for the stock-item form: each item can say which category its purchases post to.
export const dynamic = "force-dynamic";

export async function GET() {
  if (!getSessionUser()) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const rows = getDb().prepare("SELECT name FROM accounta_categories WHERE active = 1 ORDER BY sort_order, name COLLATE NOCASE").all() as Array<{ name: string }>;
  return NextResponse.json({ ok: true, categories: rows.map((r) => r.name) });
}
