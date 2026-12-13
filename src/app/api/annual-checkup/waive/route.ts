import { NextResponse } from "next/server";
import { z } from "zod";
import { setOrderWaived } from "@/lib/annual-checkup-db";
import { handleClinical } from "@/lib/annual-checkup-api";

// POST {orderId, waived, reason?} — cancel one ordered test that has no result yet (reason required), or put it back.
// Clinic recorders only; the reason stays in the clinical-only table.
const Body = z.object({ orderId: z.number().int().positive(), waived: z.boolean(), reason: z.string().max(2000).nullable().optional() });

export async function POST(req: Request) {
  return handleClinical(async (user) => {
    const p = Body.safeParse(await req.json().catch(() => ({})));
    if (!p.success) return NextResponse.json({ ok: false, error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
    setOrderWaived(user, p.data.orderId, p.data.waived, p.data.reason ?? null);
    return NextResponse.json({ ok: true });
  });
}
