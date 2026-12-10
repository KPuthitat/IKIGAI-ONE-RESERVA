import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { estimateOt, otBudget } from "@/lib/ot-budget";
import { otDayQuota } from "@/lib/ot-quota";

// OT against the labour budget (owner 2026-12-09), for the admin's active branch.
//   GET ?date=YYYY-MM-DD[&user_id=&from=HH:MM&until=HH:MM]  → the month's budget picture, plus the estimate of one request when a person is given
export const dynamic = "force-dynamic";
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function GET(req: Request) {
  const u = getSessionUser();
  if (!u) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (u.role !== "admin" && u.role !== "super_admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const branchId = u.activeBranchId ?? null;
  if (branchId == null) return NextResponse.json({ error: "no_active_branch", message: "เลือกสาขาก่อน" }, { status: 400 });
  const q = new URL(req.url).searchParams;
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(q.get("date") ?? "") ? (q.get("date") as string) : today;
  const budget = otBudget(branchId, date.slice(0, 7), today);
  const uid = Number(q.get("user_id")), from = q.get("from") ?? "", until = q.get("until") ?? "";
  const estimate = uid && (HHMM.test(from) || HHMM.test(until)) ? estimateOt(uid, branchId, date, HHMM.test(from) ? from : null, HHMM.test(until) ? until : null) : null;
  const over = estimate != null && budget.headroom != null && estimate.cost > budget.headroom;
  let dayQuota = null;
  try { dayQuota = otDayQuota(branchId, date, today); } catch { /* no budget / forecast */ }
  return NextResponse.json({ ok: true, budget, estimate, over, dayQuota });
}
