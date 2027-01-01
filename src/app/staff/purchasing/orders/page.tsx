// /staff/purchasing/orders — ใบสั่งซื้อ (PO) ของใบขอซื้อที่ฉันขอไว้ (owner 2027-01-02): every employee can follow the purchase orders of
// their OWN purchase requests (read only). Issuing, paying, receiving with a bill and cancelling stay with the admins.
import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getPo, getPr } from "@/lib/purchasing";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ใบสั่งซื้อ (PO) ของฉัน" };

const STATUS_TH: Record<string, string> = { ordered: "สั่งซื้อแล้ว รอรับสินค้า", received: "รับสินค้าแล้ว", closed: "ปิดรายการ", cancelled: "ยกเลิก" };
const fmt = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function MyPurchaseOrdersPage() {
  const user = requireUser();
  const ids = (getDb().prepare("SELECT p.id FROM purchase_requests p JOIN purchase_orders o ON o.pr_id = p.id WHERE p.requested_by = ? ORDER BY o.issued_at DESC LIMIT 60").all(user.id) as Array<{ id: number }>).map((r) => r.id);
  const rows = ids.map((id) => ({ pr: getPr(id), po: getPo(id) })).filter((r): r is { pr: NonNullable<ReturnType<typeof getPr>>; po: NonNullable<ReturnType<typeof getPo>> } => !!r.pr && !!r.po);
  return (
    <div className="space-y-4">
      <div>
        <Link href="/staff/purchasing" className="text-sm text-slate-500 hover:text-brand">← สั่งซื้อวัตถุดิบ (ใบขอซื้อ)</Link>
        <h1 className="mt-1 text-2xl font-bold text-slate-800">ใบสั่งซื้อ (PO) ของฉัน</h1>
        <p className="text-sm text-slate-500">แสดงใบสั่งซื้อของใบขอซื้อที่ท่านเป็นผู้ขอเท่านั้น ดูได้อย่างเดียว การออกใบสั่งซื้อ การชำระเงิน และการยกเลิกทำโดยผู้ดูแลระบบ</p>
      </div>
      {rows.length === 0 ? (
        <div className="card text-sm text-slate-500">ยังไม่มีใบสั่งซื้อจากใบขอซื้อของท่าน ใบขอซื้อที่อนุมัติแล้วจะออกเป็นใบสั่งซื้อและมาแสดงที่นี่</div>
      ) : (
        <ul className="space-y-3">
          {rows.map(({ pr, po }) => (
            <li key={pr.id} className="card space-y-1 !rounded-2xl">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="text-base font-bold text-slate-800">{po.poNo} <span className="text-sm font-normal text-slate-500">· จากใบขอซื้อ {pr.prNo}</span></div>
                  <div className="text-sm text-slate-700">{pr.title}</div>
                </div>
                <span className="tag tag-mute">{STATUS_TH[pr.status] ?? pr.status}</span>
              </div>
              <div className="grid gap-x-6 gap-y-1 text-sm text-slate-600 sm:grid-cols-2">
                <div>สาขา: <b className="text-slate-800">{pr.branchName}</b></div>
                <div>ผู้ขาย: <b className="text-slate-800">{po.vendorName || "-"}</b></div>
                <div>ยอดรวม: <b className="text-slate-800">฿{fmt(po.total)}</b></div>
                <div>กำหนดส่งของ: <b className="text-slate-800">{po.expectedDate ?? "-"}</b></div>
                <div>ออกใบสั่งซื้อเมื่อ: {po.issuedAt.slice(0, 10)}</div>
                {po.receivedAt && <div>รับสินค้าเมื่อ: {po.receivedAt.slice(0, 10)}</div>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
