import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { canModule, requireUser } from "@/lib/auth";
import { isApprover, viewerOf } from "@/lib/purchasing";
import PurchasingClient from "../requests/PurchasingClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "บันทึกรับสินค้า · จัดซื้อ" };

// Step 3 of the purchase flow (owner 2026-12-11): goods receipt — count what arrived, correct the unit price when it differs from the PR (up or down), and the
// current cost and the average cost of stock items are brought up to date; the expense goes into ACCOUNTA (with or without the bill yet).
export default function GoodsReceiptsPage({ searchParams }: { searchParams: { pr?: string } }) {
  const user = requireUser();
  if (!canModule(user, "accounta.manage") && !isApprover(viewerOf(user))) redirect("/staff/inventa/purchasing/requests");
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <Link href="/staff/inventa/purchasing/orders" className="text-sm text-slate-500 hover:text-brand">← ใบสั่งซื้อ (PO)</Link>
        <h1 className="text-2xl font-bold text-slate-800">บันทึกรับสินค้า</h1>
        <p className="max-w-3xl text-sm text-slate-500">เมื่อของมาถึง นับจำนวนที่ได้รับจริงและแก้ราคาต่อหน่วยให้ตรงกับใบกำกับ (ขึ้นหรือลงจากใบขอซื้อก็ได้) ระบบอัปเดตทุนปัจจุบันและทุนเฉลี่ยของสินค้าในคลัง เพิ่มสต็อก และลงรายจ่ายใน ACCOUNTA แม้ยังไม่ได้บิลก็ลงไปก่อนได้ (ป้าย “รอเอกสาร”)</p>
      </div>
      <PurchasingClient view="gr" openPrId={searchParams.pr ? Number(searchParams.pr) || null : null} />
    </div>
  );
}
