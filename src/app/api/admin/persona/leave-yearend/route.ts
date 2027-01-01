import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { YearEndError, decide, markPaid, saveRule } from "@/lib/leave-yearend";

export const dynamic = "force-dynamic";
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("decide"), id: z.number().int().positive(), approve: z.boolean(), note: z.string().max(300).optional() }),
  z.object({ action: z.literal("mark_paid"), id: z.number().int().positive() }),
  z.object({ action: z.literal("save_rule"), type: z.enum(["annual", "holiday"]), carryEnabled: z.boolean(), maxCarryDays: z.number().min(0).max(365), cashEnabled: z.boolean(), maxCashDays: z.number().min(0).max(365), deadline: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable() })
]);
export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "super_admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  const owner = user.role === "super_admin", d = p.data;
  try {
    if (d.action === "save_rule") {
      if (!owner) return NextResponse.json({ error: "forbidden", message: "เฉพาะเจ้าของระบบตั้งกติกาได้" }, { status: 403 });
      saveRule({ leaveType: d.type, carryEnabled: d.carryEnabled, maxCarryDays: d.maxCarryDays, cashEnabled: d.cashEnabled, maxCashDays: d.maxCashDays, deadline: d.deadline }, user.id);
    } else if (d.action === "decide") decide(d.id, d.approve, d.note ?? "", user.id, owner);
    else markPaid(d.id, user.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof YearEndError) return NextResponse.json({ error: e.code, message: e.message }, { status: 400 });
    throw e;
  }
}
