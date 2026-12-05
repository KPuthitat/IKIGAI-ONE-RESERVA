import { getSafetyStats, safetyTipFor } from "@/lib/safety-stats";

// Home-page safety board (owner 2026-12-05), modelled on the standard "สถิติความปลอดภัย / SAFETY STATISTICS"
// sign: last lost-time accident, days operated since then, target, best record. Underneath, the accident
// counters (at work / outside work, all accidents) since the insurance-policy start, reset every 1 Jan.

const TH_MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
function thaiDate(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return `${d} ${TH_MONTHS[m - 1]} ${String(y + 543).slice(2)}`;
}

function Box({ value }: { value: string | number }) {
  return <div className="min-w-[3.5rem] rounded-md border-2 border-emerald-700 bg-white px-2 py-1 text-center text-2xl font-bold text-slate-800 tabular-nums">{value}</div>;
}

export default function SafetyBanner({ branchId, branchName }: { branchId: number | null; branchName?: string }) {
  if (branchId == null) return null;
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  let stats = null;
  try { stats = getSafetyStats(branchId, today); } catch { stats = null; }
  if (!stats) return null;
  const b = stats.board;
  const reached = b.operatedDays >= b.targetDays;
  return (
    <section className="rounded-2xl border-2 border-emerald-700 bg-white overflow-hidden" aria-label="สถิติความปลอดภัย">
      <div className="bg-emerald-50 px-4 py-2 text-center border-b-2 border-emerald-700">
        <div className="text-lg font-bold text-emerald-800 leading-tight">สถิติความปลอดภัย</div>
        <div className="text-[11px] font-semibold tracking-wide text-emerald-700">SAFETY STATISTICS{branchName ? ` · ${branchName}` : ""}</div>
      </div>
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="text-sm font-bold text-rose-600 leading-snug">
            เกิดอุบัติเหตุถึงขั้นหยุดงานครั้งสุดท้ายเมื่อ
            <div className="text-[10px] font-semibold text-rose-500">LAST LOST TIME ACCIDENT</div>
          </div>
          <div className="rounded-md border-2 border-rose-500 px-3 py-1 text-lg font-bold text-rose-600 whitespace-nowrap">
            {b.lastLostTimeDate ? thaiDate(b.lastLostTimeDate) : "ยังไม่มี"}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <div className="text-sm font-bold text-blue-800 leading-snug">เราทำงานมาแล้ว<div className="text-[10px] font-semibold text-blue-600">WE HAVE OPERATED</div></div>
            <div className="flex items-end gap-1.5"><Box value={b.operatedDays} /><span className="text-xs font-bold text-blue-800 pb-1.5">วัน</span></div>
          </div>
          <div className="space-y-1">
            <div className="text-sm font-bold text-orange-700 leading-snug">เป้าหมาย<div className="text-[10px] font-semibold text-orange-600">TARGET</div></div>
            <div className="flex items-end gap-1.5"><Box value={b.targetDays} /><span className="text-xs font-bold text-orange-700 pb-1.5">วัน</span></div>
          </div>
        </div>
        {reached && <div className="text-xs font-semibold text-emerald-700 text-center">ถึงเป้าหมายแล้ว ขอบคุณทุกคนที่ช่วยกันดูแลความปลอดภัย</div>}
        <div className="flex items-center justify-between gap-3">
          <div className="text-sm font-bold text-emerald-800 leading-snug">
            เราเคยมีจำนวนวันสูงสุดที่ไม่มีอุบัติเหตุถึงขั้นหยุดงาน
            <div className="text-[10px] font-semibold text-emerald-600">THE BEST RECORD</div>
          </div>
          <div className="flex items-end gap-1.5"><Box value={b.bestRecordDays} /><span className="text-xs font-bold text-emerald-800 pb-1.5">วัน</span></div>
        </div>

        <div className="border-t border-slate-200 pt-3 space-y-2">
          <div className="text-[11px] text-slate-500 text-center">จำนวนอุบัติเหตุพนักงานทุกครั้ง นับตั้งแต่ {thaiDate(stats.windowStart)} (รีเซ็ตทุก 1 ม.ค.)</div>
          <div className="grid grid-cols-2 gap-2 text-center">
            <div className="rounded-xl bg-slate-50 py-2">
              <div className="text-2xl font-bold text-slate-800">{stats.workCount}</div>
              <div className="text-[11px] text-slate-600">อุบัติเหตุในงาน (ครั้ง)</div>
            </div>
            <div className="rounded-xl bg-slate-50 py-2">
              <div className="text-2xl font-bold text-slate-800">{stats.offworkCount}</div>
              <div className="text-[11px] text-slate-600">อุบัติเหตุนอกงาน/จราจร (ครั้ง)</div>
            </div>
          </div>
          <p className="text-xs text-slate-700 leading-relaxed">💡 {safetyTipFor(today)}</p>
        </div>
      </div>
    </section>
  );
}
