import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, canModule } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { SweepError, issueSweepCode, voidSweepCode } from "@/lib/account-sweep";
import { RefError } from "@/lib/transfer-refs";

// Transfer code (SW-…) for a sweep between two company accounts — pasted into the bank app's memo so the statement lines can be matched (owner 2027-01-02).
export const dynamic = "force-dynamic";
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("issue"), accountId: z.number().int().positive(), direction: z.enum(["sweep", "refill"]), amount: z.number().positive().max(1_000_000_000) }),
  z.object({ action: z.literal("void"), id: z.number().int().positive() })
]);
export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (!canModule(user, "accounta.manage")) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  try {
    if (p.data.action === "void") { voidSweepCode(p.data.id, user.id); return NextResponse.json({ ok: true }); }
    const branchId = user.activeBranchId ?? (getDb().prepare("SELECT id FROM branches ORDER BY id LIMIT 1").get() as { id: number }).id;
    const code = issueSweepCode(p.data.accountId, p.data.direction, p.data.amount, branchId, user.id);
    return NextResponse.json({ ok: true, code });
  } catch (e) {
    if (e instanceof SweepError || e instanceof RefError) return NextResponse.json({ error: e.code, message: e.message }, { status: 400 });
    throw e;
  }
}
