import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { canModule, requireUser } from "@/lib/auth";
import { viewerOf } from "@/lib/purchasing";
import { refKpi } from "@/lib/bank-recon";
import ReconcileClient from "./ReconcileClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ACCOUNTA · กระทบยอดบัญชีธนาคาร" };

// กระทบยอดรายเดือน (owner 2026-11-26): นำเข้า statement จากธนาคาร → จับคู่กับรายจ่าย/รายรับ/การโอนระหว่างบัญชี → ปิดงวด.
export default function ReconcilePage() {
  const user = requireUser();
  if (user.role !== "super_admin" && !viewerOf(user).isCLevel && !canModule(user, "accounta.manage")) redirect("/admin");
  const bkk = new Date(Date.now() + 7 * 3600_000);
  const thisMonth = bkk.toISOString().slice(0, 7);
  const prev = new Date(Date.UTC(bkk.getUTCFullYear(), bkk.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  const kpis = [refKpi(thisMonth), refKpi(prev)].filter((k) => k.total > 0);
  return (
    <div className="space-y-4">
      <div>
        <Link href="/admin/accounta" className="text-sm text-slate-500 hover:text-brand">← กลับ ACCOUNTA</Link>
        <h1 className="text-2xl font-bold text-slate-800 mt-1">กระทบยอดบัญชีธนาคาร (รายเดือน)</h1>
        <p className="text-sm text-slate-500">นำเข้ารายการจากธนาคาร (ไฟล์ CSV / Excel) ระบบจับคู่กับรายจ่าย รายรับ และการโอนระหว่างบัญชีให้เมื่อมีตัวเลือกเดียวที่ชัดเจน ที่เหลือให้คนตัดสิน แล้วปิดงวดของเดือนนั้น</p>
      </div>
      {kpis.length > 0 && (
        <div className="card space-y-3">
          <div>
            <h2 className="font-bold text-slate-800 text-sm">ตัวชี้วัด: รายการโอนออกที่มีรหัสอ้างอิง</h2>
            <p className="text-xs text-slate-500">สัดส่วนรายการเงินออกทั้งหมดที่บันทึกการโอนมีรหัสอ้างอิงซึ่งมีอยู่ในระบบ เป้าหมายไม่น้อยกว่า {kpis[0].target}% ส่วนที่เหลือไม่เกิน {100 - kpis[0].target}% สำรองไว้สำหรับการจ่ายเงินสดและรายการที่หลุดจริง ค่าธรรมเนียมและดอกเบี้ยที่ธนาคารหักเองนับรวมด้วย</p>
          </div>
          {kpis.map((k) => (
            <div key={k.period} className="space-y-1">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-sm font-semibold text-slate-700">{k.period}</span>
                <span className={`text-lg font-bold ${k.meets ? "text-emerald-600" : "text-rose-600"}`}>{k.pct}% <span className="text-xs font-normal text-slate-500">({k.withCode} จาก {k.total} รายการ · {k.meets ? "ถึงเป้าหมาย" : `ยังต่ำกว่า ${k.target}%`})</span></span>
              </div>
              {k.rows.length > 1 && (
                <ul className="text-xs text-slate-600">
                  {k.rows.map((r) => <li key={r.accountId}>{r.accountName}: {r.pct ?? "-"}% ({r.withCode} จาก {r.total})</li>)}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
      <ReconcileClient />
    </div>
  );
}
