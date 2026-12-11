import Link from "next/link";
import type { Metadata } from "next";
import { requireAdmin } from "@/lib/auth";
import LearningAdminClient from "./LearningAdminClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "การเรียนรู้ · ASCENDA" };

export default function AscendaLearningAdminPage() {
  requireAdmin();
  return (
    <div className="space-y-4">
      <div>
        <Link href="/admin/ascenda" className="text-sm text-slate-500 hover:text-brand">← กลับ ASCENDA</Link>
        <h1 className="text-2xl font-bold text-slate-800 mt-2">การเรียนรู้ · เครดิตการฝึกอบรมภายใน</h1>
        <p className="text-sm text-slate-500">ส่งลิงก์บทความให้พนักงาน — อ่านจบ (เปิดลิงก์ · รอครบเวลา · ตอบคำถาม · ยืนยัน) จึงนับเป็นเครดิตการอบรมภายใน</p>
      </div>
      <LearningAdminClient />
    </div>
  );
}
