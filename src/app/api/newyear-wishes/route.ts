import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, isAdminCapable } from "@/lib/auth";
import { currentImpersonationContext } from "@/lib/impersonation";
import { hideWish, listWishes, myWish, removeOwnWish, saveWish, WishError, WISH_MAX } from "@/lib/newyear-wishes";

export const dynamic = "force-dynamic";

// GET  → the board (everyone's wishes) + my own wish
// POST {message} → leave / replace my wish (published to the whole board at once) · {remove:true} → take mine back · {hide:id} → an admin hides one
export async function GET() {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  return NextResponse.json({ ok: true, wishes: listWishes(), mine: myWish(user.id), canModerate: isAdminCapable(user), max: WISH_MAX, me: user.id });
}

const Body = z.object({ message: z.string().max(2000).optional(), remove: z.boolean().optional(), hide: z.number().int().positive().optional() });
export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (currentImpersonationContext()) return NextResponse.json({ error: "forbidden", message: "ไม่สามารถส่งคำอวยพรแทนผู้อื่นได้" }, { status: 403 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  try {
    if (p.data.hide) {
      if (!isAdminCapable(user)) return NextResponse.json({ error: "forbidden", message: "เฉพาะผู้ดูแลระบบเท่านั้น" }, { status: 403 });
      hideWish(p.data.hide, user.id);
    } else if (p.data.remove) removeOwnWish(user.id);
    else saveWish(user.id, p.data.message ?? "");
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof WishError) return NextResponse.json({ error: e.code, message: e.message }, { status: e.code === "not_found" ? 404 : 400 });
    throw e;
  }
}
