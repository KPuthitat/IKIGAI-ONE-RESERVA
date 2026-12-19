import type { Metadata } from "next";
import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { listBranches } from "@/lib/accounta-db";
import CategoriesClient from "./CategoriesClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ACCOUNTA · หมวดหมู่ค่าใช้จ่ายรายสาขา" };

export default function CategoriesPage() {
  requirePermission("accounta.manage");
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <Link href="/admin/accounta" className="btn-sm is-ghost">← กลับ ACCOUNTA</Link>
        <h1 className="text-2xl font-bold text-slate-800">หมวดหมู่ค่าใช้จ่ายรายสาขา</h1>
        <p className="max-w-3xl text-sm text-slate-500">แต่ละสาขาตั้งชื่อเรียกหมวดของตัวเองได้ ซ่อนหมวดที่ไม่ใช้ออกจากรายการเลือก และเพิ่มหมวดที่ใช้เฉพาะสาขานั้นได้ ข้อมูลเดิมไม่เปลี่ยน บัญชีรวมและรายงานของบริษัทยังนับเป็นหมวดเดียวกัน</p>
      </div>
      <CategoriesClient branches={listBranches().map((b) => ({ id: b.id, name: b.name }))} />
    </div>
  );
}
