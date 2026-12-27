import Link from "next/link";
import type { Metadata } from "next";
import { requireSuperAdmin } from "@/lib/auth";
import PermissionsClient from "./PermissionsClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "สิทธิ์ตามตำแหน่ง · NOKHOOK OS" };

// /admin/permissions — permissions by position (owner 2026-12-27, super_admin only): one table, action × position, with limits, scope, individual
// exceptions and two reports. Round 1 = the foundation; each permission is switched on in its feature in a later release (the page says which are in force).
export default function PermissionsPage() {
  requireSuperAdmin();
  return (
    <div className="space-y-4">
      <div><Link href="/admin" className="text-sm text-slate-500 hover:text-brand">← กลับ</Link></div>
      <div>
        <h1 className="text-2xl font-bold text-slate-800">สิทธิ์ตามตำแหน่ง</h1>
        <p className="mt-1 text-sm text-slate-500">กำหนดว่าตำแหน่งไหนทำอะไรได้ วงเงินเท่าไร และครอบคลุมสาขาใด ใช้ตำแหน่งชุดเดียวกับอำนาจอนุมัติใบขอซื้อ (Supervisor ถึง Chief Executive Officer (CEO)) ผู้ถือตำแหน่งตั้งที่หน้าอำนาจอนุมัติใบขอซื้อ</p>
      </div>
      <PermissionsClient />
    </div>
  );
}
