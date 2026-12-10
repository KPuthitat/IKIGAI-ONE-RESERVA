import { NextResponse } from "next/server";
import { listInFlight, stageSummary } from "@/lib/purchase-flow";
import { memoBranches, memoGate } from "@/lib/memos-api";

// Purchase tracker (owner 2026-11-26): every memo / PR still moving, with the flow chart's headline — who it is waiting on.
export const dynamic = "force-dynamic";

export async function GET() {
  const g = memoGate(); if ("error" in g) return g.error;
  const visible = memoBranches(g.viewer);
  // Only the branch that is open at the top (owner 2026-12-10: opening NAMA must not show AT HOME CLINIC's purchases); with none open, everything the person may see
  const active = visible.find((b) => b.id === (g.user.activeBranchId ?? null));
  const ids = active ? [active.id] : visible.map((b) => b.id);
  return NextResponse.json({ ok: true, me: g.user.id, branchName: active?.name ?? null, rows: listInFlight(g.viewer, ids), stages: stageSummary(g.viewer, ids) });
}
