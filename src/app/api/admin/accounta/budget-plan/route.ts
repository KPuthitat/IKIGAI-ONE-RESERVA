import { NextResponse } from "next/server";
import { z } from "zod";
import { canModule, requireUser } from "@/lib/auth";
import { isApprover, viewerOf } from "@/lib/purchasing";
import { getDb, logPersonaAction } from "@/lib/db";
import { planTable, setPlanPct } from "@/lib/budget-plan";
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
  return NextResponse.json({ ok: true, branchName: branch?.name ?? "", today, table: planTable(branchId, year, today), targets: { default: getMonthlyTarget(branchId), months } });
}

export async function POST(req: Request) {
  const { user, allowed, branchId } = gate();
  if (!allowed) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (branchId == null) return NextResponse.json({ error: "no_active_branch", message: "เลือกสาขาก่อน" }, { status: 400 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  try {
    const d = p.data;
    if (d.action === "set_pct") setPlanPct(branchId, d.scope, d.key, d.pct);
    else if (d.scope === "default") setMonthlyTarget(branchId, d.target);
    else setMonthlyTargetFor(branchId, d.scope, d.target);
    logPersonaAction(user.id, d.action === "set_pct" ? "budget_plan.pct" : "budget_plan.sales", branchId);
    return NextResponse.json({ ok: true });
  } catch (e) { return NextResponse.json({ error: "invalid", message: e instanceof Error && e.message === "bad_key" ? "หมวดไม่ถูกต้อง" : "ค่าไม่ถูกต้อง" }, { status: 422 }); }
}
