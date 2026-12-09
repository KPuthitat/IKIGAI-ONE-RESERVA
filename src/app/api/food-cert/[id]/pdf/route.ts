import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { canViewCert, getCert } from "@/lib/food-cert";
import { generateFoodCertPdf } from "@/lib/food-cert-pdf";

// The certificate as a PDF: its owner, the issuing doctors and the system owner only (health data).
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const u = getSessionUser();
  if (!u) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const c = getCert(Number(params.id));
  if (!c || !canViewCert({ id: u.id, role: u.role }, c)) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const pdf = await generateFoodCertPdf(c);
  return new NextResponse(new Uint8Array(pdf), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="food-handler-certificate-${c.id}.pdf"`, "Cache-Control": "private, no-store" } });
}
