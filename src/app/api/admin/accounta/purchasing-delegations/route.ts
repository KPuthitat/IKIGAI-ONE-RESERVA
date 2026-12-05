import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { logPersonaAction } from "@/lib/db";
import { acknowledgeDelegation, cancelDelegation, declineDelegation, DelegationError, pendingForSupervisor } from "@/lib/pr-delegation";
import { pushIndividually, noticeFlex } from "@/lib/special-duty-notify";
import { getDb } from "@/lib/db";

// A supervisor's side of the delegated PR keying (owner 2026-12-05): see who asked, acknowledge with the PIN, or decline.
//   GET  → { pending }
//   POST { action: acknowledge | decline | revoke, id, pin? }

export const dynamic = "force-dynamic";

const Body = z.object({ action: z.enum(["acknowledge", "decline", "revoke"]), id: z.number().int().positive(), pin: z.string().max(8).optional() }).strict();

export async function GET() {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  return NextResponse.json({ ok: true, pending: pendingForSupervisor(user.id) });
}

function tellDelegate(delegateUserId: number, title: string, lines: string[]): void {
  const l = (getDb().prepare("SELECT line_user_id AS l FROM users WHERE id = ?").get(delegateUserId) as { l: string | null } | undefined)?.l ?? null;
  const base = (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");
  pushIndividually([l], noticeFlex({ title, lines, url: `${base}/staff/purchasing`, button: "เปิดหน้าสั่งซื้อ" })).catch((e) => console.error("delegation notify delegate", e));
}

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  const d = parsed.data;
  try {
    if (d.action === "acknowledge") {
      const dg = acknowledgeDelegation(d.id, user.id, d.pin ?? "");
      logPersonaAction(user.id, "purchasing.delegation.acknowledge", dg.id);
      tellDelegate(dg.delegateUserId, "หัวหน้างานรับทราบแล้ว", [`${dg.supervisorName} รับทราบให้คีย์ใบขอซื้อ (PR) แทนได้วันนี้`, "คีย์ได้จนถึงเที่ยงคืน"]);
      return NextResponse.json({ ok: true, delegation: dg });
    }
    if (d.action === "decline") {
      const dg = declineDelegation(d.id, user.id);
      logPersonaAction(user.id, "purchasing.delegation.decline", dg.id);
      tellDelegate(dg.delegateUserId, "หัวหน้างานยังไม่รับทราบ", [`${dg.supervisorName} ไม่รับทราบคำขอคีย์ PR แทน`]);
      return NextResponse.json({ ok: true, delegation: dg });
    }
    const dg = cancelDelegation(d.id, user.id);
    logPersonaAction(user.id, "purchasing.delegation.revoke", dg.id);
    return NextResponse.json({ ok: true, delegation: dg });
  } catch (e) {
    if (e instanceof DelegationError) return NextResponse.json({ error: e.code, message: e.message }, { status: e.code === "forbidden" ? 403 : e.code === "bad_pin" || e.code === "no_pin" ? 401 : 409 });
    throw e;
  }
}
