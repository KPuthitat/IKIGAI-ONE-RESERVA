import type { Metadata } from "next";
import { requireStaffOrAdmin } from "@/lib/auth";
import { certStatus, listCertsOf, longThaiDate, validUntil } from "@/lib/food-cert";
import { apiUrl } from "@/lib/url";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ใบรับรองแพทย์ผู้สัมผัสอาหาร (สณ.๑๑)" };

const TONE = { valid: "bg-emerald-50 text-emerald-800 border-emerald-200", expired: "bg-amber-50 text-amber-800 border-amber-200", voided: "bg-rose-50 text-rose-800 border-rose-200" } as const;
const LABEL = { valid: "ใช้ได้อยู่", expired: "หมดอายุแล้ว", voided: "ยกเลิกแล้ว" } as const;

// My medical certificate for food handlers (form สณ.๑๑), issued by the clinic doctor — open or print it for the inspector (owner 2026-12-09).
export default function FoodCertPage() {
  const user = requireStaffOrAdmin();
  const certs = listCertsOf(user.id);
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div>
        <h1 className="text-xl font-bold text-slate-800">ใบรับรองแพทย์ผู้สัมผัสอาหาร (สณ.๑๑)</h1>
        <p className="text-sm text-slate-500">ออกโดยแพทย์ของแอทโฮมคลินิก ประทับตราสถานพยาบาลและลงลายมือชื่อแพทย์ ใช้ได้ ๑ เดือนนับจากวันที่ตรวจร่างกาย พิมพ์หรือเปิดให้เจ้าหน้าที่ตรวจดูได้จากที่นี่</p>
      </div>
      {certs.length === 0 ? (
        <div className="card py-8 text-center text-sm text-slate-500">ยังไม่มีใบรับรอง — เมื่อแพทย์ตรวจและออกใบรับรองให้แล้ว จะแสดงที่นี่</div>
      ) : (
        <ul className="space-y-3">
          {certs.map((c) => {
            const st = certStatus(c);
            return (
              <li key={c.id} className="card flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="font-semibold text-slate-800">ตรวจเมื่อ {longThaiDate(c.exam_date)}</div>
                  <div className="text-sm text-slate-600">ใช้ได้ถึง {longThaiDate(validUntil(c.exam_date))} · แพทย์ผู้ตรวจ {c.doctor_name}</div>
                  {st === "voided" && c.void_reason && <div className="text-xs text-rose-700">เหตุผลที่ยกเลิก: {c.void_reason}</div>}
                </div>
                <div className="flex items-center gap-2">
                  <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${TONE[st]}`}>{LABEL[st]}</span>
                  <a className="btn-primary min-h-[44px] inline-flex items-center px-4 text-sm" href={apiUrl(`/api/food-cert/${c.id}/pdf`)} target="_blank" rel="noreferrer">เปิดใบรับรอง (PDF)</a>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
