import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { viewerOf } from "@/lib/purchasing";
import FlowTrackerClient from "./FlowTrackerClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ติดตามการจัดซื้อ" };

// Where is every purchase right now, and who is it waiting for (owner 2026-11-26).
export default function PurchaseFlowPage() {
  const user = requireUser();
  const v = viewerOf(user);
  if (user.role === "staff" && !v.isCLevel) redirect("/staff/inventa");
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-slate-800">ติดตามการจัดซื้อ</h1>
        <p className="text-sm text-slate-500">ทุกรายการที่ยังไม่เสร็จ — อยู่ขั้นไหน ใครลงนาม/อนุมัติแล้ว และกำลังรอใครอยู่ · ซื้อของเล็กน้อยไม่ต้องทำบันทึกข้อความได้ โดย <Link className="text-brand underline" href="/staff/inventa/purchasing/requests">เปิดใบขอซื้อตรง</Link> ขั้นบันทึกข้อความจะแสดงว่า “ข้าม”</p>
      </div>
      <FlowTrackerClient />
    </div>
  );
}
