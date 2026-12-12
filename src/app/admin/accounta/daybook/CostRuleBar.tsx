"use client";

// The 100% rule (owner 2026-12-08): sales = 100% = COG + COL + every other operating cost + profit — one bar, always at the top of the daybook, so
// the owner can watch where each baht of sales goes. Display of CostRule (numbers come from accounta-db costRuleBreakdown); the owner can switch the
// 100% base between the sales so far and the month's forecast sales (2026-12-12) — recomputed here from the same amounts.
import { useState } from "react";
import type { CostRule, CostRuleSeg } from "@/lib/accounta-db";
import { fmtMoney } from "@/lib/format";

const COLORS = ["#2563eb", "#7c3aed", "#0891b2", "#d97706", "#db2777", "#65a30d", "#ea580c", "#4f46e5", "#0d9488", "#b45309", "#9333ea", "#475569"];
const STATUS: Record<CostRuleSeg["status"], { t: string; c: string }> = {
  over: { t: "เกินเป้า", c: "bg-rose-100 text-rose-700" }, under: { t: "ต่ำกว่าเป้า", c: "bg-amber-100 text-amber-700" },
  ok: { t: "อยู่ในเป้า", c: "bg-emerald-100 text-emerald-700" }, na: { t: "", c: "" }
};
const pct1 = (n: number | null) => (n == null ? "—" : `${n.toLocaleString("th-TH", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`);

/** compact = one row of a month list (owner 2026-12-08: the 12 months top to bottom): header, bar and a one-line legend only; href makes the title a link. */
export default function CostRuleBar({ rule, label, compact = false, href, note, forecastSales }: { rule: CostRule; label: string; compact?: boolean; href?: string; note?: string; forecastSales?: number | null }) {
  const canForecast = !compact && forecastSales != null && forecastSales > 0 && Math.abs(forecastSales - rule.sales) >= 1;
  const [mode, setMode] = useState<"actual" | "forecast">("actual");
  const useForecast = canForecast && mode === "forecast";
  // Same amounts, another 100%: percentages, targets' status, profit and the bar are recomputed against the chosen base.
  const sales = useForecast ? forecastSales! : rule.sales;
  const excluded = rule.excluded;
  // "Complete" cost (owner 2026-12-11): add the COG / COL that is not in the books yet (bills waiting for review, PRs not billed, payroll not posted,
  // days with no payroll round). The pieces stay itemised below so every baht can be traced; switch back to see only what is booked.
  const pend = !compact ? rule.pending : undefined;
  const hasPending = !!pend && (pend.cogTotal > 0 || pend.colTotal > 0);
  const [cost, setCost] = useState<"booked" | "complete">("complete");
  const complete = hasPending && cost === "complete";
  const pctOf = (amt: number) => (sales > 0 ? Math.round((amt / sales) * 1000) / 10 : null);
  const segs: CostRuleSeg[] = rule.segs.map((x) => {
    const amount = Math.round((x.amount + (complete ? (x.kind === "cog" ? pend!.cogTotal : x.kind === "col" ? pend!.colTotal : 0) : 0)) * 100) / 100;
    const pct = pctOf(amount);
    const status: CostRuleSeg["status"] = pct == null || (x.targetMin == null && x.targetMax == null) ? "na" : x.targetMax != null && pct > x.targetMax ? "over" : x.targetMin != null && pct < x.targetMin ? "under" : "ok";
    return { ...x, amount, pct, status };
  });
  const costTotal = Math.round(segs.reduce((t, x) => t + x.amount, 0) * 100) / 100;
  const profit = Math.round((sales - costTotal) * 100) / 100;
  const loss = sales > 0 ? costTotal > sales : costTotal > 0;
  const costPct = pctOf(costTotal);
  const profitPct = pctOf(profit);
  const cog = segs.find((s) => s.kind === "cog"), col = segs.find((s) => s.kind === "col");
  const others = segs.filter((s) => s.kind === "other");
  const otherTotal = others.reduce((s, x) => s + x.amount, 0);
  const prime = (cog?.amount ?? 0) + (col?.amount ?? 0);
  const scale = Math.max(sales, costTotal) || 1;                  // a loss stretches the bar past 100% of sales
  const bar = segs.filter((s) => s.amount > 0).map((s, i) => ({ ...s, color: s.kind === "cog" ? COLORS[0] : s.kind === "col" ? COLORS[1] : COLORS[(i % (COLORS.length - 2)) + 2], w: (s.amount / scale) * 100 }));
  const profitW = loss ? 0 : (Math.max(0, profit) / scale) * 100;
  return (
    <div className={`card ${compact ? "space-y-2" : "space-y-3"} ${loss ? "!border-rose-400 bg-rose-50/40" : "!border-emerald-300"}`}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          {compact
            ? (href ? <a href={href} className="text-sm font-bold text-slate-800 hover:text-brand">{label}</a> : <div className="text-sm font-bold text-slate-800">{label}</div>)
            : <div className="text-sm font-bold text-slate-800">กฎ 100% · ยอดขายไปอยู่ที่ไหนบ้าง</div>}
          <div className="text-[11px] text-slate-500">{compact ? `ยอดขาย ฿${fmtMoney(sales)}${note ? ` · ${note}` : ""}` : `${label} · ${useForecast ? "ยอดขายคาดการณ์" : "ยอดขาย"} ฿${fmtMoney(sales)} = 100% = ต้นทุนทุกหมวด + กำไร`}</div>
          {hasPending && (
            <div className="mt-2 flex w-full rounded-lg border border-slate-200 p-0.5 text-xs sm:inline-flex sm:w-auto sm:text-[11px] sm:mr-2" role="group" aria-label="เลือกต้นทุนที่นับ">
              <button type="button" aria-pressed={!complete} onClick={() => setCost("booked")} className={`min-h-[40px] flex-1 rounded-md px-2 py-1 text-center font-semibold leading-tight sm:min-h-0 sm:flex-none sm:px-2.5 ${!complete ? "bg-brand text-white" : "text-slate-600"}`}>ลงบัญชีแล้ว</button>
              <button type="button" aria-pressed={complete} onClick={() => setCost("complete")} className={`min-h-[40px] flex-1 rounded-md px-2 py-1 text-center font-semibold leading-tight sm:min-h-0 sm:flex-none sm:px-2.5 ${complete ? "bg-brand text-white" : "text-slate-600"}`}>รวมที่ยังไม่ลงบัญชี<span className="hidden sm:inline"> (ครบ)</span></button>
            </div>
          )}
          {canForecast && (
            <div className="mt-2 flex w-full rounded-lg border border-slate-200 p-0.5 text-xs sm:inline-flex sm:w-auto sm:text-[11px]" role="group" aria-label="เลือกยอดขายที่ใช้เป็น 100%">
              <button type="button" aria-pressed={!useForecast} onClick={() => setMode("actual")} className={`min-h-[40px] flex-1 rounded-md px-2 py-1 text-center font-semibold leading-tight sm:min-h-0 sm:flex-none sm:px-2.5 ${!useForecast ? "bg-brand text-white" : "text-slate-600"}`}>ยอดขายปัจจุบัน<span className="block sm:inline"> ฿{fmtMoney(rule.sales)}</span></button>
              <button type="button" aria-pressed={useForecast} onClick={() => setMode("forecast")} className={`min-h-[40px] flex-1 rounded-md px-2 py-1 text-center font-semibold leading-tight sm:min-h-0 sm:flex-none sm:px-2.5 ${useForecast ? "bg-brand text-white" : "text-slate-600"}`}>ยอดขายคาดการณ์<span className="block sm:inline"> ฿{fmtMoney(forecastSales!)}</span></button>
            </div>
          )}
        </div>
        {sales > 0 && (
          <div className={`w-full text-left sm:w-auto sm:text-right ${loss ? "text-rose-700" : "text-emerald-700"}`}>
            <div className="text-[11px]">{loss ? "ขาดทุน (ต้นทุนเกิน 100%)" : "กำไรคงเหลือ"}</div>
            <div className="text-2xl font-bold tabular-nums">{pct1(profitPct)} <span className="text-sm font-medium">฿{fmtMoney(profit)}</span></div>
          </div>
        )}
      </div>

      {sales <= 0 ? (
        <p className="text-xs text-slate-500">ยังไม่มียอดขายในช่วงนี้ จึงยังคิดสัดส่วนไม่ได้ (ต้นทุนรวม ฿{fmtMoney(costTotal)})</p>
      ) : (
        <>
          <div className={`flex ${compact ? "h-6" : "h-9"} w-full overflow-hidden rounded-lg bg-slate-100 ring-1 ring-slate-200`} role="img" aria-label="แถบสัดส่วนต้นทุนเทียบยอดขาย 100%">
            {bar.map((s) => (
              <div key={s.key} style={{ width: `${s.w}%`, background: s.color }} title={`${s.label} ${pct1(s.pct)} · ฿${fmtMoney(s.amount)}`}
                className="h-full flex items-center justify-center text-[11px] font-bold text-white overflow-hidden whitespace-nowrap">
                {s.w >= 6 ? pct1(s.pct) : ""}
              </div>
            ))}
            {profitW > 0 && <div style={{ width: `${profitW}%`, background: "#16a34a" }} title={`กำไร ${pct1(profitPct)}`} className="h-full flex items-center justify-center text-[11px] font-bold text-white overflow-hidden whitespace-nowrap">{profitW >= 6 ? pct1(profitPct) : ""}</div>}
          </div>
          <div className="relative h-0">{loss && <div className="absolute right-0 -top-9 h-9 border-l-2 border-dashed border-rose-600" style={{ left: `${(sales / scale) * 100}%` }} title="เส้นยอดขาย 100%" />}</div>

          {compact && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600">
              <span><b className="text-blue-700">ต้นทุนสินค้า (COG)</b> {pct1(cog?.pct ?? null)}</span>
              <span><b className="text-violet-700">ค่าแรง (COL)</b> {pct1(col?.pct ?? null)}{(col?.amount ?? 0) <= 0 ? " ⚠ ยังไม่มีค่าแรง" : ""}</span>
              <span><b className="text-slate-700">ต้นทุนหลัก (Prime cost)</b> {pct1(sales > 0 ? Math.round((prime / sales) * 1000) / 10 : null)}</span>
              <span><b className="text-amber-700">หมวดอื่น</b> {pct1(sales > 0 ? Math.round((otherTotal / sales) * 1000) / 10 : null)}</span>
              {excluded > 0 && <span className="text-slate-400">ไม่รวม CapEx/เงินกู้ ฿{fmtMoney(excluded)}</span>}
            </div>
          )}
          {!compact && <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
            <div className="rounded-lg bg-blue-50 py-1.5"><div className="text-[10px] text-slate-500">ต้นทุนสินค้า (COG)</div><div className="text-lg font-bold text-blue-700 tabular-nums">{pct1(cog?.pct ?? null)}</div></div>
            <div className="rounded-lg bg-violet-50 py-1.5"><div className="text-[10px] text-slate-500">ค่าแรง (COL)</div><div className="text-lg font-bold text-violet-700 tabular-nums">{pct1(col?.pct ?? null)}</div></div>
            <div className="rounded-lg bg-slate-50 py-1.5" title="ต้นทุนสินค้า + ค่าแรง"><div className="text-[10px] text-slate-500">ต้นทุนหลัก (Prime cost)</div><div className="text-lg font-bold text-slate-700 tabular-nums">{pct1(sales > 0 ? Math.round((prime / sales) * 1000) / 10 : null)}</div></div>
            <div className="rounded-lg bg-amber-50 py-1.5"><div className="text-[10px] text-slate-500">หมวดอื่นรวม</div><div className="text-lg font-bold text-amber-700 tabular-nums">{pct1(sales > 0 ? Math.round((otherTotal / sales) * 1000) / 10 : null)}</div></div>
          </div>}

          {!compact && <div className="space-y-1">
            {bar.map((s) => (
              <div key={s.key} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                <span className="inline-block w-3 h-3 rounded-sm shrink-0" style={{ background: s.color }} />
                <span className="min-w-0 flex-1 text-slate-700 sm:truncate">{s.label}</span>
                <span className="order-last flex w-full items-center gap-2 pl-5 sm:order-none sm:w-auto sm:pl-0">
                  <span className="text-[11px] text-slate-400 shrink-0">{s.targetMin != null || s.targetMax != null ? `เป้า ${s.targetMin ?? 0}–${s.targetMax ?? "∞"}%` : ""}</span>
                  {STATUS[s.status].t && <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${STATUS[s.status].c} shrink-0`}>{STATUS[s.status].t}</span>}
                </span>
                <span className="font-mono tabular-nums w-14 text-right shrink-0">{pct1(s.pct)}</span>
                <span className="font-mono tabular-nums text-slate-500 w-24 text-right shrink-0">฿{fmtMoney(s.amount)}</span>
              </div>
            ))}
            <div className="flex items-center gap-2 text-sm">
              <span className="inline-block w-3 h-3 rounded-sm shrink-0" style={{ background: loss ? "#e11d48" : "#16a34a" }} />
              <span className="flex-1 font-semibold text-slate-800">{loss ? "ขาดทุน" : "กำไร"}</span>
              <span className="font-mono tabular-nums w-14 text-right font-semibold">{pct1(profitPct)}</span>
              <span className="font-mono tabular-nums text-slate-600 w-24 text-right">฿{fmtMoney(profit)}</span>
            </div>
            <div className="flex items-center gap-2 text-sm border-t border-slate-200 pt-1">
              <span className="flex-1 font-bold text-slate-800">รวม (ต้นทุน + {loss ? "ขาดทุน" : "กำไร"})</span>
              <span className="font-mono tabular-nums w-14 text-right font-bold">{loss ? pct1(costPct) : "100.0%"}</span>
              <span className="font-mono tabular-nums text-slate-600 w-24 text-right">฿{fmtMoney(loss ? costTotal : sales)}</span>
            </div>
          </div>}
          {complete && pend && (
            <div className="rounded-lg border border-violet-200 bg-violet-50/70 px-3 py-2 text-xs text-violet-950 space-y-1.5">
              <div className="font-semibold">ต้นทุนที่นับเพิ่มให้ครบ (ยังไม่ลงบัญชี · ประมาณการ)</div>
              {[...(pend.cog.length ? [{ g: "ต้นทุนสินค้า (COG)", items: pend.cog }] : []), ...(pend.col.length ? [{ g: "ค่าแรง (COL)", items: pend.col }] : [])].map((grp) => (
                <div key={grp.g}>
                  <div className="font-semibold text-violet-800">{grp.g}</div>
                  {grp.items.map((it) => (
                    <div key={it.label} className="flex items-start justify-between gap-3 pl-3"><span>+ {it.label}{it.hint && <span className="block text-[11px] text-violet-700/80">{it.hint}</span>}</span><span className="font-mono tabular-nums whitespace-nowrap">฿{fmtMoney(it.amount)}</span></div>
                  ))}
                </div>
              ))}
              {pend.noRatePeople.length > 0 && <div className="text-amber-800">⚠ ยังประมาณค่าแรงไม่ได้ เพราะไม่มีอัตราค่าจ้าง/เงินเดือนของ: {pend.noRatePeople.join(", ")}</div>}
              <div className="text-[11px] text-violet-700/80">ตัวเลขจริงจะเปลี่ยนเมื่อบิลถูกยืนยัน ใบขอซื้อผูกบิล และรอบเงินเดือนถูกกด “ลงบัญชี” — ระหว่างนี้รายการเหล่านั้นจะไม่ถูกนับซ้ำ</div>
            </div>
          )}
          {!compact && !useForecast && !complete && excluded > 0 && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
              ไม่รวมรายการลงทุน (CapEx) / ผ่อนเงินกู้ ฿{fmtMoney(excluded)} ที่จ่ายออกในช่วงนี้ — เมื่อรวมแล้วเงินออกทั้งหมด ฿{fmtMoney(costTotal + excluded)} คงเหลือ ฿{fmtMoney(sales - costTotal - excluded)} (ตรงกับการ์ด “กำไร / ขาดทุน” ด้านล่าง)
            </div>
          )}
          {!compact && (col?.amount ?? 0) <= 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              ⚠ ช่วงนี้ยังไม่มีค่าแรงในระบบ — ยังไม่ได้สร้าง/บันทึกรอบเงินเดือนของวันที่ทำงานในช่วงนี้ กำไรจึงสูงกว่าความเป็นจริง
            </div>
          )}
          {useForecast && <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900">เทียบ <b>ต้นทุนที่เกิดขึ้นแล้ว</b> กับ <b>ยอดขายคาดการณ์ทั้งเดือน</b> (ยอดขายต่อวันที่ผ่านมา × จำนวนวันทั้งเดือน) — ต้นทุนบางหมวดยังไม่ครบเดือน (เช่น ค่าเช่า ค่าแรง) สัดส่วนและกำไรจึงดูดีกว่าที่จะเป็นเมื่อสิ้นเดือน</div>}
          {!compact && <p className="text-[11px] text-slate-400">
            ค่าแรง = เงินเดือน/ค่าจ้าง + ภาษีหัก ณ ที่จ่าย + ประกันสังคม นับตามวันที่ทำงานจริง (ไม่ใช่วันจ่ายเงิน) · เซอร์วิสชาร์จนับในเดือนที่เกิด · ไม่รวมรายการลงทุน (CapEx) และเงินกู้ · ตัวหาร = ยอดขายเท่านั้น (ไม่รวมเงินยืม/เงินกู้)
          </p>}
        </>
      )}
    </div>
  );
}
