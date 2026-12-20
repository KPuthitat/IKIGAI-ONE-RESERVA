import { NextResponse } from "next/server";
import { z } from "zod";
import { setOrderAwaiting } from "@/lib/annual-checkup-db";
import { handleClinical } from "@/lib/annual-checkup-api";

// POST {orderId, awaiting} — mark one ordered test "รอผล" (done, result not back yet) or take the mark off (owner 2026-12-20).
// Only a test with no result; the rest of the person's results can then be sent to the doctor and released first. Clinic recorders only.
const Body = z.object({ orderId: z.number().int().positive(), awaiting: z.boolean() });

export async function POST(req: Request) {
  return handleClinical(async (user) => {
    const p = Body.safeParse(await req.json().catch(() => ({})));
    if (!p.success) return NextResponse.json({ ok: false, error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
    setOrderAwaiting(user, p.data.orderId, p.data.awaiting);
    return NextResponse.json({ ok: true });
  });
}
