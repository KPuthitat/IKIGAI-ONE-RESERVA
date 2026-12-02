// /staff/persona/wht-cert — พนักงานดาวน์โหลดหนังสือรับรองการหักภาษี ณ ที่จ่าย (50 ทวิ) ของตัวเอง (owner 2026-12-01).
// แสดงเฉพาะปีที่แอดมิน/บัญชีตรวจตัวเลขและ "เปิดให้ดาวน์โหลด" แล้ว.
import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { releasedCertsForUser } from "@/lib/wht-cert-data";
import { apiUrl } from "@/lib/url";
import EmptyState from "@/app/components/EmptyState";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "หนังสือรับรองภาษี 50 ทวิ · PERSONA" };

export default function StaffWhtCertPage() {
  const user = requireUser();
  const certs = releasedCertsForUser(user.id);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-slate-800">หนังสือรับรองการหักภาษี ณ ที่จ่าย (50 ทวิ)</h1>
        <Link href="/staff/persona/payslip" className="text-xs text-slate-500 underline">สลิปเงินเดือน</Link>
      </div>
      <p className="text-sm text-slate-600">ใช้แนบการยื่นภาษีเงินได้บุคคลธรรมดาประจำปี ระบบจะแสดงเมื่อบริษัทตรวจสอบและเปิดให้ดาวน์โหลดของปีนั้นแล้ว</p>
      {certs.length === 0 ? (
        <EmptyState>ยังไม่มีเอกสารที่เปิดให้ดาวน์โหลด — เมื่อบริษัทตรวจสอบข้อมูลภาษีของปีที่ผ่านมาเสร็จ เอกสารจะปรากฏที่นี่</EmptyState>
      ) : (
        <ul className="card divide-y">
          {certs.map((c) => (
            <li key={`${c.companyId}-${c.taxYear}`} className="py-2.5 flex items-center justify-between gap-3 text-sm">
              <span><b>ปีภาษี {c.taxYear + 543}</b> · {c.companyName}</span>
              <a className="btn-primary !py-1.5" href={apiUrl(`/api/persona/wht-cert/pdf?company=${c.companyId}&year=${c.taxYear}`)}>ดาวน์โหลด PDF</a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
