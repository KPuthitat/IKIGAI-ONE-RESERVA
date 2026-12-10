import { NextResponse } from "next/server";
import { z } from "zod";
import { canModule, requireUser } from "@/lib/auth";
import { isApprover, viewerOf } from "@/lib/purchasing";
import { getDb } from "@/lib/db";
import { budgetBoxes, closeMonth, CloseError, reopenMonth } from "@/lib/budget-boxes";

// Budget boxes of the active branch (owner 2026-12-10).
//   GET  ?ym=YYYY-MM                       → the month's boxes (live, or the locked snapshot when closed)
//   POST {action:"close", ym, acknowledge?} → lock the month (executives / the owner; a month with warnings needs acknowledge)
//   POST {action:"reopen", ym}              → unlock it (the system owner only)
export const dynamic = "force-dynamic";
const todayBkk = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
function gate() {
  const user = requireUser();
  const viewer = viewerOf(user);
  return { user, allowed: canModule(user, "accounta.manage") || isApprover(viewer), mayClose: user.role === "super_admin" || isApprover(viewer), branchId: user.activeBranchId ?? null };
}
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("close"), ym: z.string().regex(/^\d{4}-\d{2}$/), acknowledge: z.boolean().optional() }),
  z.object({ action: z.literal("reopen"), ym: z.string().regex(/^\d{4}-\d{2}$/) })
]);

export function GET(req: Request) {
  const { allowed, mayClose, branchId, user } = gate();
  if (!allowed) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (branchId == null) return NextResponse.json({ error: "no_active_branch", message: "เลือกสาขาก่อน" }, { status: 400 });
  const today = todayBkk();
  const q = new URL(req.url).searchParams.get("ym") ?? "";
  const ym = /^\d{4}-\d{2}$/.test(q) ? q : today.slice(0, 7);
  const branchName = (getDb().prepare("SELECT name FROM branches WHERE id = ?").get(branchId) as { name: string } | undefined)?.name ?? "";
  return NextResponse.json({ ok: true, ym, today, branchName, mayClose, mayReopen: user.role === "super_admin", data: budgetBoxes(branchId, ym, today) });
}
export async function POST(req: Request) {
  const { user, mayClose, branchId } = gate();
  if (!mayClose) return NextResponse.json({ error: "forbidden", message: "เฉพาะผู้บริหารหรือเจ้าของระบบ" }, { status: 403 });
  if (branchId == null) return NextResponse.json({ error: "no_active_branch", message: "เลือกสาขาก่อน" }, { status: 400 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  try {
    const d = p.data;
    if (d.action === "close") { const data = closeMonth(branchId, d.ym, todayBkk(), user.id, !!d.acknowledge); return NextResponse.json({ ok: true, data }); }
    if (user.role !== "super_admin") return NextResponse.json({ error: "forbidden", message: "เปิดเดือนที่ปิดแล้วได้เฉพาะเจ้าของระบบ" }, { status: 403 });
    reopenMonth(branchId, d.ym, user.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof CloseError) return NextResponse.json({ error: e.code, message: e.message, warnings: e.warnings }, { status: e.code === "warnings" ? 409 : 422 });
    throw e;
  }
}
