import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { getPr, isApprover, viewerOf } from "@/lib/purchasing";
import { holdsApprovingPosition } from "@/lib/pr-authority";
import { generatePoPdf } from "@/lib/inventa-po-pdf";
import { poPdfData, poTokenValid } from "@/lib/purchase-po-doc";

// GET /api/purchasing/po/[prId]/pdf — the purchase order as an A4 PDF (replaces the old INVENTA order PDF; owner 2026-12-11).
// Staff copy (with prices) needs a session that may see the PR; ?token=<share token> opens the VENDOR copy (no prices) with no login.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: { prId: string } }) {
  const prId = Number(params.prId);
  if (!Number.isInteger(prId) || prId <= 0) return NextResponse.json({ error: "invalid_id" }, { status: 400 });
  const isPublic = poTokenValid(prId, new URL(req.url).searchParams.get("token"));
  if (!isPublic) {
    const user = getSessionUser();
    if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
    const pr = getPr(prId);
    if (!pr) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const v = viewerOf(user);
    const mine = pr.requestedBy === user.id;
    if (!isApprover(v) && !v.adminBranchIds.includes(pr.branchId) && !mine && !holdsApprovingPosition(user.id)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const data = poPdfData(prId, isPublic);
  if (!data) return NextResponse.json({ error: "not_found" }, { status: 404 });
  try {
    const pdf = await generatePoPdf(data);
    return new Response(new Uint8Array(pdf), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${data.poNo ?? "PO"}.pdf"`, "Cache-Control": "private, no-store" } });
  } catch (e) {
    console.error("[purchasing] PO PDF generation failed", e);
    return NextResponse.json({ error: "pdf_failed" }, { status: 500 });
  }
}
