import type { Metadata } from "next";
import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { listRegistrations } from "@/lib/vendor-checklist";
import RegisterClient from "./RegisterClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ACCOUNTA · ลงทะเบียน vendor" };

// ทะเบียน vendor + Check list ก่อนทำงานด้วยกัน (owner 2026-12-03) — บนรายชื่อ vendor เดียวกับ INVENTA / ACCOUNTA / Memo / PR / PO.
export default function VendorRegisterPage() {
  const user = requirePermission("accounta.manage");
  const branchId = user.activeBranchId ?? null;
  if (branchId == null) {
    return <div className="space-y-4"><Link href="/admin/accounta" className="text-sm text-slate-500 hover:text-brand">← กลับ ACCOUNTA</Link><div className="card text-sm text-slate-500">กรุณาเลือกสาขาที่มุมบนซ้ายก่อน แล้วเปิดหน้านี้อีกครั้ง</div></div>;
  }
  const branch = getDb().prepare("SELECT name FROM branches WHERE id = ?").get(branchId) as { name: string } | undefined;
  const canApprove = user.role === "super_admin" || (user.role === "admin" && user.adminBranchIds.includes(branchId));
  return (
    <div className="space-y-4">
      <Link href="/admin/accounta/vendors" className="text-sm text-slate-500 hover:text-brand">← ผู้จำหน่าย / คู่ค้า</Link>
      <div>
        <h1 className="text-2xl font-bold text-slate-800">ลงทะเบียน vendor</h1>
        <p className="text-sm text-slate-500 mt-1">
          สาขา <b>{branch?.name ?? `#${branchId}`}</b> · ตอบ Check list 8 ข้อก่อนทำงานกับ vendor ฝ่ายจัดซื้อกรอก ผู้ดูแลระบบกดอนุมัติ ระหว่างรออนุมัติยังใช้ vendor ในใบขอซื้อได้ตามปกติ
        </p>
      </div>
      <RegisterClient initial={listRegistrations(branchId)} canApprove={canApprove} />
    </div>
  );
}
