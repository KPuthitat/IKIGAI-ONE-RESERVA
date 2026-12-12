import type { ReactNode } from "react";
import type { SalesTargetProgress } from "@/lib/sales-target";
import type { BreakEvenAnalysis, MaterialQuota } from "@/lib/accounta-db";
import { fmtMoney } from "@/lib/format";

// The three month signals that sit with the 100% rule (owner 2026-12-12): sales vs target, break-even, raw-material quota. One strip instead of three big cards.
// The tile that needs attention most is the one made prominent (bigger, coloured); the others stay calm. Order of urgency: break-even forecast missed → quota
// nearly / fully used → break-even not reached yet → sales target; when everything is fine the sales target leads.
type Tone = "bad" | "warn" | "good" | "calm";
type Sig = { key: string; title: string; value: string; unit?: string; pct: number | null; line: string; tone: Tone; rank: number; empty?: { msg: string; href?: string; cta?: string } };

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
      tone: reached ? "good" : missed ? "bad" : "warn", rank: reached ? 1 : missed ? 10 : 6 });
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
        <h2 className="text-sm font-bold text-slate-800">ตัวชี้วัดเดือนนี้ · เป้า · จุดคุ้มทุน · โควตาซื้อของ</h2>
        <p className="text-[11px] text-slate-500">การ์ดกฎ 100% ด้านบนดู &quot;ยอดขายถูกใช้ไปกับอะไร (สัดส่วนต้นทุน)&quot; · แถวนี้ดู &quot;ตอนนี้ขายถึงเป้า/คุ้มทุนหรือยัง และซื้อของได้อีกเท่าไร&quot; — ช่องที่มีกรอบเด่นคือเรื่องที่ควรดูก่อน</p>
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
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
      {s.empty?.href && <a href={s.empty.href} className="mt-1 inline-block text-[11px] font-semibold text-brand hover:underline">{s.empty.cta} →</a>}
    </div>
  );
}
