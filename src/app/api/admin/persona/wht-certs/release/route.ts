import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, userCanViewPayroll, userHasBranch } from "@/lib/auth";
import { getDb, logPersonaAction } from "@/lib/db";
import { setWhtMonthReleased } from "@/lib/wht-cert-data";

// POST {ym, mode: "monthly" | "each" | null} — let employees download their own 50 ทวิ for that month (null = take it back).
const Body = z.object({ ym: z.string().regex(/^\d{4}-\d{2}$/), mode: z.enum(["monthly", "each"]).nullable() });

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (!userCanViewPayroll(user)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const branchId = user.activeBranchId;
  if (!branchId || !userHasBranch(user, branchId)) return NextResponse.json({ error: "no_active_branch" }, { status: 400 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const companyId = (getDb().prepare("SELECT company_id AS c FROM branches WHERE id = ?").get(branchId) as { c: number | null } | undefined)?.c ?? null;
  if (companyId == null) return NextResponse.json({ error: "no_company" }, { status: 400 });
  setWhtMonthReleased(companyId, p.data.ym, p.data.mode, user.id);
  logPersonaAction(user.id, p.data.mode ? "wht_cert.release" : "wht_cert.unrelease", companyId);
  return NextResponse.json({ ok: true });
}
