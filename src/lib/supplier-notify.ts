// Supplier LINE groups (owner 2026-12-07): each supplier row may carry its own
// LINE group id (inventa_suppliers.line_group_id). When a PO is approved or an
// approved PO is cancelled, every supplier on the order gets ONE card in its own
// group listing only ITS lines — no prices. Quiet skip when unset / no OA.
import { getDb } from "@/lib/db";
import { sendLinePush } from "@/lib/line";
import { getPlatformChannel } from "@/lib/messaging-channels";
import { ensureOrderToken } from "@/lib/inventa-po-token";
import { noticeFlex } from "@/lib/special-duty-notify";

/** LINE group ids are "C" + 32 hex chars. Returns the trimmed id, null for blank, or undefined when malformed. */
export function normalizeGroupId(v: string | null | undefined): string | null | undefined {
  const t = (v ?? "").trim();
  if (!t) return null;
  return /^C[0-9a-f]{32}$/i.test(t) ? t : undefined;
}

export type SupplierEvent = "approved" | "cancelled";

type Row = { supplier_id: number; supplier_name: string; group_id: string; item_name: string; qty: number };

/** Per-supplier lines of an order, for suppliers that have a LINE group set. */
export function supplierGroupLines(orderId: number): Map<string, { supplierName: string; items: Array<{ name: string; qty: number }> }> {
  const rows = getDb().prepare(`
    SELECT s.id AS supplier_id, s.name AS supplier_name, TRIM(s.line_group_id) AS group_id,
           i.name AS item_name, l.order_qty AS qty
    FROM inventa_order_lines l
    JOIN inventa_suppliers s ON s.id = l.supplier_id
    JOIN inventa_items i ON i.id = l.item_id
    WHERE l.order_id = ? AND l.order_qty > 0 AND s.line_group_id IS NOT NULL AND TRIM(s.line_group_id) <> ''
    ORDER BY s.id, i.name
  `).all(orderId) as Row[];
  const out = new Map<string, { supplierName: string; items: Array<{ name: string; qty: number }> }>();
  for (const r of rows) {
    const e = out.get(r.group_id) ?? { supplierName: r.supplier_name, items: [] };
    e.items.push({ name: r.item_name, qty: r.qty });
    out.set(r.group_id, e); // two suppliers sharing one group id merge into one card
  }
  return out;
}

export async function notifySuppliersOfOrder(orderId: number, event: SupplierEvent): Promise<number> {
  const token = getPlatformChannel()?.channel_token?.trim();
  if (!token) return 0;
  const groups = supplierGroupLines(orderId);
  if (groups.size === 0) return 0;
  const ord = getDb().prepare("SELECT b.name AS branch FROM inventa_orders o LEFT JOIN branches b ON b.id = o.branch_id WHERE o.id = ?")
    .get(orderId) as { branch: string | null } | undefined;
  const base = (process.env.PUBLIC_BASE_URL ?? "https://ikigaimedihealth.com").replace(/\/$/, "");
  const pdfToken = event === "approved" ? ensureOrderToken(orderId) : null;
  let sent = 0;
  for (const [groupId, g] of Array.from(groups.entries())) {
    const lines = [
      `${ord?.branch ?? ""} · PO-${orderId}`.trim(),
      ...g.items.map((x) => `• ${x.name} × ${x.qty}`)
    ];
    const title = event === "approved" ? `ใบสั่งซื้อใหม่ · ${g.supplierName}` : `ยกเลิกใบสั่งซื้อ · ${g.supplierName}`;
    if (event === "cancelled") lines.push("ใบสั่งซื้อนี้ถูกยกเลิก กรุณาอย่าจัดส่ง");
    const url = pdfToken ? `${base}/api/inventa/orders/${orderId}/pdf?token=${pdfToken}` : base;
    try {
      const res = await sendLinePush(token, { to: groupId, messages: [noticeFlex({ title, lines, url, button: event === "approved" ? "เปิดใบสั่งซื้อ (PDF)" : "NOKHOOK OS" })] });
      if (res.ok) sent++; else console.warn(`[supplier-notify] push rejected ${res.status} ${res.error ?? ""}`);
    } catch (e) { console.warn("[supplier-notify] push threw:", e); }
  }
  return sent;
}
