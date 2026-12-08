import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth";
import { setPaymentMap } from "@/lib/sales-reconcile";

// POST { posName, channel } — pair a POS payment name with an ACCOUNTA income channel for the ACTIVE branch (owner 2026-12-08).
// channel "" = do not compare this payment · null = forget the pairing (back to the automatic guess).
const Body = z.object({ posName: z.string().trim().min(1).max(120), channel: z.string().trim().max(120).nullable() });
export async function POST(req: Request) {
  const user = requirePermission("reporta.manage");
  const branchId = user.activeBranchId ?? null;
  if (branchId == null) return NextResponse.json({ ok: false, error: "no_branch" }, { status: 400 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ ok: false, error: "bad_request" }, { status: 400 });
  setPaymentMap(branchId, parsed.data.posName, parsed.data.channel, user.id);
  return NextResponse.json({ ok: true });
}
