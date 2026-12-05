// /staff/purchasing — สั่งซื้อวัตถุดิบ (PR) for every employee (owner 2026-12-05). Anyone may open it; keying a PR needs a supervisor's
// acknowledgement for today (PIN), or being a branch admin. Shows the month's remaining quota and today's suggested amount.
import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import StaffPurchasingClient from "./StaffPurchasingClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "สั่งซื้อวัตถุดิบ (PR)" };

export default function StaffPurchasingPage() {
  const user = requireUser();
  if (user.activeBranchId == null) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-bold text-slate-800">สั่งซื้อวัตถุดิบ (PR)</h1>
        <div className="card text-sm text-slate-500">
          กรุณาเลือกสาขาก่อน แล้วเปิดหน้านี้อีกครั้ง —{" "}
          <Link href="/staff/branch-picker?next=%2Fstaff%2Fpurchasing" className="text-brand hover:underline">เลือกสาขา</Link>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <div>
        <Link href="/staff" className="text-sm text-slate-500 hover:text-brand">← หน้าแรก</Link>
        <h1 className="text-2xl font-bold text-slate-800 mt-1">สั่งซื้อวัตถุดิบ (PR)</h1>
        <p className="text-sm text-slate-500">คีย์ใบขอซื้อวัตถุดิบ ยอดที่คีย์จะหักจากโควตาประจำเดือนทันที · ถ้าไม่ใช่แอดมินของสาขา ต้องให้หัวหน้างานกดรับทราบก่อน</p>
      </div>
      <StaffPurchasingClient />
    </div>
  );
}
