import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import AuthorityClient from "./AuthorityClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ACCOUNTA · อำนาจอนุมัติใบขอซื้อ" };

// อำนาจอนุมัติใบขอซื้อแบ่งตามบัญชีที่จ่ายและยอดเงิน (owner 2026-11-26) — เจ้าของระบบเท่านั้น.
export default function AuthorityPage() {
  const user = requireUser();
  if (user.role !== "super_admin") redirect("/staff/inventa");
  return (
    <div className="space-y-4">
      <div>
        <Link href="/staff/inventa/purchasing/requests" className="text-sm text-slate-500 hover:text-brand">← กลับ งบ / ใบขอซื้อ / ใบสั่งซื้อ</Link>
        <h1 className="text-2xl font-bold text-slate-800 mt-1">อำนาจอนุมัติใบขอซื้อ</h1>
        <p className="text-sm text-slate-500">กำหนดว่าใบขอซื้อยอดเท่าไรต้องมีผู้บริหารกี่คนอนุมัติ แยกตามบัญชีที่จ่าย — ใบที่ไม่ระบุบัญชีหรือบัญชีที่ไม่ได้ตั้งเอง ใช้ค่าเริ่มต้นทั้งบริษัท (ถ้าไม่ได้ตั้งเลย = ผู้บริหาร 2 คน หรือผู้บริหารสูงสุด 1 คน)</p>
      </div>
      <AuthorityClient />
    </div>
  );
}
