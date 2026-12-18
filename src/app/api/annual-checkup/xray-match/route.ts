import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { handleClinical } from "@/lib/annual-checkup-api";
import { isRecorderEligible } from "@/lib/annual-checkup-db";
import { matchXrayFiles } from "@/lib/health-report/xray-match";

// POST {roundId, names[]} — which person each chest X-ray file name belongs to. Writes nothing; the files go up one by one through file/upload.
const Body = z.object({ roundId: z.number().int().positive(), names: z.array(z.string().max(300)).min(1).max(500) });

export async function POST(req: Request) {
  return handleClinical(async (user) => {
    if (!isRecorderEligible(user.id)) return NextResponse.json({ ok: false, error: "not_recorder", message: "ท่านไม่มีสิทธิ์ลงผลตรวจสุขภาพ" }, { status: 403 });
    const p = Body.safeParse(await req.json().catch(() => ({})));
    if (!p.success) return NextResponse.json({ ok: false, error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
    return NextResponse.json({ ok: true, matches: matchXrayFiles(getDb(), p.data.roundId, p.data.names) });
  });
}
