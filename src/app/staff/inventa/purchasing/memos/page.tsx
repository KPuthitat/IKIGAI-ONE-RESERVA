import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { viewerOf } from "@/lib/purchasing";
import MemosClient from "./MemosClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "บันทึกข้อความขอซื้อ · ลงนาม" };

// Memo → ลงลายมือชื่อ → เปิด PR (owner 2026-11-26). Admins and executives only.
export default function MemosPage({ searchParams }: { searchParams: { id?: string } }) {
  const user = requireUser();
  const v = viewerOf(user);
  if (user.role === "staff" && !v.isCLevel) redirect("/staff/inventa");
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-slate-800">บันทึกข้อความขอซื้อ · ลงลายมือชื่อ</h1>
        <p className="text-sm text-slate-500">ซื้อของใหญ่หรือใช้เงินมากเริ่มจากบันทึกข้อความ: เลือกผู้ที่เกี่ยวข้อง ทุกคนลงลายมือชื่อครบ จึงเปิดใบขอซื้อได้ แล้วผู้บริหารอนุมัติใบขอซื้อ → เปิดใบสั่งซื้อ → ซื้อได้ (ซื้อของเล็กน้อยเปิดใบขอซื้อตรงได้เลย) · ดูว่าแต่ละรายการอยู่ขั้นไหนที่หน้า “ติดตามการจัดซื้อ”</p>
      </div>
      <MemosClient openId={searchParams.id ? Number(searchParams.id) || null : null} />
    </div>
  );
}
