import { getSafetyStats, safetyTipFor, SAFETY_START } from "@/lib/safety-stats";

// Home-page safety banner (owner 2026-12-05): accidents at work / outside work (traffic) counted per
// branch since 1 Dec 2026, reset every 1 Jan, plus days without an accident and a short safety tip.

const TH_MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
function thaiDate(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return `${d} ${TH_MONTHS[m - 1]} ${y + 543}`;
}

export default function SafetyBanner({ branchId, branchName }: { branchId: number | null; branchName?: string }) {
  if (branchId == null) return null;
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  let stats = null;
  try { stats = getSafetyStats(branchId, today); } catch { stats = null; }
  if (!stats) return null;
  const clean = stats.workCount === 0 && stats.offworkCount === 0;
  const tone = clean ? "border-emerald-200 bg-emerald-50" : "border-amber-200 bg-amber-50";
  const since = stats.windowStart > SAFETY_START ? stats.windowStart : SAFETY_START;
  return (
    <section className={`rounded-2xl border ${tone} p-4 space-y-3`} aria-label="สถิติอุบัติเหตุพนักงาน">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-bold text-slate-800">ความปลอดภัยของพนักงาน{branchName ? ` · ${branchName}` : ""}</h2>
        <span className="text-[11px] text-slate-500">นับตั้งแต่ {thaiDate(since)}</span>
      </div>
      <div className="text-center">
        <div className="text-4xl font-bold text-slate-800 leading-none">{stats.daysFree}</div>
        <div className="text-xs text-slate-600 mt-1">
          วันที่ปลอดอุบัติเหตุ{stats.lastAccidentDate ? ` (ครั้งล่าสุด ${thaiDate(stats.lastAccidentDate)})` : ""}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 text-center">
        <div className="rounded-xl bg-white/70 py-2">
          <div className="text-2xl font-bold text-slate-800">{stats.workCount}</div>
          <div className="text-[11px] text-slate-600">อุบัติเหตุในงาน (ครั้ง)</div>
        </div>
        <div className="rounded-xl bg-white/70 py-2">
          <div className="text-2xl font-bold text-slate-800">{stats.offworkCount}</div>
          <div className="text-[11px] text-slate-600">อุบัติเหตุนอกงาน/จราจร (ครั้ง)</div>
        </div>
      </div>
      <p className="text-xs text-slate-700 leading-relaxed">💡 {safetyTipFor(today)}</p>
      <p className="text-[10px] text-slate-400">สถิติเริ่มนับใหม่ทุกวันที่ 1 มกราคม</p>
    </section>
  );
}
