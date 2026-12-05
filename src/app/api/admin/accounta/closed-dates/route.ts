import { NextResponse } from "next/server";
import { z } from "zod";
import { canModule, requireUser } from "@/lib/auth";
import { isApprover, viewerOf } from "@/lib/purchasing";
import { listClosedDates, setClosedDates } from "@/lib/purchase-quota";
import { logPersonaAction } from "@/lib/db";

// Days the shop is closed in one month (owner 2026-12-05) — they are not selling days, so they drop out of the
// monthly sales forecast / purchase quota. Per active branch.
//   GET  ?month=YYYY-MM         → { dates }
//   POST { month, dates: [...] } → replace that month's closed dates

export const dynamic = "force-dynamic";

function ctx() {
  const user = requireUser();
  const allowed = canModule(user, "accounta.manage") || isApprover(viewerOf(user));
  return { user, allowed, branchId: user.activeBranchId ?? null };
}

const Month = z.string().regex(/^\d{4}-\d{2}$/);
const Body = z.object({ month: Month, dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(31) }).strict();

export function GET(req: Request) {
  const { allowed, branchId } = ctx();
  if (!allowed) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (branchId == null) return NextResponse.json({ error: "no_active_branch" }, { status: 400 });
  const m = Month.safeParse(new URL(req.url).searchParams.get("month"));
  if (!m.success) return NextResponse.json({ error: "invalid_month" }, { status: 400 });
  return NextResponse.json({ ok: true, dates: listClosedDates(branchId, m.data) });
}

export async function POST(req: Request) {
  const { user, allowed, branchId } = ctx();
  if (!allowed) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (branchId == null) return NextResponse.json({ error: "no_active_branch" }, { status: 400 });
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const dates = setClosedDates(branchId, parsed.data.month, parsed.data.dates, user.id);
  logPersonaAction(user.id, "purchase_quota.closed_dates", branchId);
  return NextResponse.json({ ok: true, dates });
}
