import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { isDoctorIssuer } from "@/lib/food-cert";
import FoodCertsClient from "./FoodCertsClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ใบรับรองแพทย์ผู้สัมผัสอาหาร (สณ.11)" };

// The clinic doctor issues the สณ.11 certificate to restaurant staff after the examination (owner 2026-12-09).
export default function FoodCertsPage() {
  const user = requireUser();
  if (!isDoctorIssuer(user.id) && user.role !== "super_admin") redirect("/admin");
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <Link href="/admin/persona/health" className="text-sm text-slate-500 hover:text-brand">← สุขภาพพนักงาน</Link>
        <h1 className="text-2xl font-bold text-slate-800">ใบรับรองแพทย์ผู้สัมผัสอาหาร (สณ.11)</h1>
        <p className="max-w-3xl text-sm text-slate-500">แพทย์เลือกพนักงานที่ตรวจร่างกายแล้ว ระบุวันที่ตรวจ แล้วออกใบรับรองได้ทีละหลายคน ระบบกรอกชื่อ อายุ และข้อมูลแพทย์ให้ ประทับตราแอทโฮมคลินิกและใส่ลายเซ็นแพทย์ของท่าน (ต้องตั้งลายเซ็นไว้แล้ว และยืนยันด้วย PIN) พนักงานเปิดดูและพิมพ์เองได้ที่เมนู PERSONA ใบรับรองใช้ได้ 1 เดือนนับจากวันที่ตรวจ และต้องแนบผลตรวจทางห้องปฏิบัติการ</p>
      </div>
      <FoodCertsClient />
    </div>
  );
}
