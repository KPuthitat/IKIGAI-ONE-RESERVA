import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, canModule } from "@/lib/auth";
import { PettyError, saveFund, spend, topUp, voidEntry } from "@/lib/petty-cash";
import { approveTopup, bookTopup, cancelTopup, rejectTopup, requestTopup, withdrawApproval } from "@/lib/petty-topup";
import { RefError } from "@/lib/transfer-refs";
import { payViaKbiz, voidKbizPayment } from "@/lib/petty-bank";

// เงินสดย่อย (owner 2026-12-24). POST {action: save_fund | spend | topup | void} for the admin's ACTIVE branch.
export const dynamic = "force-dynamic";
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save_fund"), holderUserId: z.number().int().positive().nullable(), limitAmount: z.number().min(0).max(10_000_000), itemCap: z.number().min(0).max(10_000_000), active: z.boolean() }),
  z.object({ action: z.literal("spend"), amount: z.number().positive().max(10_000_000), date, description: z.string().trim().min(1).max(300), vendorName: z.string().trim().max(200).nullable().optional(), category: z.string().trim().max(100).nullable().optional() }),
  z.object({ action: z.literal("topup"), amount: z.number().positive().max(10_000_000), date, note: z.string().trim().max(300).nullable().optional() }),
  z.object({ action: z.literal("request_topup"), amount: z.number().positive().max(10_000_000), note: z.string().trim().max(300).optional() }),
  z.object({ action: z.literal("approve_topup"), id: z.number().int().positive() }),
  z.object({ action: z.literal("reject_topup"), id: z.number().int().positive(), reason: z.string().trim().max(300) }),
  z.object({ action: z.literal("cancel_topup"), id: z.number().int().positive() }),
  z.object({ action: z.literal("withdraw_topup"), id: z.number().int().positive(), reason: z.string().trim().max(300) }),
  z.object({ action: z.literal("book_topup"), id: z.number().int().positive(), transferDate: date, bankAccountId: z.number().int().positive() }),
  z.object({ action: z.literal("kbiz_pay"), amount: z.number().positive().max(10_000_000), date, description: z.string().trim().min(1).max(300), vendorName: z.string().trim().max(200).nullable().optional(), category: z.string().trim().max(100).nullable().optional() }),
  z.object({ action: z.literal("kbiz_void"), id: z.number().int().positive(), reason: z.string().trim().min(5).max(300) }),
  z.object({ action: z.literal("void"), entryId: z.number().int().positive(), reason: z.string().trim().min(3).max(300) })
]);

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (!canModule(user, "accounta.manage")) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (!user.activeBranchId) return NextResponse.json({ error: "no_active_branch", message: "กรุณาเลือกสาขาก่อน" }, { status: 400 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  const b = user.activeBranchId, d = p.data;
  try {
    if (d.action === "save_fund") saveFund(b, { holderUserId: d.holderUserId, limitAmount: d.limitAmount, itemCap: d.itemCap, active: d.active }, user.id);
    else if (d.action === "spend") spend(b, { amount: d.amount, date: d.date, description: d.description, vendorName: d.vendorName ?? null, category: d.category ?? null }, user.id);
    else if (d.action === "topup") topUp(b, { amount: d.amount, date: d.date, note: d.note ?? null }, user.id);
    else if (d.action === "request_topup") requestTopup(b, d.amount, d.note ?? "", user.id);
    else if (d.action === "approve_topup") approveTopup(b, d.id, user.id, user.role === "super_admin");
    else if (d.action === "reject_topup") rejectTopup(b, d.id, d.reason, user.id);
    else if (d.action === "cancel_topup") cancelTopup(b, d.id, user.id);
    else if (d.action === "withdraw_topup") withdrawApproval(b, d.id, d.reason, user.id);
    else if (d.action === "book_topup") bookTopup(b, d.id, { transferDate: d.transferDate, bankAccountId: d.bankAccountId }, user.id);
    else if (d.action === "kbiz_pay") return NextResponse.json({ ok: true, code: payViaKbiz(b, { amount: d.amount, date: d.date, description: d.description, vendorName: d.vendorName ?? null, category: d.category ?? null }, user.id) });
    else if (d.action === "kbiz_void") voidKbizPayment(b, d.id, d.reason, user.id);
    else voidEntry(b, d.entryId, d.reason, user.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof RefError) return NextResponse.json({ error: e.code, message: e.message }, { status: 400 });
    if (e instanceof PettyError) return NextResponse.json({ error: e.code, message: e.message }, { status: 400 });
    throw e;
  }
}
