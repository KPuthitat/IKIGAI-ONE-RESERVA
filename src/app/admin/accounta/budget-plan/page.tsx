import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { canModule, requireUser } from "@/lib/auth";
import { isApprover, viewerOf } from "@/lib/purchasing";
import BudgetPlanClient from "./BudgetPlanClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ACCOUNTA · แผนงบประมาณตามกฎ 100%" };

// Budget by the 100% rule (owner 2026-12-09): sales target → profit target → the rest shared out as % of sales, default for the year, adjustable per month.
export default function BudgetPlanPage() {
  const user = requireUser();
  if (!canModule(user, "accounta.manage") && !isApprover(viewerOf(user))) redirect("/admin");
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <Link href="/admin/accounta" className="text-sm text-slate-500 hover:text-brand">← กลับ ACCOUNTA</Link>
        <h1 className="text-2xl font-bold text-slate-800">Budget plan by the 100% rule</h1>
        <div className="text-base font-semibold text-slate-600">แผนงบประมาณตามกฎ 100%</div>
        <p className="max-w-3xl text-sm text-slate-500">ยอดขายของเดือนคือ 100% = เป้ากำไร + ต้นทุนสินค้า (COG) + ค่าแรง (COL) + ค่าใช้จ่ายอื่น ตั้งเป็น % ครั้งเดียวเป็นค่าตั้งต้นทั้งปี แล้วปรับรายเดือนได้ ส่วนงบเป็นบาทระบบคำนวณเองจาก % × ยอดขายของเดือนนั้น (เดือนที่ผ่านแล้วตามยอดจริง เดือนนี้ตามยอดสะสมที่พยากรณ์ เดือนข้างหน้าตามเป้ายอดขาย)</p>
      </div>
      <BudgetPlanClient />
    </div>
  );
}
