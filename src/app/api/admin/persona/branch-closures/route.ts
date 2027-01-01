import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { ClosureError, addClosure, removeClosure } from "@/lib/holiday-closures";

export const dynamic = "force-dynamic";
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), branchId: z.number().int().positive(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reason: z.string().max(200).optional() }),
  z.object({ action: z.literal("remove"), branchId: z.number().int().positive(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
]);
export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "super_admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  try {
    if (p.data.action === "add") addClosure(p.data.branchId, p.data.date, p.data.reason ?? "", user.id);
    else removeClosure(p.data.branchId, p.data.date);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof ClosureError) return NextResponse.json({ error: e.code, message: e.message }, { status: 400 });
    throw e;
  }
}
