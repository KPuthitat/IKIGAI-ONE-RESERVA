import type { ReactNode } from "react";
import type { SalesTargetProgress } from "@/lib/sales-target";
import type { BreakEvenAnalysis, MaterialQuota } from "@/lib/accounta-db";
import { fmtMoney } from "@/lib/format";

// The three month signals that sit with the 100% rule (owner 2026-12-12): sales vs target, break-even, raw-material quota. One strip instead of three big cards.
// The tile that needs attention most is the one made prominent (bigger, coloured); the others stay calm. Order of urgency: break-even forecast missed → quota
// nearly / fully used → break-even not reached yet → sales target; when everything is fine the sales target leads.
type Tone = "bad" | "warn" | "good" | "calm";
type Sig = { key: string; title: string; value: string; unit?: string; pct: number | null; line: string; tone: Tone; rank: number; detail?: ReactNode; empty?: { msg: string; href?: string; cta?: string } };

const TONE: Record<Tone, { box: string; bar: string; track: string; val: string }> = {
  bad: { box: "border-rose-300 bg-rose-50", bar: "bg-rose-500", track: "bg-rose-100", val: "text-rose-700" },
  warn: { box: "border-amber-300 bg-amber-50", bar: "bg-amber-500", track: "bg-amber-100", val: "text-amber-700" },
  good: { box: "border-emerald-300 bg-emerald-50", bar: "bg-emerald-500", track: "bg-emerald-100", val: "text-emerald-700" },
  calm: { box: "border-slate-200 bg-white", bar: "bg-slate-400", track: "bg-slate-100", val: "text-slate-700" }
};

export default function MonthSignals({ target, breakEven, quota }: { target: SalesTargetProgress; breakEven: BreakEvenAnalysis; quota: MaterialQuota | null }) {
  const sigs: Sig[] = [];

  if (target.hasTarget) {
    const pct = target.monthPct;
    sigs.push({ key: "target", title: "ยอดขายเทียบเป้าเดือนนี้", value: `${pct.toLocaleString("th-TH", { maximumFractionDigits: 1 })}%`, unit: "ของเป้า", pct,
      line: `ทำได้ ฿${fmtMoney(target.monthToDateSales)} จากเป้า ฿${fmtMoney(target.monthlyTarget)}`, tone: pct >= 100 ? "good" : "calm", rank: pct >= 100 ? 0 : 3 });
  } else {
    sigs.push({ key: "target", title: "ยอดขายเทียบเป้าเดือนนี้", value: "—", pct: null, line: "ยังไม่ได้ตั้งเป้ายอดขายรายเดือนของสาขานี้", tone: "calm", rank: -1, empty: { msg: "", href: "/admin/persona/settings", cta: "ตั้งเป้ายอดขาย" } });
  }

  if (breakEven.hasData && breakEven.requiredBreakEven != null) {
    const reached = breakEven.reached;
    const missed = !reached && breakEven.forecast != null && !breakEven.forecastReachesBreakEven;
    sigs.push({ key: "be", title: "จุดคุ้มทุนเดือนนี้", value: `฿${fmtMoney(breakEven.requiredBreakEven)}`, pct: breakEven.pct,
      line: reached ? `คุ้มทุนแล้ว · กำไรแล้ว ฿${fmtMoney(breakEven.over)}` : `ขายแล้ว ฿${fmtMoney(breakEven.monthSales)} · เหลืออีก ฿${fmtMoney(breakEven.remaining)} (วันละ ฿${fmtMoney(breakEven.perDayNeeded)})`,
      tone: reached ? "good" : missed ? "bad" : "warn", rank: reached ? 1 : missed ? 10 : 6, detail: <BreakEvenHow be={breakEven} /> });
  } else {
    sigs.push({ key: "be", title: "จุดคุ้มทุนเดือนนี้", value: "—", pct: null, line: "ยังคำนวณไม่ได้ — ต้องมีรายรับ/รายจ่ายสะสมของสาขาก่อน", tone: "calm", rank: -1 });
  }

  if (quota) {
    const used = quota.monthBudget > 0 ? (quota.spentThisMonth / quota.monthBudget) * 100 : 0;
    const over = quota.remainingBudget < 0;
    sigs.push({ key: "quota", title: "โควตาสั่งซื้อวัตถุดิบเดือนนี้", value: `฿${fmtMoney(Math.abs(quota.remainingBudget))}`, unit: over ? "เกินโควตา" : "คงเหลือ", pct: used,
      line: `ใช้ไปแล้ว ฿${fmtMoney(quota.spentThisMonth)} จากโควตา ฿${fmtMoney(quota.monthBudget)} (${Math.round(used)}%)`,
      tone: over ? "bad" : used >= 85 ? "warn" : "calm", rank: over ? 9 : used >= 85 ? 7 : 2 });
  }

  const lead = [...sigs].sort((a, b) => b.rank - a.rank)[0];
  return (
    <section aria-label="ตัวชี้วัดเดือนนี้" className="space-y-2">
      <div>
        <h2 className="text-sm font-bold text-slate-800">ตัวชี้วัดเดือนนี้ · เป้ายอดขาย · จุดคุ้มทุน</h2>
        <p className="text-[11px] text-slate-500">การ์ดกฎ 100% ด้านบน = สัดส่วนต้นทุน · แถวนี้ = ขายถึงเป้า/คุ้มทุนหรือยัง (ช่องที่มีกรอบเด่นควรดูก่อน)</p>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {sigs.map((s) => <Tile key={s.key} s={s} lead={lead?.key === s.key && s.rank >= 0} />)}
      </div>
    </section>
  );
}

function Tile({ s, lead }: { s: Sig; lead: boolean }): ReactNode {
  const t = TONE[s.tone];
  const fill = Math.min(100, Math.max(0, s.pct ?? 0));
  return (
    <div className={`rounded-2xl border p-3 sm:p-4 ${t.box} ${lead ? "ring-2 ring-offset-1 ring-brand/50 shadow-md md:-my-1 md:py-5" : "opacity-95"}`}>
      <div className="flex items-center justify-between gap-2">
        <div className="text-[11px] font-semibold text-slate-600">{s.title}</div>
        {lead && s.tone !== "calm" && <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${s.tone === "bad" ? "bg-rose-600 text-white" : s.tone === "warn" ? "bg-amber-500 text-white" : "bg-emerald-600 text-white"}`}>{s.tone === "good" ? "ดี" : "ต้องดู"}</span>}
      </div>
      <div className="mt-1 flex items-baseline gap-1.5">
        <span className={`font-extrabold tabular-nums tracking-tight ${lead ? "text-3xl" : "text-xl"} ${t.val}`}>{s.value}</span>
        {s.unit && <span className="text-[11px] text-slate-500">{s.unit}</span>}
      </div>
      {s.pct != null && <div className={`mt-2 h-2 overflow-hidden rounded-full ${t.track}`}><div className={`h-full rounded-full ${t.bar}`} style={{ width: `${fill}%` }} /></div>}
      <div className="mt-1.5 text-[11px] text-slate-500">{s.line}</div>
      {s.detail}
      {s.empty?.href && <a href={s.empty.href} className="mt-1 inline-block text-[11px] font-semibold text-brand hover:underline">{s.empty.cta} →</a>}
    </div>
  );
}

const pctText = (r: number) => `${(r * 100).toLocaleString("th-TH", { maximumFractionDigits: 1 })}%`;

/** A stacked fraction: top over a rule over bottom, so the formula reads like one on paper. */
function Frac({ top, bottom }: { top: ReactNode; bottom: ReactNode }) {
  return (
    <span className="mx-1 inline-flex flex-col items-center align-middle leading-snug">
      <span className="px-1.5 pb-0.5 text-center">{top}</span>
      <span className="h-px w-full bg-slate-400" />
      <span className="px-1.5 pt-0.5 text-center">{bottom}</span>
    </span>
  );
}
const Eq = ({ children }: { children: ReactNode }) => (
  <div className="mt-1 flex flex-wrap items-center rounded-lg bg-slate-50 px-3 py-2 text-[13px] text-slate-800">{children}</div>
);

/** How the break-even figure is worked out, with this branch's own numbers (owner 2026-12-16). */
function BreakEvenHow({ be }: { be: BreakEvenAnalysis }): ReactNode {
  if (be.requiredBreakEven == null || be.ytdVarRatio == null) return null;
  const top = be.fixedByCat.slice(0, 5);
  return (
    <details className="group mt-2 rounded-xl border border-slate-200 bg-white/70 text-[12px] text-slate-600">
      <summary className="flex min-h-[36px] cursor-pointer list-none items-center justify-between gap-2 px-3 py-1.5 font-semibold text-slate-700">
        <span>วิธีคิดจุดคุ้มทุน</span>
        <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m6 9 6 6 6-6" /></svg>
      </summary>
      <div className="space-y-2 border-t border-slate-100 px-3 py-2.5 leading-relaxed">
        <p>จุดคุ้มทุน คือยอดขายที่ต้องทำให้ถึงเพื่อให้ครอบคลุมต้นทุนทั้งหมด หลังจากนั้นจึงเริ่มเป็นกำไร</p>
        <Eq>
          <span className="font-semibold">จุดคุ้มทุน</span><span className="mx-1.5">=</span>
          <Frac top="ต้นทุนคงที่เฉลี่ยต่อเดือน" bottom="1 − สัดส่วนต้นทุนผันแปร" />
        </Eq>
        <ol className="space-y-1.5">
          <li><b className="text-slate-800">1. ต้นทุนคงที่เฉลี่ยต่อเดือน ฿{fmtMoney(be.avgMonthlyFixed)}</b><br />
            <Eq><Frac top={<>฿{fmtMoney(be.ytdFixed)}</>} bottom={<>{be.monthsWithData} เดือน</>} /><span className="mx-1.5">=</span><b>฿{fmtMoney(be.avgMonthlyFixed)}</b></Eq>
            <span className="text-slate-500">ต้นทุนคงที่รวมตั้งแต่ต้นปีถึงเดือนที่ปิดแล้ว หารด้วยจำนวนเดือน ไม่นับเดือนนี้เพราะค่าเช่าและเงินเดือนยังลงไม่ครบ</span></li>
          <li><b className="text-slate-800">2. สัดส่วนต้นทุนผันแปร {pctText(be.ytdVarRatio)}</b><br />
            <Eq><Frac top={<>฿{fmtMoney(be.ytdVariable)}</>} bottom={<>฿{fmtMoney(be.ytdSales)}</>} /><span className="mx-1.5">=</span><b>{pctText(be.ytdVarRatio)}</b></Eq>
            <span className="text-slate-500">ต้นทุนผันแปร หารด้วยยอดขายช่วงเดียวกัน</span></li>
          <li><b className="text-slate-800">3. จุดคุ้มทุน ฿{fmtMoney(be.requiredBreakEven)}</b><br />
            <Eq><Frac top={<>฿{fmtMoney(be.avgMonthlyFixed)}</>} bottom={<>1 − {pctText(be.ytdVarRatio)}</>} /><span className="mx-1.5">=</span><b>฿{fmtMoney(be.requiredBreakEven)}</b></Eq></li>
        </ol>
        {top.length > 0 && (
          <div>
            <div className="font-semibold text-slate-700">ต้นทุนคงที่ที่นับ (รวมตั้งแต่ต้นปี)</div>
            <ul className="mt-0.5">{top.map((c) => <li key={c.name} className="flex justify-between gap-3"><span className="min-w-0 truncate">{c.name}</span><span className="tabular-nums">฿{fmtMoney(c.amount)}</span></li>)}</ul>
            {be.fixedByCat.length > top.length && <div className="text-slate-400">และอีก {be.fixedByCat.length - top.length} หมวด</div>}
          </div>
        )}
        {!be.hasLaborCost && <p className="rounded-lg bg-amber-50 px-2 py-1 text-amber-800">ยังไม่พบหมวดค่าแรงหรือเงินเดือนในต้นทุนคงที่ จุดคุ้มทุนอาจต่ำกว่าจริง</p>}
        <p className="text-slate-400">ไม่นับค่าลงทุน (CapEx) และการชำระเงินกู้ เพราะไม่ใช่ต้นทุนดำเนินงาน</p>
      </div>
    </details>
  );
}
