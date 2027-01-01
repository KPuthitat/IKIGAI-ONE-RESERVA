import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, isAdminCapable } from "@/lib/auth";
import { currentImpersonationContext } from "@/lib/impersonation";
import { listWishes, myWish, pendingWishes, removeOwnWish, reviewWish, saveWish, sendStatus, WishError, WISH_MAX } from "@/lib/newyear-wishes";

export const dynamic = "force-dynamic";

// GET  → the board (published wishes) + my own wish (+ for an admin: the wishes to check and who has / has not sent)
// POST {message} → leave / replace my wish (an admin checks it before it is published) · {remove:true} → take mine back
//      {review:id, publish:boolean} → an admin publishes or declines a wish
export async function GET() {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const admin = isAdminCapable(user);
  return NextResponse.json({ ok: true, wishes: listWishes(), mine: myWish(user.id), canModerate: admin, max: WISH_MAX, me: user.id, ...(admin ? { pending: pendingWishes(), status: sendStatus() } : {}) });
}

const Body = z.object({ message: z.string().max(2000).optional(), remove: z.boolean().optional(), review: z.number().int().positive().optional(), publish: z.boolean().optional() });
export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (currentImpersonationContext()) return NextResponse.json({ error: "forbidden", message: "ไม่สามารถส่งคำอวยพรแทนผู้อื่นได้" }, { status: 403 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  try {
    if (p.data.review) {
      if (!isAdminCapable(user)) return NextResponse.json({ error: "forbidden", message: "เฉพาะผู้ดูแลระบบเท่านั้น" }, { status: 403 });
      reviewWish(p.data.review, p.data.publish !== false, user.id);
    } else if (p.data.remove) removeOwnWish(user.id);
    else saveWish(user.id, p.data.message ?? "");
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof WishError) return NextResponse.json({ error: e.code, message: e.message }, { status: e.code === "not_found" ? 404 : 400 });
    throw e;
  }
}
