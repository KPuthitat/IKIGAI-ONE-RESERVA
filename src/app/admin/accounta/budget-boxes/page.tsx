import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { canModule, requireUser } from "@/lib/auth";
import { isApprover, viewerOf } from "@/lib/purchasing";
import BudgetBoxesClient from "./BudgetBoxesClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ACCOUNTA · กล่องงบประมาณ" };

// Budget boxes (owner 2026-12-10): one box per cost line of the month with what is left, and a profit box that gathers what was saved / overspent.
export default function BudgetBoxesPage() {
  const user = requireUser();
  if (!canModule(user, "accounta.manage") && !isApprover(viewerOf(user))) redirect("/admin");
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <Link href="/admin/accounta" className="text-sm text-slate-500 hover:text-brand">← กลับ ACCOUNTA</Link>
        <h1 className="text-2xl font-bold text-slate-800">Budget boxes</h1>
        <div className="text-base font-semibold text-slate-600">กล่องงบประมาณรายเดือน</div>
        <p className="max-w-3xl text-sm text-slate-500">แต่ละหมวดมีกล่องของตัวเอง บอกงบเดือนนี้ ใช้ไปแล้ว ผูกพันกับใบขอซื้อ และคงเหลือ งบที่ประหยัดได้สิ้นเดือนรวมเข้า <b>กล่องกำไร</b> ส่วนที่ใช้เกินหักออก ตัวเลขตั้งที่หน้า <Link href="/admin/accounta/budget-plan" className="text-brand underline">แผนงบประมาณตามกฎ 100%</Link></p>
      </div>
      <BudgetBoxesClient />
    </div>
  );
}
