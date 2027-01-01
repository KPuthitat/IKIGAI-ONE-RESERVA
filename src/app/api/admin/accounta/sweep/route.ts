import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, canModule } from "@/lib/auth";
import { SweepError, saveRule } from "@/lib/account-sweep";

// Daily sweep rules per bank account (owner 2027-01-02). POST {accountId, role, floor, tolerance, targetAccountId} or {accountId, clear:true}.
export const dynamic = "force-dynamic";
const Body = z.object({
  accountId: z.number().int().positive(),
  clear: z.boolean().optional(),
  role: z.enum(["collection", "main", "loan"]).default("collection"),
  floor: z.number().min(0).max(100_000_000).default(0),
  tolerance: z.number().min(0).max(10_000_000).default(500),
  targetAccountId: z.number().int().positive().nullable().default(null)
});
export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (!canModule(user, "accounta.manage")) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  try {
    saveRule({ accountId: p.data.accountId, role: p.data.role, floor: p.data.floor, tolerance: p.data.tolerance, targetAccountId: p.data.targetAccountId, clear: p.data.clear }, user.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof SweepError) return NextResponse.json({ error: e.code, message: e.message }, { status: 400 });
    throw e;
  }
}
