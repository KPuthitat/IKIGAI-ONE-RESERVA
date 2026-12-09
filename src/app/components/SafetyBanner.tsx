import { getSafetyStats, safetyTipFor } from "@/lib/safety-stats";

// Home-page safety board (owner 2026-12-05, slimmed 2026-12-09): days operated without a lost-time accident against the target, the
// last lost-time accident, the best record, and the accident counters since the insurance-policy start (reset every 1 Jan).

const TH_MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
function thaiDate(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return `${d} ${TH_MONTHS[m - 1]} ${y + 543}`;
}

function Tile({ label, en, children, tone = "slate" }: { label: string; en: string; children: React.ReactNode; tone?: "slate" | "rose" | "emerald" }) {
  const t = { slate: "bg-slate-50 text-slate-800", rose: "bg-rose-50 text-rose-700", emerald: "bg-emerald-50 text-emerald-800" }[tone];
  return (
    <div className={`rounded-xl px-3 py-2 ${t}`}>
      <div className="text-[11px] font-semibold leading-tight">{label}<span className="block font-normal opacity-60">{en}</span></div>
      <div className="mt-1 text-xl font-bold leading-tight tabular-nums">{children}</div>
    </div>
  );
}

export default function SafetyBanner({ branchId, branchName }: { branchId: number | null; branchName?: string }) {
  if (branchId == null) return null;
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  let stats = null;
  try { stats = getSafetyStats(branchId, today); } catch { stats = null; }
  if (!stats) return null;
  const b = stats.board;
  const reached = b.operatedDays >= b.targetDays;
  const pct = b.targetDays > 0 ? Math.min(100, Math.round((b.operatedDays / b.targetDays) * 100)) : 0;
  return (
    <section className="rounded-2xl border border-emerald-200 bg-white p-4 shadow-sm" aria-label="สถิติความปลอดภัย">
      <div className="flex items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700" aria-hidden>
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3z" /><path d="m9 12 2 2 4-4" /></svg>
        </span>
        <div className="min-w-0">
          <h2 className="text-base font-bold leading-tight text-slate-800">สถิติความปลอดภัย</h2>
          <div className="truncate text-[11px] text-slate-500">Safety statistics{branchName ? ` · ${branchName}` : ""}</div>
        </div>
      </div>

      <div className="mt-3">
        <div className="flex items-baseline gap-2">
          <span className="text-4xl font-extrabold leading-none text-emerald-700 tabular-nums">{b.operatedDays}</span>
          <span className="text-sm font-semibold text-slate-700">วัน ที่ทำงานมาแล้วโดยไม่มีอุบัติเหตุถึงขั้นหยุดงาน</span>
        </div>
        <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={b.operatedDays} aria-valuemin={0} aria-valuemax={b.targetDays} aria-label="ความคืบหน้าสู่เป้าหมาย">
          <div className={`h-full rounded-full ${reached ? "bg-emerald-600" : "bg-emerald-500"}`} style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-1 flex justify-between text-[11px] text-slate-500"><span>We have operated · {pct}%</span><span>เป้าหมาย (Target) {b.targetDays} วัน</span></div>
        {reached && <div className="mt-1 text-xs font-semibold text-emerald-700">ถึงเป้าหมายแล้ว ขอบคุณทุกคนที่ช่วยกันดูแลความปลอดภัย</div>}
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Tile label="อุบัติเหตุหยุดงานครั้งสุดท้าย" en="Last lost time accident" tone="rose"><span className="text-base">{b.lastLostTimeDate ? thaiDate(b.lastLostTimeDate) : "ยังไม่มี"}</span></Tile>
        <Tile label="สถิติที่ดีที่สุด" en="The best record" tone="emerald">{b.bestRecordDays} <span className="text-xs font-semibold">วัน</span></Tile>
        <Tile label="อุบัติเหตุในงาน" en="At work">{stats.workCount} <span className="text-xs font-semibold">ครั้ง</span></Tile>
        <Tile label="นอกงาน / จราจร" en="Off work">{stats.offworkCount} <span className="text-xs font-semibold">ครั้ง</span></Tile>
      </div>
      <p className="mt-2 text-[11px] text-slate-500">นับอุบัติเหตุพนักงานทุกครั้งตั้งแต่ {thaiDate(stats.windowStart)} (เริ่มนับใหม่ทุกวันที่ ๑ มกราคม)</p>
      <p className="mt-1 text-xs leading-relaxed text-slate-700">💡 {safetyTipFor(today)}</p>
    </section>
  );
}
