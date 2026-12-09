import type { Metadata } from "next";
import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { isDfBranch } from "@/lib/df-db";
import { salesCostMonth, TH_WEEKDAY } from "@/lib/sales-cost-analysis";
import { fmtMoney } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ANALYTICA × ACCOUNTA · ยอดขายเทียบต้นทุน" };

const TH_MON_FULL = ["", "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const todayBkk = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const shift = (month: string, d: number) => { const [y, m] = month.split("-").map(Number); const t = new Date(Date.UTC(y, m - 1 + d, 1)); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}`; };
const p1 = (n: number | null) => (n == null ? "—" : `${n.toLocaleString("th-TH", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`);

// ยอดขาย (POS / ปิดกะ) เทียบต้นทุนรายวัน (owner 2026-12-08): ANALYTICA and ACCOUNTA read together — which weekdays earn and which only cost, break-even per day.
export default function JointPage({ searchParams }: { searchParams: { month?: string } }) {
  const user = requirePermission("reporta.manage");
  const branchId = user.activeBranchId ?? null;
  if (branchId == null) {
    return (<div className="space-y-4"><h1 className="text-2xl font-bold text-slate-800">ยอดขายเทียบต้นทุน</h1><div className="card text-sm text-slate-500">กรุณาเลือกสาขาที่มุมบนซ้ายก่อน แล้วเปิดหน้านี้อีกครั้ง</div></div>);
  }
  const branch = getDb().prepare("SELECT name FROM branches WHERE id = ?").get(branchId) as { name: string } | undefined;
  const today = todayBkk(), nowMonth = today.slice(0, 7);
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(searchParams.month ?? "") ? searchParams.month! : nowMonth;
  const [y, m] = month.split("-").map(Number);
  const a = salesCostMonth(branchId, month, today);
  const maxSales = Math.max(1, ...a.weekdays.map((w) => w.avgSales));
  const maxDay = Math.max(1, ...a.days.map((d) => d.sales));
  const isClinic = isDfBranch(branchId);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-slate-800">Sales vs cost analysis · ยอดขายเทียบต้นทุน (ANALYTICA × ACCOUNTA)</h1>
          <p className="text-sm text-slate-500 mt-1">สาขา {branch?.name} · ยอดขายของแต่ละวันเทียบกับวัตถุดิบ (ต้นทุนสินค้า) และค่าแรง (COL) ของวันนั้น ดูว่าวันไหนได้กำไร วันไหนแบกต้นทุน และต้องขายวันละเท่าไรถึงคุ้มทุน</p>
        </div>
        <div className="flex items-center gap-2">
          <Link href={`/admin/reporta/joint?month=${shift(month, -1)}`} className="px-3 py-1 rounded-full text-sm text-slate-500 hover:bg-slate-100">← เดือนก่อน</Link>
          <span className="font-bold text-slate-800">{TH_MON_FULL[m]} {y + 543}</span>
          {month < nowMonth && <Link href={`/admin/reporta/joint?month=${shift(month, 1)}`} className="px-3 py-1 rounded-full text-sm text-slate-500 hover:bg-slate-100">เดือนถัดไป →</Link>}
        </div>
      </div>

      {isClinic ? (
        <div className="card text-sm text-slate-500">สาขาคลินิกใช้ข้อมูลจาก APSX ซึ่งหน้านี้ยังไม่รองรับ</div>
      ) : a.days.length === 0 || a.totals.sales <= 0 ? (
        <div className="card text-sm text-slate-500">ยังไม่มียอดขายในเดือนนี้</div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="card py-3"><div className="text-[11px] text-slate-400">ยอดขายรวม</div><div className="text-lg font-bold text-slate-800">฿{fmtMoney(a.totals.sales)}</div><div className="text-[10px] text-slate-400">เฉลี่ย ฿{fmtMoney(a.totals.avgDaily)}/วัน</div></div>
            <div className="card py-3"><div className="text-[11px] text-slate-400">ยอดต่อบิล</div><div className="text-lg font-bold text-slate-800">{a.totals.avgTicket != null ? `฿${fmtMoney(a.totals.avgTicket)}` : "—"}</div><div className="text-[10px] text-slate-400">{a.totals.bills != null ? `${a.totals.bills.toLocaleString("en-US")} บิล` : "ยังไม่มีจำนวนบิล"}</div></div>
            <div className="card py-3"><div className="text-[11px] text-slate-400">ต้นทุนสินค้า (COG) · ค่าแรง (COL)</div><div className="text-lg font-bold text-slate-800">{p1(a.totals.cogPct)} · {p1(a.totals.colPct)}</div><div className="text-[10px] text-slate-400">Prime cost {p1(a.totals.primePct)}</div></div>
            <div className="card py-3"><div className="text-[11px] text-slate-400">ต้องขายต่อวันถึงคุ้มทุน</div><div className="text-lg font-bold text-indigo-700">{a.breakEven.daily != null ? `฿${fmtMoney(a.breakEven.daily)}` : "—"}</div><div className="text-[10px] text-slate-400">ตอนนี้เฉลี่ย ฿{fmtMoney(a.totals.avgDaily)}</div></div>
            <div className="card py-3"><div className="text-[11px] text-slate-400">วันที่ขายต่ำกว่าคุ้มทุน</div><div className={`text-lg font-bold ${a.breakEven.daysBelow > 0 ? "text-rose-600" : "text-emerald-700"}`}>{a.breakEven.daysBelow} / {a.breakEven.daysCounted} วัน</div></div>
          </div>

          <div className="card space-y-2">
            <div className="text-sm font-bold text-slate-800">Findings ข้อสังเกตจากข้อมูลสองฝั่ง</div>
            <ul className="space-y-1.5 text-sm text-slate-700 list-disc pl-5">
              {a.insights.map((t, i) => <li key={i}>{t}</li>)}
            </ul>
            <p className="text-[11px] text-slate-400">ข้อสังเกตคำนวณจากตัวเลขเดือนนี้ถึงวันนี้ด้วยกฎตายตัว ไม่ใช่การพยากรณ์ — ใช้ประกอบการตัดสินใจ ไม่ใช่คำตอบสุดท้าย</p>
          </div>

          <div className="card overflow-x-auto">
            <div className="text-sm font-bold text-slate-800 mb-2">By weekday แยกตามวันในสัปดาห์</div>
            <table className="w-full text-sm tabular-nums">
              <thead><tr className="text-[11px] text-slate-400 border-b border-slate-200">
                <th className="text-left py-1.5 pr-2">วัน</th><th className="text-right py-1.5 px-2">จำนวนวัน</th><th className="text-left py-1.5 px-2 w-48">ยอดขายเฉลี่ย/วัน</th>
                <th className="text-right py-1.5 px-2">ยอดต่อบิล</th><th className="text-right py-1.5 px-2">ต้นทุนสินค้า%</th><th className="text-right py-1.5 px-2">COL%</th><th className="text-right py-1.5 pl-2">เหลือหลังต้นทุนหลัก</th>
              </tr></thead>
              <tbody>
                {a.weekdays.map((w) => (
                  <tr key={w.weekday} className="border-b border-slate-50 text-slate-700">
                    <td className="text-left py-1.5 pr-2 font-semibold">{TH_WEEKDAY[w.weekday]}</td>
                    <td className="text-right py-1.5 px-2 text-slate-500">{w.days}</td>
                    <td className="py-1.5 px-2"><div className="flex items-center gap-2"><div className="h-2.5 rounded bg-emerald-500" style={{ width: `${(w.avgSales / maxSales) * 100}%`, minWidth: w.avgSales > 0 ? 2 : 0 }} /><span className="text-xs">฿{fmtMoney(w.avgSales)}</span></div></td>
                    <td className="text-right py-1.5 px-2">{w.avgTicket != null ? `฿${fmtMoney(w.avgTicket)}` : "—"}</td>
                    <td className={`text-right py-1.5 px-2 ${a.cogTargetMax != null && w.cogPct != null && w.cogPct > a.cogTargetMax ? "text-rose-600 font-semibold" : ""}`}>{p1(w.cogPct)}</td>
                    <td className={`text-right py-1.5 px-2 ${a.colTargetMax != null && w.colPct != null && w.colPct > a.colTargetMax ? "text-rose-600 font-semibold" : ""}`}>{p1(w.colPct)}</td>
                    <td className="text-right py-1.5 pl-2">{p1(w.marginPct)} <span className="text-[10px] text-slate-400">(฿{fmtMoney(w.avgMargin)})</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-[11px] text-slate-400 mt-2">เหลือหลังต้นทุนหลัก = ยอดขาย − วัตถุดิบ − ค่าแรง ของวันนั้น (ยังไม่หักค่าเช่า/สาธารณูปโภค/อื่นๆ) · แดง = เกินเป้าของหมวด{a.colTargetMax != null ? ` (ค่าแรงเป้า ≤ ${a.colTargetMax}%)` : ""}</p>
          </div>

          <div className="card overflow-x-auto">
            <div className="text-sm font-bold text-slate-800 mb-2">Daily รายวัน</div>
            <table className="w-full text-sm tabular-nums">
              <thead><tr className="text-[11px] text-slate-400 border-b border-slate-200">
                <th className="text-left py-1.5 pr-2">วันที่</th><th className="text-left py-1.5 px-2 w-44">ยอดขาย</th><th className="text-right py-1.5 px-2">บิล</th>
                <th className="text-right py-1.5 px-2">วัตถุดิบ</th><th className="text-right py-1.5 px-2">ค่าแรง</th><th className="text-right py-1.5 pl-2">เหลือหลังต้นทุนหลัก</th>
              </tr></thead>
              <tbody>
                {a.days.map((d) => {
                  const below = a.breakEven.daily != null && d.sales > 0 && d.sales < a.breakEven.daily;
                  return (
                    <tr key={d.date} className="border-b border-slate-50 text-slate-700">
                      <td className="text-left py-1.5 pr-2 whitespace-nowrap">{TH_WEEKDAY[d.weekday]}ที่ {Number(d.date.slice(8, 10))}</td>
                      <td className="py-1.5 px-2"><div className="flex items-center gap-2"><div className={`h-2.5 rounded ${below ? "bg-rose-400" : "bg-emerald-500"}`} style={{ width: `${(d.sales / maxDay) * 100}%`, minWidth: d.sales > 0 ? 2 : 0 }} /><span className="text-xs">{d.sales > 0 ? `฿${fmtMoney(d.sales)}` : "—"}</span></div></td>
                      <td className="text-right py-1.5 px-2 text-slate-500">{d.bills ?? "—"}</td>
                      <td className="text-right py-1.5 px-2">{d.cog > 0 ? `฿${fmtMoney(d.cog)}` : "—"}</td>
                      <td className="text-right py-1.5 px-2">{d.col > 0 ? `฿${fmtMoney(d.col)}` : <span className="text-amber-500 text-xs">ยังไม่มี</span>}</td>
                      <td className={`text-right py-1.5 pl-2 font-semibold ${d.margin < 0 ? "text-rose-600" : "text-slate-700"}`}>{d.margin < 0 ? `(฿${fmtMoney(-d.margin)})` : `฿${fmtMoney(d.margin)}`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="text-[11px] text-slate-400 mt-2">แท่งแดง = วันที่ขายต่ำกว่ายอดคุ้มทุนต่อวัน · วัตถุดิบนับตามวันที่ในบิลซื้อ (ซื้อล่วงหน้าทำให้บางวันสูง บางวันศูนย์) ค่าแรงนับตามวันที่ทำงานจริง · ถ้ายอดขายคลาดกับ POS ดูหน้า “ตรวจยอดขายสองระบบ”</p>
          </div>
        </>
      )}
    </div>
  );
}
