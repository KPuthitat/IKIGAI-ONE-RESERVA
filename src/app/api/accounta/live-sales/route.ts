import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth";
import { canAccessBranch } from "@/lib/accounta-access";
import { clearLiveSales, liveSalesOf, saveLiveSales, DRAFT_CHANNEL } from "@/lib/live-sales";
import { logPersonaAction } from "@/lib/db";

// Live sales of the day while the shift is open (owner 2026-12-12). The POS report's bill nett by payment channel + the draft bills, keyed hourly (by hand or by
// Claude cowork in the logged-in browser); the staff's shift close replaces them with the final figures.
// GET  ?branch_id=&date=  → what is keyed for that day
// POST { branch_id, date, channels:[{channel, amount}], draft_nett?, draft_count?, bill_count?, void_count?, note? } → replaces the day's live rows
// DELETE ?branch_id=&date= → clears the day's live rows
export const dynamic = "force-dynamic";

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const Body = z.object({
  branch_id: z.number().int().positive(),
  date: z.string().regex(ISO),
  channels: z.array(z.object({ channel: z.string().trim().min(1).max(120), amount: z.number().min(0).max(100_000_000) })).max(30),
  draft_nett: z.number().min(0).max(100_000_000).optional(),
  draft_count: z.number().int().min(0).max(100_000).optional(),
  bill_count: z.number().int().min(0).max(100_000).optional(),
  void_count: z.number().int().min(0).max(100_000).optional(),
  note: z.string().max(300).optional()
});
const MSG: Record<string, string> = {
  bad_date: "วันที่ไม่ถูกต้อง", future: "ลงยอดล่วงหน้าไม่ได้", too_old: "ย้อนหลังได้ไม่เกิน 7 วัน (ใช้รายงานปิดกะแทน)",
  closed: "วันนี้ปิดกะแล้ว — ใช้ยอดปิดกะเป็นยอดสุดท้าย", clinic_day: "วันนี้ใช้ยอดจากไฟล์ HIS ของคลินิก",
  bad_channel: "ชื่อช่องทางไม่ถูกต้อง", bad_amount: "ยอดเงินไม่ถูกต้อง", nothing: "ยังไม่มียอดให้บันทึก"
};

export async function GET(req: Request) {
  const user = requirePermission("accounta.manage");
  const q = new URL(req.url).searchParams;
  const branchId = Number(q.get("branch_id")), date = q.get("date") ?? "";
  if (!Number.isInteger(branchId) || !ISO.test(date)) return NextResponse.json({ error: "invalid" }, { status: 400 });
  if (!canAccessBranch(user.id, user.role, branchId)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  return NextResponse.json({ ok: true, live: liveSalesOf(branchId, date), draftChannel: DRAFT_CHANNEL });
}

export async function POST(req: Request) {
  const user = requirePermission("accounta.manage");
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", detail: p.error.flatten() }, { status: 400 });
  const d = p.data;
  if (!canAccessBranch(user.id, user.role, d.branch_id)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const r = saveLiveSales(d.branch_id, user.id, { date: d.date, channels: d.channels, draftNett: d.draft_nett, draftCount: d.draft_count, billCount: d.bill_count, voidCount: d.void_count, note: d.note });
  if (!r.ok) return NextResponse.json({ error: r.error, message: MSG[r.error] ?? r.error }, { status: r.error === "closed" || r.error === "clinic_day" ? 409 : 400 });
  logPersonaAction(user.id, "accounta.live_sales", d.branch_id);
  return NextResponse.json({ ok: true, total: r.total, billNett: r.billNett, draftNett: r.draftNett, rows: r.rows, renamed: r.renamed });
}

export async function DELETE(req: Request) {
  const user = requirePermission("accounta.manage");
  const q = new URL(req.url).searchParams;
  const branchId = Number(q.get("branch_id")), date = q.get("date") ?? "";
  if (!Number.isInteger(branchId) || !ISO.test(date)) return NextResponse.json({ error: "invalid" }, { status: 400 });
  if (!canAccessBranch(user.id, user.role, branchId)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  clearLiveSales(branchId, date);
  return NextResponse.json({ ok: true });
}
