import type { Metadata } from "next";
import PurchaseFlowChart from "@/app/components/PurchaseFlowChart";
import { readTrackToken, trackView } from "@/lib/purchase-track-link";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ติดตามขั้นตอนการอนุมัติ · NOKHOOK OS", robots: { index: false, follow: false } };

const TH_MON = ["", "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const thDate = (ms: number) => { const d = new Date(ms + 7 * 3600_000); return `${d.getUTCDate()} ${TH_MON[d.getUTCMonth() + 1]} ${d.getUTCFullYear() + 543}`; };

// Public, read-only: the flow chart of one memo / PR for the people the requester sent the link to (owner 2026-12-08). No login, no amounts, no line items.
export default function TrackPage({ params }: { params: { token: string } }) {
  const t = readTrackToken(decodeURIComponent(params.token));
  const view = t ? trackView(t.kind, t.id) : null;
  return (
    <main className="mx-auto max-w-2xl px-4 py-6 space-y-4">
      <div className="text-xs font-semibold tracking-wide text-slate-400">NOKHOOK OS · Approval tracking ติดตามขั้นตอนการอนุมัติ</div>
      {!t || !view ? (
        <div className="card space-y-1">
          <div className="font-bold text-slate-800">ลิงก์นี้ใช้ไม่ได้</div>
          <p className="text-sm text-slate-500">ลิงก์หมดอายุ ถูกแก้ไข หรือรายการนี้ไม่เปิดให้ติดตาม — ขอลิงก์ใหม่จากผู้ขอ</p>
        </div>
      ) : (
        <>
          <div className="card space-y-1">
            <div className="text-xs text-slate-500">{view.number}{view.branchName ? ` · ${view.branchName}` : ""}</div>
            <h1 className="text-xl font-bold text-slate-900 break-words">{view.title}</h1>
          </div>
          <div className="card"><PurchaseFlowChart flow={view.flow} /></div>
          <p className="text-[11px] text-slate-400">ข้อมูล ณ ตอนที่เปิดหน้านี้ (รีเฟรชเพื่อดูสถานะล่าสุด) · ลิงก์ใช้ได้ถึง {thDate(t.expires)} · แสดงเฉพาะขั้นตอนและผู้เกี่ยวข้อง ไม่แสดงยอดเงินหรือรายการสินค้า</p>
        </>
      )}
    </main>
  );
}
