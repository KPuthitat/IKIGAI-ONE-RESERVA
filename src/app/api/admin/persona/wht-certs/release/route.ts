import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, userCanViewPayroll, userHasBranch } from "@/lib/auth";
import { getDb, logPersonaAction } from "@/lib/db";
import { setWhtYearReleased } from "@/lib/wht-cert-data";

// POST {year, released} — let employees download their own 50 ทวิ for that year (after the accountant has checked the figures).
const Body = z.object({ year: z.number().int().min(2020).max(2100), released: z.boolean() });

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
  setWhtYearReleased(companyId, p.data.year, p.data.released, user.id);
  logPersonaAction(user.id, p.data.released ? "wht_cert.release" : "wht_cert.unrelease", companyId);
  return NextResponse.json({ ok: true });
}
