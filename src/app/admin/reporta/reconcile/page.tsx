import type { Metadata } from "next";
import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { isDfBranch } from "@/lib/df-db";
import { monthBounds } from "@/lib/accounta-db";
import { salesReconcile, summarizeRecon, type ReconStatus } from "@/lib/sales-reconcile";
import { fmtMoney } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ANALYTICA · ตรวจยอด ANALYTICA × ACCOUNTA" };

const TH_MON_FULL = ["", "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const todayBkk = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const shift = (month: string, d: number) => { const [y, m] = month.split("-").map(Number); const t = new Date(Date.UTC(y, m - 1 + d, 1)); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}`; };
const STATUS: Record<ReconStatus, { t: string; c: string }> = {
  match: { t: "ตรงกัน", c: "bg-emerald-100 text-emerald-700" },
  pos_missing: { t: "ยังไม่นำเข้าไฟล์ POS", c: "bg-amber-100 text-amber-700" },
  close_missing: { t: "ยังไม่ปิดกะ / ไม่เข้า ACCOUNTA", c: "bg-sky-100 text-sky-700" },
  differ: { t: "ยอดต่างกัน", c: "bg-rose-100 text-rose-700" }
};

// ตรวจยอด ANALYTICA × ACCOUNTA (owner 2026-12-08): the sales imported from the POS file in ANALYTICA against the sales that reached ACCOUNTA from the shift close.
export default function ReconcilePage({ searchParams }: { searchParams: { month?: string } }) {
  const user = requirePermission("reporta.manage");
  const branchId = user.activeBranchId ?? null;
  if (branchId == null) {
    return (<div className="space-y-4"><h1 className="text-2xl font-bold text-slate-800">ตรวจยอด ANALYTICA × ACCOUNTA</h1><div className="card text-sm text-slate-500">กรุณาเลือกสาขาที่มุมบนซ้ายก่อน แล้วเปิดหน้านี้อีกครั้ง</div></div>);
  }
  const branch = getDb().prepare("SELECT name FROM branches WHERE id = ?").get(branchId) as { name: string } | undefined;
  const nowMonth = todayBkk().slice(0, 7);
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(searchParams.month ?? "") ? searchParams.month! : nowMonth;
  const [y, m] = month.split("-").map(Number);
  const isClinic = isDfBranch(branchId);
  const rows = isClinic ? [] : salesReconcile(branchId, ...(Object.values(monthBounds(month)) as [string, string]));
  const s = summarizeRecon(rows);
  const bad = s.posMissing + s.closeMissing + s.differ;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-slate-800">ตรวจยอด ANALYTICA × ACCOUNTA</h1>
          <p className="text-sm text-slate-500 mt-1">สาขา {branch?.name} · ยอดขายจากไฟล์ POS ที่นำเข้าใน ANALYTICA เทียบกับยอดขายที่เข้า ACCOUNTA จากรายงานปิดกะ ของแต่ละวัน</p>
        </div>
        <div className="flex items-center gap-2">
          <Link href={`/admin/reporta/reconcile?month=${shift(month, -1)}`} className="px-3 py-1 rounded-full text-sm text-slate-500 hover:bg-slate-100">← เดือนก่อน</Link>
          <span className="font-bold text-slate-800">{TH_MON_FULL[m]} {y + 543}</span>
          {month < nowMonth && <Link href={`/admin/reporta/reconcile?month=${shift(month, 1)}`} className="px-3 py-1 rounded-full text-sm text-slate-500 hover:bg-slate-100">เดือนถัดไป →</Link>}
        </div>
      </div>

      {isClinic ? (
        <div className="card text-sm text-slate-500">สาขาคลินิกนำเข้าจากระบบ APSX (HIS) ไม่ใช่ไฟล์ POS จึงไม่มีการเทียบในหน้านี้</div>
      ) : rows.length === 0 ? (
        <div className="card text-sm text-slate-500">ยังไม่มียอดขายทั้งจาก POS และจากปิดกะในเดือนนี้</div>
      ) : (
        <>
          <div className={`card ${bad === 0 ? "!border-emerald-300" : "!border-amber-300"}`}>
            <div className={`text-sm font-bold ${bad === 0 ? "text-emerald-700" : "text-amber-700"}`}>
              {bad === 0 ? "✓ ยอด POS กับปิดกะตรงกันทุกวันในเดือนนี้" : `พบ ${bad} วันที่ต้องตรวจ จาก ${s.days} วัน`}
            </div>
            <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-xs">
              <div className="rounded-lg bg-emerald-50 py-2"><div className="text-lg font-bold text-emerald-700">{s.match}</div>ตรงกัน</div>
              <div className="rounded-lg bg-amber-50 py-2"><div className="text-lg font-bold text-amber-700">{s.posMissing}</div>ยังไม่นำเข้าไฟล์ POS</div>
              <div className="rounded-lg bg-sky-50 py-2"><div className="text-lg font-bold text-sky-700">{s.closeMissing}</div>ยังไม่ปิดกะ/ไม่เข้า ACCOUNTA</div>
              <div className="rounded-lg bg-rose-50 py-2"><div className="text-lg font-bold text-rose-700">{s.differ}</div>ยอดต่างกัน {s.differ > 0 && <span className="block text-[10px] font-normal">รวมต่าง ฿{fmtMoney(Math.abs(s.diffTotal))}</span>}</div>
            </div>
            <p className="mt-2 text-[11px] text-slate-500">รวมทั้งเดือน — POS ฿{fmtMoney(s.posTotal)} · ปิดกะ (ACCOUNTA) ฿{fmtMoney(s.closeTotal)} · ผลต่างนับตั้งแต่ค่าเกิน ฿1 ขึ้นไป</p>
          </div>

          <div className="card overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead><tr className="text-[11px] text-slate-400 border-b border-slate-200">
                <th className="text-left py-1.5 pr-2">วันที่</th>
                <th className="text-right py-1.5 px-2">POS (ANALYTICA)</th>
                <th className="text-right py-1.5 px-2">ปิดกะ (ACCOUNTA)</th>
                <th className="text-right py-1.5 px-2">ต่าง (ACCOUNTA − POS)</th>
                <th className="text-left py-1.5 px-2">สถานะ</th>
                <th className="text-left py-1.5 pl-2">หมายเหตุ</th>
              </tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.date} className={`border-b border-slate-50 ${r.status === "match" ? "text-slate-600" : "text-slate-800"}`}>
                    <td className="text-left py-1.5 pr-2 whitespace-nowrap">{Number(r.date.slice(8, 10))} {TH_MON_FULL[m].slice(0, 3)}.</td>
                    <td className="text-right py-1.5 px-2">{r.pos != null ? <>฿{fmtMoney(r.pos)}{r.posBills != null && <span className="block text-[10px] text-slate-400">{r.posBills} บิล</span>}</> : <span className="text-slate-300">—</span>}</td>
                    <td className="text-right py-1.5 px-2">{r.close > 0 ? <>฿{fmtMoney(r.close)}{r.other > 0 && <span className="block text-[10px] text-slate-400">+ รายรับอื่น ฿{fmtMoney(r.other)}</span>}</> : <span className="text-slate-300">—</span>}</td>
                    <td className={`text-right py-1.5 px-2 font-semibold ${r.diff == null || r.status === "match" ? "text-slate-300" : r.diff > 0 ? "text-rose-600" : "text-sky-700"}`}>{r.diff == null || r.status === "close_missing" ? "—" : r.status === "match" ? "0" : `${r.diff > 0 ? "+" : "−"}${fmtMoney(Math.abs(r.diff))}`}</td>
                    <td className="text-left py-1.5 px-2"><span className={`text-[10px] font-bold px-1.5 py-0.5 rounded whitespace-nowrap ${STATUS[r.status].c}`}>{STATUS[r.status].t}</span></td>
                    <td className="text-left py-1.5 pl-2 text-[11px] text-slate-500">{r.hint}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-slate-400">POS = ยอดขายรวม (Total Sales) จากไฟล์ Close up · ปิดกะ = รายรับที่ระบบดึงจากรายงานปิดกะเข้า ACCOUNTA (ไม่นับรายรับอื่นที่ลงมือหรือส่วนแบ่งพาร์ทเนอร์ ซึ่งแสดงแยกไว้ใต้ยอด) · วันที่ไม่มีทั้งสองฝั่งไม่แสดง</p>
        </>
      )}
    </div>
  );
}
