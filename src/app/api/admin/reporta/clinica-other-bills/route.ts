import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { clinicaCashChannels } from "@/lib/clinica-db";
import { addOtherBill, deleteOtherBill, listOtherBills, payOtherBill, updateOtherBill, type OtherInput } from "@/lib/clinica-other";
import { getDb } from "@/lib/db";

// CLINICA "ยอดวางบิลอื่นๆ" — billed amounts that are not in the HIS files, keyed by hand (owner 2026-12-12).
export const dynamic = "force-dynamic";

function branchOf(user: { activeBranchId?: number | null }) { return user.activeBranchId ?? null; }
const ERR: Record<string, string> = {
  bad_date: "วันที่ไม่ถูกต้อง", bad_customer: "ใส่ชื่อบริษัท/หน่วยงานที่วางบิล", bad_amount: "ยอดเงินต้องมากกว่า 0",
  not_found: "ไม่พบรายการนี้", bad_paid: "วันที่รับชำระไม่ถูกต้อง (ต้องไม่ก่อนวันวางบิล)", possible_duplicate: "อาจซ้ำกับบิลใน HIS"
};

export async function GET(req: Request) {
  const user = requirePermission("reporta.manage");
  const branchId = branchOf(user);
  if (branchId == null) return NextResponse.json({ error: "no_branch" }, { status: 403 });
  const ym = new URL(req.url).searchParams.get("ym") ?? "";
  if (!/^\d{4}-\d{2}$/.test(ym)) return NextResponse.json({ error: "bad_ym" }, { status: 400 });
  const customers = (getDb().prepare(
    `SELECT customer c FROM clinica_other_bills WHERE branch_id = ? UNION
     SELECT payer_group FROM clinica_bills WHERE branch_id = ? AND COALESCE(payer_group,'') <> '' AND due > 0.005 ORDER BY 1 LIMIT 100`
  ).all(branchId, branchId) as Array<{ c: string }>).map((r) => r.c);
  return NextResponse.json({ ok: true, ...listOtherBills(branchId, ym), customers, channels: clinicaCashChannels(branchId) });
}

export async function POST(req: Request) {
  const user = requirePermission("reporta.manage");
  const branchId = branchOf(user);
  if (branchId == null) return NextResponse.json({ error: "no_branch" }, { status: 403 });
  const b = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!b) return NextResponse.json({ error: "bad_body" }, { status: 400 });
  const input: OtherInput = { billDate: String(b.billDate ?? ""), customer: String(b.customer ?? ""), docNo: String(b.docNo ?? ""), description: String(b.description ?? ""), amount: Number(b.amount) };
  const id = Number(b.id);
  const fail = (error: string, extra: object = {}) => NextResponse.json({ error, message: ERR[error] ?? error, ...extra }, { status: error === "not_found" ? 404 : error === "possible_duplicate" ? 409 : 400 });
  switch (b.action) {
    case "add": { const r = addOtherBill(branchId, user.id, input, b.force === true); return r.ok ? NextResponse.json({ ok: true, id: r.id }) : fail(r.error, { duplicate: r.duplicate }); }
    case "update": { const r = updateOtherBill(branchId, user.id, id, input); return r.ok ? NextResponse.json({ ok: true }) : fail(r.error); }
    case "delete": { const r = deleteOtherBill(branchId, user.id, id); return r.ok ? NextResponse.json({ ok: true }) : fail(r.error); }
    case "pay": { const r = payOtherBill(branchId, user.id, id, String(b.paidDate ?? ""), b.channel == null ? null : String(b.channel)); return r.ok ? NextResponse.json({ ok: true }) : fail(r.error); }
    case "unpay": { const r = payOtherBill(branchId, user.id, id, null, null); return r.ok ? NextResponse.json({ ok: true }) : fail(r.error); }
    default: return NextResponse.json({ error: "bad_action" }, { status: 400 });
  }
}
