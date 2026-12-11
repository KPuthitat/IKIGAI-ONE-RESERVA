import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { canModule, requireUser } from "@/lib/auth";
import { isApprover, viewerOf } from "@/lib/purchasing";
import PurchasingClient from "../requests/PurchasingClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ใบสั่งซื้อ (PO) · จัดซื้อ" };

// Step 2 of the purchase flow (owner 2026-12-11): the purchase order — issued when a PR is approved (automatically for material PRs), then sent to the vendor
// as a PDF or a link, or into the vendor's LINE group. Replaces the old INVENTA order pages.
export default function PurchaseOrdersPage({ searchParams }: { searchParams: { pr?: string } }) {
  const user = requireUser();
  if (!canModule(user, "accounta.manage") && !isApprover(viewerOf(user))) redirect("/staff/inventa/purchasing/requests");
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <Link href="/staff/inventa/purchasing/requests" className="text-sm text-slate-500 hover:text-brand">← ใบขอซื้อ (PR)</Link>
        <h1 className="text-2xl font-bold text-slate-800">ใบสั่งซื้อ (PO)</h1>
        <p className="max-w-3xl text-sm text-slate-500">ใบขอซื้อที่อนุมัติแล้วจะออกเป็นใบสั่งซื้อ (วัตถุดิบออกให้อัตโนมัติ) เปิดสร้าง PDF คัดลอกลิงก์ส่งให้ผู้ขาย หรือส่งเข้ากลุ่ม LINE ของผู้ขายได้จากใบสั่งซื้อแต่ละใบ เมื่อของมาถึงไปที่ “บันทึกรับสินค้า”</p>
      </div>
      <PurchasingClient view="po" openPrId={searchParams.pr ? Number(searchParams.pr) || null : null} />
    </div>
  );
}
