import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { createQuickItem, QuickItemError } from "@/lib/inventa-quick-item";

// POST /api/inventa/items/quick — enter a brand-new item from a purchase request line. Name + supplier required; `confirm_new` must be true once the
// person has seen (and passed over) the similar items, otherwise the server answers 409 with the list.
export const dynamic = "force-dynamic";
const Body = z.object({ name: z.string().max(200), supplier_id: z.number().int().positive().nullable(), unit: z.string().max(40).nullable().optional(), cost_price: z.number().min(0).nullable().optional(), category: z.string().max(80).nullable().optional(), confirm_new: z.boolean().default(false) });
export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  try {
    const d = p.data;
    const r = createQuickItem(getDb(), { branchId: user.activeBranchId ?? null, userId: user.id, name: d.name, supplierId: d.supplier_id, unit: d.unit, costPrice: d.cost_price, category: d.category, confirmNew: d.confirm_new });
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    if (e instanceof QuickItemError) return NextResponse.json({ error: e.code, message: e.message, similar: e.similar ?? [] }, { status: e.code === "similar_exists" || e.code === "duplicate" ? 409 : 422 });
    throw e;
  }
}
