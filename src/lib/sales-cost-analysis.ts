// ANALYTICA × ACCOUNTA together (owner 2026-12-08): the sales of each day (what the POS / shift close says) set against what the day cost — COG (goods),
// COL (labour, counted in the days it was worked) — so the owner sees which weekdays earn and which only cost, the sales needed per day to break even,
// and plain-language findings. Pure reads. Costs use spendInRange (same attribution as the 100% rule); sales use salesRevenueInRange.
import { getDb } from "./db";
import { BE_EXCLUDED_CODES, COL_CODES, listCategories, monthBounds, salesRevenueInRange, spendInRange } from "./accounta-db";

export type DayRow = { date: string; weekday: number; sales: number; bills: number | null; pax: number | null; cog: number; col: number; other: number; fixedOther: number; margin: number; hasLabour: boolean };
export type WeekdayRow = { weekday: number; days: number; avgSales: number; avgBills: number | null; avgTicket: number | null; cogPct: number | null; colPct: number | null; marginPct: number | null; avgMargin: number };
export type SalesCostMonth = {
  month: string; days: DayRow[]; weekdays: WeekdayRow[];
  totals: { sales: number; bills: number | null; avgDaily: number; avgTicket: number | null; cog: number; col: number; other: number; cogPct: number | null; colPct: number | null; primePct: number | null };
  breakEven: { monthly: number | null; daily: number | null; fixed: number; varPct: number | null; daysBelow: number; daysCounted: number };
  colTargetMax: number | null; cogTargetMax: number | null; daysWithoutLabour: number; daysWithoutBills: number;
  insights: string[];
};
export const TH_WEEKDAY = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
const r2 = (n: number) => Math.round(n * 100) / 100;
const baht = (n: number) => `฿${Math.round(n).toLocaleString("en-US")}`;
const pct = (a: number, b: number): number | null => (b > 0 ? r2((a / b) * 100) : null);

export function salesCostMonth(branchId: number, month: string, today: string): SalesCostMonth {
  const db = getDb();
  const { start, end } = monthBounds(month);
  const cats = listCategories();
  const codeOf = new Map(cats.map((c) => [c.name, c.code]));
  const colT = cats.find((c) => c.code === "LB")?.target_pct_max ?? null, cogT = cats.find((c) => c.code === "GD")?.target_pct_max ?? null;
  const lastDay = Number(end.slice(8, 10));
  const bills = new Map((db.prepare("SELECT sale_date AS d, bill_count AS b, pax FROM salesa_daily WHERE branch_id = ? AND sale_date BETWEEN ? AND ? AND has_sales = 1").all(branchId, start, end) as Array<{ d: string; b: number; pax: number }>).map((r) => [r.d, r]));
  const bdrBills = new Map((db.prepare("SELECT date AS d, bill_count AS b FROM branch_daily_revenue WHERE branch_id = ? AND date BETWEEN ? AND ? AND bill_count IS NOT NULL").all(branchId, start, end) as Array<{ d: string; b: number }>).map((r) => [r.d, r.b]));
  const days: DayRow[] = [];
  for (let d = 1; d <= lastDay; d++) {
    const date = `${month}-${String(d).padStart(2, "0")}`;
    if (date > today) break;                                    // the days that have not happened yet are not analysed
    const sales = salesRevenueInRange({ branchId, start: date, end: date });
    let cog = 0, col = 0, other = 0, fixedOther = 0;
    for (const r of spendInRange({ branchId, start: date, end: date })) {
      const code = codeOf.get(r.cat) ?? null;
      if (r.capex || (code && BE_EXCLUDED_CODES.has(code))) continue;
      if (code === "GD") cog += r.amt; else if (code && COL_CODES.has(code)) col += r.amt; else { other += r.amt; if (r.isFixed) fixedOther += r.amt; }
    }
    const p = bills.get(date);
    days.push({ date, weekday: new Date(`${date}T00:00:00Z`).getUTCDay(), sales: r2(sales), bills: p?.b ?? bdrBills.get(date) ?? null, pax: p?.pax ?? null, cog: r2(cog), col: r2(col), other: r2(other), fixedOther: r2(fixedOther), margin: r2(sales - cog - col), hasLabour: col > 0 });
  }
  const sum = (f: (x: DayRow) => number, rows = days) => r2(rows.reduce((s, x) => s + f(x), 0));
  const withSales = days.filter((x) => x.sales > 0);
  const sales = sum((x) => x.sales), cog = sum((x) => x.cog), col = sum((x) => x.col), other = sum((x) => x.other);
  const billRows = days.filter((x) => x.bills != null && x.bills > 0 && x.sales > 0);
  const billTotal = billRows.reduce((s, x) => s + (x.bills as number), 0);
  const ticketOf = (rows: DayRow[]) => { const b = rows.filter((x) => x.bills != null && x.bills > 0); const bt = b.reduce((s, x) => s + (x.bills as number), 0); return bt > 0 ? r2(b.reduce((s, x) => s + x.sales, 0) / bt) : null; };

  const weekdays: WeekdayRow[] = [1, 2, 3, 4, 5, 6, 0].map((wd) => {
    const rows = withSales.filter((x) => x.weekday === wd);
    const s = sum((x) => x.sales, rows);
    const b = rows.filter((x) => x.bills != null);
    return {
      weekday: wd, days: rows.length, avgSales: rows.length ? r2(s / rows.length) : 0, avgBills: b.length ? r2(b.reduce((t, x) => t + (x.bills as number), 0) / b.length) : null, avgTicket: ticketOf(rows),
      cogPct: pct(sum((x) => x.cog, rows), s), colPct: pct(sum((x) => x.col, rows), s), marginPct: pct(sum((x) => x.margin, rows), s), avgMargin: rows.length ? r2(sum((x) => x.margin, rows) / rows.length) : 0
    };
  });

  // break-even per day: fixed = labour (accrues every day: its average per elapsed day) + the fixed-flagged other bills (posted about once a month: spread over the whole
  // month); variable = goods + the rest, as a share of sales. Sales needed per day = fixed per day ÷ (1 − variable share).
  const fixedOtherTotal = sum((x) => x.fixedOther);
  const fixedDaily = (col / Math.max(1, days.length)) + fixedOtherTotal / lastDay;
  const fixed = r2(fixedDaily * lastDay);
  const variable = r2(cog + (other - fixedOtherTotal));
  const varRatio = sales > 0 ? variable / sales : null;
  const dailyBE = varRatio != null && varRatio < 1 ? r2(fixedDaily / (1 - varRatio)) : null;
  const monthlyBE = dailyBE != null ? r2(dailyBE * lastDay) : null;
  const daysBelow = dailyBE != null ? withSales.filter((x) => x.sales < dailyBE).length : 0;

  const out: SalesCostMonth = {
    month, days, weekdays,
    totals: { sales, bills: billTotal || null, avgDaily: withSales.length ? r2(sales / withSales.length) : 0, avgTicket: ticketOf(days), cog, col, other, cogPct: pct(cog, sales), colPct: pct(col, sales), primePct: pct(cog + col, sales) },
    breakEven: { monthly: monthlyBE, daily: dailyBE, fixed, varPct: varRatio != null ? r2(varRatio * 100) : null, daysBelow, daysCounted: withSales.length },
    colTargetMax: colT, cogTargetMax: cogT,
    daysWithoutLabour: withSales.filter((x) => !x.hasLabour).length, daysWithoutBills: withSales.filter((x) => x.bills == null).length, insights: []
  };
  out.insights = insightsOf(out);
  return out;
}

function insightsOf(m: SalesCostMonth): string[] {
  const out: string[] = [];
  const wd = m.weekdays.filter((w) => w.days > 0);
  if (wd.length < 2 || m.totals.sales <= 0) return ["ยังมีข้อมูลยอดขายไม่พอสำหรับวิเคราะห์ในเดือนนี้ (ต้องมียอดขายอย่างน้อย 2 วันที่ต่างวันในสัปดาห์)"];
  const best = [...wd].sort((a, b) => b.avgSales - a.avgSales)[0], worst = [...wd].sort((a, b) => a.avgSales - b.avgSales)[0];
  out.push(`วัน${TH_WEEKDAY[best.weekday]}ขายดีที่สุด เฉลี่ย ${baht(best.avgSales)}/วัน ส่วนวัน${TH_WEEKDAY[worst.weekday]}ขายน้อยที่สุด เฉลี่ย ${baht(worst.avgSales)}/วัน (ต่างกัน ${Math.round(best.avgSales / Math.max(1, worst.avgSales) * 10) / 10} เท่า)`);
  const haveLabour = m.daysWithoutLabour < m.days.filter((x) => x.sales > 0).length;
  if (!haveLabour) out.push("ยังไม่มีค่าแรงของเดือนนี้ในระบบ ตัวเลข COL% และกำไรหลังต้นทุนหลักจึงสูงกว่าความเป็นจริง — บันทึกรอบเงินเดือนแล้วค่อยดูข้อสรุปเรื่องค่าแรง");
  else {
    if (m.colTargetMax != null) {
      const over = wd.filter((w) => w.colPct != null && w.colPct > m.colTargetMax!).sort((a, b) => (b.colPct ?? 0) - (a.colPct ?? 0));
      if (over.length) out.push(`ค่าแรงสูงกว่าเป้า ${m.colTargetMax}% ของยอดขายในวัน${over.map((w) => `${TH_WEEKDAY[w.weekday]} (${w.colPct}%)`).join(", ")} — ถ้าวันเหล่านี้ยอดขายต่ำกว่าวันอื่นอยู่แล้ว ลองลดคนหรือชั่วโมงทำงานเฉพาะวัน`);
      else out.push(`ค่าแรงทุกวันในสัปดาห์อยู่ไม่เกินเป้า ${m.colTargetMax}% ของยอดขาย`);
    }
    const lowest = [...wd].filter((w) => w.marginPct != null).sort((a, b) => (a.marginPct ?? 0) - (b.marginPct ?? 0))[0];
    if (lowest) out.push(`วัน${TH_WEEKDAY[lowest.weekday]}เหลือกำไรหลังต้นทุนหลัก (วัตถุดิบ + ค่าแรง) น้อยที่สุด ${lowest.marginPct}% ของยอดขาย (เฉลี่ย ${baht(lowest.avgMargin)}/วัน)`);
  }
  if (m.breakEven.daily != null) {
    const avg = m.totals.avgDaily;
    out.push(`ต้องขายให้ได้ราว ${baht(m.breakEven.daily)}/วัน ถึงจะคุ้มทุน (ต้นทุนคงที่ ${baht(m.breakEven.fixed)} · ต้นทุนผันแปร ${m.breakEven.varPct}% ของยอดขาย) ตอนนี้ขายเฉลี่ย ${baht(avg)}/วัน ${avg >= m.breakEven.daily ? "— สูงกว่าจุดคุ้มทุน" : "— ต่ำกว่าจุดคุ้มทุน"} · ${m.breakEven.daysBelow} จาก ${m.breakEven.daysCounted} วันขายต่ำกว่าจุดคุ้มทุน`);
  }
  const tk = wd.filter((w) => w.avgTicket != null);
  if (tk.length >= 2 && m.totals.avgTicket != null) {
    const lowT = [...tk].sort((a, b) => (a.avgTicket ?? 0) - (b.avgTicket ?? 0))[0], highT = [...tk].sort((a, b) => (b.avgTicket ?? 0) - (a.avgTicket ?? 0))[0];
    if ((highT.avgTicket as number) - (lowT.avgTicket as number) >= m.totals.avgTicket * 0.15) out.push(`ยอดต่อบิลวัน${TH_WEEKDAY[lowT.weekday]}ต่ำสุด ${baht(lowT.avgTicket as number)} เทียบวัน${TH_WEEKDAY[highT.weekday]} ${baht(highT.avgTicket as number)} — ลองดันเมนู/เซตที่ราคาสูงขึ้นในวันที่ยอดต่อบิลต่ำ`);
  }
  const days = m.days.filter((x) => x.sales > 0);
  if (days.length >= 8) {
    const half = Math.floor(days.length / 2), a = days.slice(0, half), b = days.slice(half);
    const avgA = a.reduce((s, x) => s + x.sales, 0) / a.length, avgB = b.reduce((s, x) => s + x.sales, 0) / b.length;
    if (avgA > 0 && Math.abs(avgB - avgA) / avgA >= 0.1) out.push(`ครึ่งหลังของช่วงที่ผ่านมา${avgB > avgA ? "ขายดีขึ้น" : "ขายลดลง"} ${Math.round(Math.abs(avgB - avgA) / avgA * 100)}% (เฉลี่ย ${baht(avgA)} → ${baht(avgB)}/วัน)`);
  }
  if (m.totals.cogPct != null && m.cogTargetMax != null && m.totals.cogPct > m.cogTargetMax) out.push(`COG ${m.totals.cogPct}% สูงกว่าเป้า ${m.cogTargetMax}% — วัตถุดิบถูกซื้อตามวันที่บิล อาจเป็นการซื้อสต็อกล่วงหน้า ดูรอบทั้งเดือนก่อนสรุป`);
  if (m.daysWithoutBills > 0) out.push(`${m.daysWithoutBills} วันไม่มีจำนวนบิล (ยังไม่นำเข้าไฟล์ POS หรือไม่ได้กรอกตอนปิดกะ) ยอดต่อบิลจึงอาจคลาดเคลื่อน — ดูหน้า "ตรวจยอด ANALYTICA × ACCOUNTA"`);
  return out;
}
