import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { listCategoriesForBranch } from "@/lib/accounta-db";

// The ACCOUNTA expense categories of the working branch for the stock-item form: each item says which category its purchases post to.
// Branch-aware (owner 2026-12-19): the branch's own names, without the categories it hides.
export const dynamic = "force-dynamic";

export async function GET() {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const rows = listCategoriesForBranch(user.activeBranchId ?? null);
  return NextResponse.json({ ok: true, categories: rows.map((r) => r.name), options: rows.map((r) => ({ name: r.name, label: r.label })) });
}
