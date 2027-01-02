// The purchase order as a DOCUMENT (owner 2026-12-11: "เมื่ออนุมัติ PR แล้วก็จะออก PO … ลิงค์ส่งให้ผู้ขาย หรือลิงค์สร้าง PDF ควรจะอยู่ในหน้านี้เลย — ระบบเก่าทิ้งทั้งหมด").
// Everything the old INVENTA order page offered for sending a PO to a vendor now hangs off the new purchase_orders row: a PDF (internal copy with prices,
// vendor copy without), a public share link (random token, no login) and a LINE card to the vendor's LINE group. Pure server helpers.
import { isPayTerms, poPayLine, poPayLineEn } from "@/lib/pay-terms";
import { randomBytes } from "node:crypto";
import { getDb } from "./db";
import { sendLinePush } from "./line";
import { getPlatformChannel } from "./messaging-channels";
import { noticeFlex } from "./special-duty-notify";
import { publicBase } from "./purchase-track-link";
import type { PoPdfData } from "./inventa-po-pdf";

const PR_STATUS_TH: Record<string, string> = { draft: "ฉบับร่าง", submitted: "รออนุมัติ", approved: "อนุมัติแล้ว", rejected: "ไม่อนุมัติ", ordered: "สั่งซื้อแล้ว", received: "รับสินค้าแล้ว", closed: "ปิดแล้ว", cancelled: "ยกเลิก" };

/** The PO's share token, created on first use. Null when the PR has no PO. */
export function ensurePoToken(prId: number): string | null {
  const db = getDb();
  const row = db.prepare("SELECT id, public_token FROM purchase_orders WHERE pr_id = ?").get(prId) as { id: number; public_token: string | null } | undefined;
  if (!row) return null;
  if (row.public_token) return row.public_token;
  const token = randomBytes(16).toString("hex");
  db.prepare("UPDATE purchase_orders SET public_token = ? WHERE id = ?").run(token, row.id);
  return token;
}
export function poTokenValid(prId: number, token: string | null | undefined): boolean {
  if (!token || !/^[0-9a-f]{32}$/.test(token)) return false;
  const row = getDb().prepare("SELECT public_token FROM purchase_orders WHERE pr_id = ?").get(prId) as { public_token: string | null } | undefined;
  return !!row?.public_token && row.public_token === token;
}
/** The link the vendor opens (the PDF without prices, no login). */
export function supplierPoUrl(prId: number): string | null {
  const t = ensurePoToken(prId);
  return t ? `${publicBase()}/api/purchasing/po/${prId}/pdf?token=${t}` : null;
}

/** Data for the PDF generator, or null when there is no PO. */
export function poPdfData(prId: number, hideCost: boolean): PoPdfData | null {
  const db = getDb();
  const pr = db.prepare(`SELECT p.*, b.name AS branch_name, b.reg_address, b.tax_branch_code, b.company_id, b.contact_phone, ru.display_name AS requester, ru.title_prefix AS requester_prefix, du.display_name AS decider, du.title_prefix AS decider_prefix
      FROM purchase_requests p JOIN branches b ON b.id = p.branch_id JOIN users ru ON ru.id = p.requested_by LEFT JOIN users du ON du.id = p.decided_by WHERE p.id = ?`).get(prId) as Record<string, unknown> | undefined;
  const po = db.prepare("SELECT po_no, vendor_name, issued_at, expected_date, note, pay_status, paid_date, pay_note FROM purchase_orders WHERE pr_id = ?").get(prId) as { po_no: string; vendor_name: string; issued_at: string; expected_date: string | null; note: string; pay_status: string | null; paid_date: string | null; pay_note: string | null } | undefined;
  if (!pr || !po) return null;
  const company = pr.company_id ? db.prepare("SELECT name_th, tax_id, address, phone FROM companies WHERE id = ?").get(pr.company_id as number) as { name_th: string; tax_id: string | null; address: string | null; phone: string | null } | undefined : undefined;
  const lines = db.prepare(`SELECT l.description, l.qty, l.unit, l.unit_price, i.item_code FROM purchase_request_items l LEFT JOIN inventa_items i ON i.id = l.inventa_item_id WHERE l.pr_id = ? ORDER BY l.line_no`).all(prId) as Array<{ description: string; qty: number; unit: string; unit_price: number; item_code: string | null }>;
  const pre = (p: unknown, n: unknown) => `${(p as string | null) ?? ""}${(n as string | null) ?? ""}`.trim() || null;
  const terms = poPayLine({ terms: isPayTerms(pr.pay_terms) ? pr.pay_terms : null, days: pr.credit_days as number | null, status: po.pay_status, paidDate: po.paid_date, payNote: po.pay_note });
  const notes = [terms, po.expected_date ? `กำหนดส่ง ${po.expected_date}` : "", po.note].filter((x) => x && String(x).trim()).join(" · ");
  return {
    orderId: 0, poNo: po.po_no, status: PR_STATUS_TH[pr.status as string] ?? String(pr.status), createdAtIso: po.issued_at.replace(" ", "T") + "Z", note: notes || null, detail: pr.lump_sum === 1 ? ((pr.lump_note as string) || null) : null,
    requesterName: pre(pr.requester_prefix, pr.requester), approverName: pr.decided_by ? pre(pr.decider_prefix, pr.decider) : null, approvedAtIso: pr.decided_by && pr.decided_at ? String(pr.decided_at).replace(" ", "T") + "Z" : null,
    supplierName: po.vendor_name || (pr.vendor_name as string) || "(ไม่ระบุผู้จำหน่าย)",
    buyerName: company?.name_th ?? (pr.branch_name as string), buyerAddress: (pr.reg_address as string | null) || company?.address || "", buyerTaxId: company?.tax_id ?? null,
    buyerBranchCode: (pr.tax_branch_code as string | null) ?? null, buyerPhone: (pr.contact_phone as string | null) || company?.phone || null, hideCost,
    lines: lines.map((l) => ({ item_name: l.description, item_code: l.item_code, unit: l.unit || null, qty_on_hand: null, order_qty: l.qty, unit_cost_at_order: l.unit_price }))
  };
}

/** The vendor's LINE group (inventa_suppliers.line_group_id) when the PR's vendor has one. */
export function supplierGroupOf(prId: number): { groupId: string; name: string } | null {
  const r = getDb().prepare(`SELECT TRIM(s.line_group_id) AS g, s.name FROM purchase_requests p JOIN inventa_suppliers s ON s.id = p.vendor_id WHERE p.id = ?`).get(prId) as { g: string | null; name: string } | undefined;
  return r?.g ? { groupId: r.g, name: r.name } : null;
}

/** Send the PO to the vendor's LINE group (items + quantities + the PDF link, no prices). Returns false when the vendor has no group / no OA / the push fails. */
export async function sendPoToSupplier(prId: number): Promise<boolean> {
  const token = getPlatformChannel()?.channel_token?.trim();
  const g = supplierGroupOf(prId);
  const url = supplierPoUrl(prId);
  const d = poPdfData(prId, true);
  if (!token || !g || !url || !d) return false;
  try {
    const db = getDb();
    const po = db.prepare("SELECT supplier_sent_at AS sent, expected_date, note, pay_status, paid_date, pay_note FROM purchase_orders WHERE pr_id = ?").get(prId) as { sent: string | null; expected_date: string | null; note: string; pay_status: string | null; paid_date: string | null; pay_note: string | null } | undefined;
    const pr = db.prepare("SELECT pay_terms, credit_days, lump_sum, lump_note FROM purchase_requests WHERE id = ?").get(prId) as { pay_terms: string | null; credit_days: number | null; lump_sum: number | null; lump_note: string | null } | undefined;
    const payLine = poPayLineEn({ terms: isPayTerms(pr?.pay_terms) ? pr!.pay_terms as never : null, days: pr?.credit_days, status: po?.pay_status, paidDate: po?.paid_date, payNote: po?.pay_note });
    const lines = [`${d.buyerName} · ${d.poNo ?? ""}`.trim(), ...d.lines.map((x) => `• ${x.item_name} × ${x.order_qty}${x.unit ? ` ${x.unit}` : ""}`),
      ...(pr?.lump_sum === 1 && pr.lump_note ? [pr.lump_note] : []), ...(po?.expected_date ? [`Delivery date: ${po.expected_date}`] : []), payLine, ...(po?.note ? [`Note: ${po.note}`] : [])];
    const res = await sendLinePush(token, { to: g.groupId, messages: [noticeFlex({ title: `${po?.sent ? "Purchase order updated" : "New purchase order"} · ${g.name}`, lines, url, button: "OPEN PURCHASE ORDER (PDF)" })] });
    if (!res.ok) return false;
    getDb().prepare("UPDATE purchase_orders SET supplier_sent_at = datetime('now') WHERE pr_id = ?").run(prId);
    return true;
  } catch (e) { console.warn("[po-doc] LINE push failed:", e); return false; }
}

/** Record that the PO is paid (when, how) or back to "รอชำระ". The vendor card is sent again by the usual button. */
export function setPoPayment(prId: number, a: { paid: boolean; paidDate?: string | null; payNote?: string | null; accountId?: number | null }): boolean {
  const r = getDb().prepare("UPDATE purchase_orders SET pay_status = ?, paid_date = ?, pay_note = ?, pay_account_id = ? WHERE pr_id = ?")
    .run(a.paid ? "paid" : "pending", a.paid ? (a.paidDate ?? null) : null, a.paid ? ((a.payNote ?? "").trim().slice(0, 200) || null) : null, a.paid ? (a.accountId ?? null) : null, prId);
  return r.changes > 0;
}
