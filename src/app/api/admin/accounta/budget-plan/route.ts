import { NextResponse } from "next/server";
import { z } from "zod";
import { canModule, requireUser } from "@/lib/auth";
import { isApprover, viewerOf } from "@/lib/purchasing";
import { getDb, logPersonaAction } from "@/lib/db";
import { applyPreset, businessTypeOptions, getBusinessType, PlanOver100, planTable, setBusinessType, setPlanPct } from "@/lib/budget-plan";
import { getMonthlyTarget, listMonthlyTargets, setMonthlyTarget, setMonthlyTargetFor } from "@/lib/salesa-db";

// Budget plan by the 100% rule (owner 2026-12-09), for the active branch.
//   GET  ?year=YYYY → the plan table + the sales targets (default and per month)
//   POST {action:"set_pct", scope:"YYYY"|"YYYY-MM", key, pct|null}      one percent (null = back to the default / rule)
//   POST {action:"set_sales", scope:"default"|"YYYY-MM", target|null}   the sales target (the same store ANALYTICA reads)
export const dynamic = "force-dynamic";

function gate() {
  const user = requireUser();
  const allowed = canModule(user, "accounta.manage") || isApprover(viewerOf(user));
  return { user, allowed, branchId: user.activeBranchId ?? null };
}
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("set_pct"), scope: z.string().regex(/^\d{4}(-\d{2})?$/), key: z.string().min(1).max(200), pct: z.number().min(0).max(100).nullable() }),
  z.object({ action: z.literal("set_business_type"), type: z.string().max(40).nullable() }),
  z.object({ action: z.literal("apply_preset"), year: z.number().int().min(2020).max(2100), type: z.string().max(40) }),
  z.object({ action: z.literal("set_sales"), scope: z.string().regex(/^(default|\d{4}-\d{2})$/), target: z.number().min(0).max(1_000_000_000).nullable() })
]);

export function GET(req: Request) {
  const { allowed, branchId } = gate();
  if (!allowed) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (branchId == null) return NextResponse.json({ error: "no_active_branch", message: "เลือกสาขาก่อน" }, { status: 400 });
  const year = Number(new URL(req.url).searchParams.get("year")) || new Date(Date.now() + 7 * 3600_000).getUTCFullYear();
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const branch = getDb().prepare("SELECT name FROM branches WHERE id = ?").get(branchId) as { name: string } | undefined;
  const months: Record<string, number> = {};
  for (const t of listMonthlyTargets(branchId)) if (t.ym.startsWith(String(year))) months[t.ym] = t.target;
  return NextResponse.json({ ok: true, branchName: branch?.name ?? "", today, table: planTable(branchId, year, today), targets: { default: getMonthlyTarget(branchId), months }, businessType: getBusinessType(branchId), businessTypes: businessTypeOptions() });
}

export async function POST(req: Request) {
  const { user, allowed, branchId } = gate();
  if (!allowed) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (branchId == null) return NextResponse.json({ error: "no_active_branch", message: "เลือกสาขาก่อน" }, { status: 400 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  try {
    const d = p.data;
    let extra: Record<string, unknown> = {};
    if (d.action === "set_pct") setPlanPct(branchId, d.scope, d.key, d.pct);
    else if (d.action === "set_business_type") setBusinessType(branchId, d.type);
    else if (d.action === "apply_preset") extra = applyPreset(branchId, d.year, d.type);
    else if (d.scope === "default") setMonthlyTarget(branchId, d.target);
    else setMonthlyTargetFor(branchId, d.scope, d.target);
    logPersonaAction(user.id, d.action === "set_pct" ? "budget_plan.pct" : d.action === "apply_preset" ? "budget_plan.preset" : d.action === "set_business_type" ? "budget_plan.business_type" : "budget_plan.sales", branchId);
    return NextResponse.json({ ok: true, ...extra });
  } catch (e) {
    if (e instanceof PlanOver100) return NextResponse.json({ error: "over_100", message: `รวมเกิน 100% ไม่ได้ (${e.ym} จะเป็น ${e.total}%) — ลดหมวดอื่นก่อน หรือลดเป้ากำไร` }, { status: 422 });
    return NextResponse.json({ error: "invalid", message: e instanceof Error && e.message === "bad_key" ? "หมวดไม่ถูกต้อง" : e instanceof Error && e.message === "bad_type" ? "ประเภทธุรกิจไม่ถูกต้อง" : "ค่าไม่ถูกต้อง" }, { status: 422 });
  }
}
