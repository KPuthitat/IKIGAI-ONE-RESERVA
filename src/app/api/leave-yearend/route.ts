import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { YearEndError, cancelChoice, requestChoice } from "@/lib/leave-yearend";

export const dynamic = "force-dynamic";
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("request"), type: z.enum(["annual", "holiday"]), carryDays: z.number().min(0).max(365), cashDays: z.number().min(0).max(365) }),
  z.object({ action: z.literal("cancel"), id: z.number().int().positive() })
]);
export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  try {
    if (p.data.action === "request") requestChoice(user.id, p.data.type, p.data.carryDays, p.data.cashDays);
    else cancelChoice(p.data.id, user.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof YearEndError) return NextResponse.json({ error: e.code, message: e.message }, { status: 400 });
    throw e;
  }
}
