import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, canModule } from "@/lib/auth";
import { DepositError, cancelDeposit, confirmDeposit, declareDeposit, rejectDeposit, saveSettings } from "@/lib/cash-deposits";

// นำฝากเงินสดจากลิ้นชัก (owner 2027-01-01). POST {action: declare | confirm | reject | cancel | save_settings} for the ACTIVE branch.
export const dynamic = "force-dynamic";
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("declare"), coversThrough: date, amount: z.number().positive().max(100_000_000), slipRef: z.string().trim().max(60), note: z.string().trim().max(300).optional(), diffReason: z.string().trim().max(300).optional(), bankAccountId: z.number().int().positive().nullable().optional() }),
  z.object({ action: z.literal("confirm"), id: z.number().int().positive(), depositDate: date, amount: z.number().positive().max(100_000_000).optional(), note: z.string().trim().max(300).optional(), bankAccountId: z.number().int().positive().nullable().optional() }),
  z.object({ action: z.literal("reject"), id: z.number().int().positive(), reason: z.string().trim().max(300) }),
  z.object({ action: z.literal("cancel"), id: z.number().int().positive() }),
  z.object({ action: z.literal("save_settings"), enabled: z.boolean(), maxAmount: z.number().min(0).max(100_000_000), maxDays: z.number().int().min(0).max(365), bankAccountId: z.number().int().positive().nullable() })
]);

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (!canModule(user, "accounta.manage")) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (!user.activeBranchId) return NextResponse.json({ error: "no_active_branch", message: "กรุณาเลือกสาขาก่อน" }, { status: 400 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  const b = user.activeBranchId, d = p.data, owner = user.role === "super_admin";
  try {
    if (d.action === "save_settings") {
      if (!owner) return NextResponse.json({ error: "forbidden", message: "เฉพาะเจ้าของระบบตั้งค่าได้" }, { status: 403 });
      saveSettings(b, { enabled: d.enabled, maxAmount: d.maxAmount, maxDays: d.maxDays, bankAccountId: d.bankAccountId }, user.id);
    } else if (d.action === "declare") declareDeposit(b, { coversThrough: d.coversThrough, amount: d.amount, slipRef: d.slipRef, note: d.note, diffReason: d.diffReason, bankAccountId: d.bankAccountId }, user.id);
    else if (d.action === "confirm") confirmDeposit(d.id, { depositDate: d.depositDate, amount: d.amount, note: d.note, bankAccountId: d.bankAccountId }, user.id, owner);
    else if (d.action === "reject") rejectDeposit(d.id, d.reason, user.id);
    else cancelDeposit(d.id, user.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof DepositError) return NextResponse.json({ error: e.code, message: e.message }, { status: 400 });
    throw e;
  }
}
