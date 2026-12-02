// /staff/persona/wht-cert — พนักงานดาวน์โหลดหนังสือรับรองการหักภาษี ณ ที่จ่าย (50 ทวิ) ของตัวเอง (owner 2026-12-01).
// ออกให้เฉพาะเดือนที่มีการหักภาษี และเฉพาะเดือนที่บริษัทตรวจตัวเลขและ "เปิดให้ดาวน์โหลด" แล้ว.
import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { releasedCertsForUser, thaiShortDate } from "@/lib/wht-cert-data";
import { apiUrl } from "@/lib/url";
import EmptyState from "@/app/components/EmptyState";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "หนังสือรับรองภาษี 50 ทวิ · PERSONA" };

const TH = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const monthLabel = (ym: string) => { const [y, m] = ym.split("-").map(Number); return `${TH[m - 1]} ${y + 543}`; };
const baht = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function StaffWhtCertPage() {
  const user = requireUser();
  const groups = releasedCertsForUser(user.id);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-slate-800">หนังสือรับรองการหักภาษี ณ ที่จ่าย (50 ทวิ)</h1>
        <Link href="/staff/persona/payslip" className="text-xs text-slate-500 underline">สลิปเงินเดือน</Link>
      </div>
      <p className="text-sm text-slate-600">ออกให้เฉพาะรายการที่มีการหักภาษี ณ ที่จ่าย ใช้แนบการยื่นภาษีเงินได้บุคคลธรรมดาประจำปี ระบบจะแสดงเมื่อบริษัทตรวจสอบและเปิดให้ดาวน์โหลดของเดือนนั้นแล้ว</p>
      {groups.length === 0 ? (
        <EmptyState>ยังไม่มีเอกสารที่เปิดให้ดาวน์โหลด — เมื่อบริษัทตรวจสอบข้อมูลภาษีของเดือนที่ผ่านมาเสร็จ เอกสารจะปรากฏที่นี่</EmptyState>
      ) : groups.map((g) => (
        <section key={`${g.companyId}-${g.yearMonth}`} className="card">
          <h2 className="font-bold text-sm mb-1">{monthLabel(g.yearMonth)} · {g.companyName}</h2>
          <ul className="divide-y">
            {g.certs.map((c) => (
              <li key={c.key} className="py-2 flex items-center justify-between gap-3 text-sm">
                <span>{c.label} · วันที่ {thaiShortDate(c.certDate)} · ภาษีที่หัก {baht(c.tax)} บาท</span>
                <a className="btn-primary !py-1.5" href={apiUrl(`/api/persona/wht-cert/pdf?company=${g.companyId}&ym=${g.yearMonth}&key=${encodeURIComponent(c.key)}`)}>ดาวน์โหลด PDF</a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
