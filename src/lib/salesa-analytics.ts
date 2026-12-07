// SALESA — deep daily/weekly sales analytics (owner 2026-09-16). Pure compute
// over the imported daily rows + menu ranking. Feeds both the dashboard and the
// LINE cards. Weeks are ISO Mon–Sun (reusing revshare's helpers).

import { mondayOf, roundLabel, thaiDate } from "./revshare";
import type { MenuEntry } from "./salesa-parse";
import { getDaily, listRange, getMenu, menuRange, hourlyReceipts, hourlyReceiptsByDay, itemUnitsRange, receiptItemSets, hasReceiptData, getMonthlyTargetFor, branchIdsWithTarget, branchOpensOn, type DailyRow } from "./salesa-db";
import { clinicaRangeAgg, clinicaMaxBillDayInMonth, clinicaBranchesWithBillsInYear, clinicaMonthlyNet, clinicaDailyNet, clinicaYtdProjection, isClinicaBranch, clinicaDailyNetRange } from "./clinica-db";
import { getDb } from "./db";
import { eventNotesForDay, eventNotesForRange, type EventNoteDay } from "./event-notes";

function addDaysIso(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
const TH_WEEKDAYS = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
function thaiWeekday(iso: string): string {
  return TH_WEEKDAYS[new Date(`${iso}T00:00:00Z`).getUTCDay()];
}
function dowOf(iso: string): number { return new Date(`${iso}T00:00:00Z`).getUTCDay(); }
// A special day's uplift compares against its OWN day-type — a weekday holiday vs
// the weekday average, a weekend holiday vs the weekend average (owner 2026-09-27).
function isWeekendIso(iso: string): boolean { const d = dowOf(iso); return d === 0 || d === 6; }
/** Average daily nett of the "normal" days in the same calendar month and of the
 *  same day-type as `date` — excluding `date` itself and any OTHER holiday, so a
 *  holiday-dense month's baseline stays a true normal-day figure (owner 2026-09-27).
 *  Shared by the festival table and the upcoming-days forecast so they never diverge. */
function sameTypeBaseline(monthDays: Array<{ d: string; n: number }>, date: string, holidaySet: Set<string>): number | null {
  const weekend = isWeekendIso(date);
  const peers = monthDays.filter((x) => x.d !== date && !holidaySet.has(x.d) && isWeekendIso(x.d) === weekend);
  return peers.length ? peers.reduce((s, x) => s + x.n, 0) / peers.length : null;
}
function round2(n: number): number { return Math.round((n + Number.EPSILON) * 100) / 100; }
function pct(part: number, whole: number): number | null {
  return whole > 0 ? round2((part / whole) * 100) : null;
}
function relPct(today: number, base: number | null | undefined): number | null {
  return base != null && base > 0 ? round2(((today - base) / base) * 100) : null;
}

// `units` = จำนวนที่ขายได้ (owner calls it "ครั้ง"), joined from receipt data by
// name; null when there's no receipt match. Shown alongside revenue everywhere a
// menu is listed, so the kitchen can plan by volume, not just baht (owner 2026-09-20).
export type MenuRank = MenuEntry & { rank: number; units?: number | null };

/** Attach receipt units to a ranked menu list, matched by name. */
function attachUnits(list: MenuRank[], unitsByName: Map<string, number>): MenuRank[] {
  return list.map((m) => ({ ...m, units: unitsByName.get(m.name) ?? null }));
}

/** One KPI with two business-meaningful comparisons (owner 2026-09-17):
 *  the same weekday last week, and the same day-of-month last month. */
export type MetricCompare = {
  key: string;
  label: string;
  value: number;
  kind: "baht" | "int";
  wowPct: number | null;    // vs same weekday last week (−7 days)
  momPct: number | null;    // vs same-period last month (cumulative MTD 1..this day)
};

export type DailyAnalytics = {
  date: string;
  dateLabel: string;
  row: DailyRow;
  discountPct: number | null;   // |discount| / gross
  voidPct: number | null;
  weekdayTh: string;            // this day's Thai weekday (for the WoW label)
  dom: number;                  // this day's day-of-month (for the MoM label)
  wowLabel: string;             // e.g. "จันทร์ที่แล้ว"
  momLabel: string;             // e.g. "วันที่ 1 เดือนก่อน"
  wowHasData: boolean;          // same weekday last week was imported
  momHasData: boolean;          // same day last month was imported
  metrics: MetricCompare[];     // nett, bills, pax, avg/bill, avg/head
  topItems: MenuRank[];
  bottomItems: MenuRank[];      // lowest-earning among the ranked menus present
  topCategories: MenuRank[];
  peakHour: number | null;      // busiest hour by nett (receipt data), else null
  advice: string[];             // auto summary + short recommendations (2–4 lines)
  eventNotes: string[];         // team-tagged context for this day (owner 2026-09-27)
};

/** Auto-generated executive summary + short recommendations for one day
 *  (owner 2026-09-18: "มี section ของการสรุป และคำแนะนำสั้นๆ"). Pure — reads
 *  only the already-computed daily figures. Headline first, then the most
 *  actionable notes; capped at 4 lines so the card stays skimmable. */
function dailyAdvice(a: {
  metrics: MetricCompare[];
  wowHasData: boolean; wowLabel: string;
  momHasData: boolean; momLabel: string;
  discountPct: number | null;
  voidPct: number | null;
  topItems: MenuRank[];
  peakHour: number | null;
}): string[] {
  const out: string[] = [];
  const nett = a.metrics[0];
  // 1) Headline: how today's sales compare (prefer same weekday last week).
  const trend = (pctv: number | null, label: string): string | null => {
    if (pctv == null) return null;
    if (pctv >= 5) return `ยอดขายสูงกว่า${label} +${pctv}% — โมเมนตัมดี รักษาจังหวะไว้`;
    if (pctv <= -5) return `ยอดขายต่ำกว่า${label} ${pctv}% — ทบทวนช่วงเวลา/โปรโมชัน`;
    return `ยอดขายใกล้เคียง${label} (${pctv >= 0 ? "+" : ""}${pctv}%)`;
  };
  const head = (a.wowHasData ? trend(nett.wowPct, a.wowLabel) : null)
    ?? (a.momHasData ? trend(nett.momPct, a.momLabel) : null);
  if (head) out.push(head);
  // 2) Warnings — most actionable, so ahead of the nicety below.
  if (a.discountPct != null && a.discountPct >= 8) out.push(`ส่วนลดสูง ${a.discountPct}% ของยอดรวม — ตรวจสอบการให้ส่วนลด`);
  if (a.voidPct != null && a.voidPct >= 3) out.push(`ยอดยกเลิก (void) ${a.voidPct}% — ตรวจสอบการกดยกเลิกบิล`);
  // 3) Operational tip: staff/stock the busiest hour.
  if (a.peakHour != null) out.push(`ช่วงขายดีสุด ${String(a.peakHour).padStart(2, "0")}:00 — จัดคน/สต๊อกให้พอ`);
  // 4) Positive highlight: the top-earning menu.
  if (a.topItems.length) out.push(`เมนูทำเงินสูงสุด: ${a.topItems[0].name}`);
  return out.slice(0, 4);
}

/** Busiest hour of a single day by nett (receipt data), or null. */
function dayPeakHour(branchId: number, date: string): number | null {
  if (!hasReceiptData(branchId, date, date)) return null;
  const hours = hourlyReceipts(branchId, date, date);
  if (!hours.length) return null;
  return hours.reduce((best, h) => (h.nett > best.nett ? h : best)).hour;
}

/** Full analytics for one day. topN caps each menu list. */
export function dailyAnalytics(branchId: number, date: string, topN = 5): DailyAnalytics | null {
  const row = getDaily(branchId, date);
  if (!row) return null;

  // Same weekday last week (−7d) for a day-to-day compare; and the same-period
  // MONTH-TO-DATE cumulative (day 1..today) vs the previous month's identical
  // window — owner 2026-09-21: เทียบ "ยอดสะสม 20 วันแรก" กับเดือนก่อน ไม่ใช่เทียบ
  // ยอดวันที่ 20 วันเดียว.
  const dom = Number(date.slice(8, 10));
  const dY = Number(date.slice(0, 4)), dM = Number(date.slice(5, 7));
  const pmM = dM === 1 ? 12 : dM - 1, pmY = dM === 1 ? dY - 1 : dY;
  const wowRow = getDaily(branchId, addDaysIso(date, -7));
  const wowHasData = !!wowRow && wowRow.has_sales === 1;
  const curAgg = aggMtd(branchId, dY, dM, dom);      // 1..today this month
  const prevAgg = aggMtd(branchId, pmY, pmM, dom);   // 1..same day last month
  const momHasData = !!curAgg && !!prevAgg;
  const cumVal = (agg: MtdAgg, key: string): number =>
    key === "bills" ? agg.bills
      : key === "pax" ? agg.pax
      : key === "avgBill" ? (agg.bills > 0 ? agg.nett / agg.bills : 0)
      : key === "avgHead" ? (agg.pax > 0 ? agg.nett / agg.pax : 0)
      : agg.nett;

  const defs: Array<{ key: string; label: string; kind: "baht" | "int"; get: (d: DailyRow) => number }> = [
    { key: "nett", label: "ยอดขายสุทธิ", kind: "baht", get: (d) => d.nett },
    { key: "bills", label: "จำนวนบิล", kind: "int", get: (d) => d.bill_count },
    { key: "pax", label: "ลูกค้า", kind: "int", get: (d) => d.pax },
    { key: "avgBill", label: "เฉลี่ยต่อบิล", kind: "baht", get: (d) => d.avg_sales },
    { key: "avgHead", label: "เฉลี่ยต่อหัว", kind: "baht", get: (d) => d.avg_sales_pax }
  ];
  const metrics: MetricCompare[] = defs.map((m) => {
    const value = m.get(row);
    return {
      key: m.key, label: m.label, value, kind: m.kind,
      wowPct: wowHasData ? relPct(value, m.get(wowRow!)) : null,
      momPct: momHasData ? relPct(cumVal(curAgg!, m.key), cumVal(prevAgg!, m.key)) : null
    };
  });

  const menu = getMenu(branchId, date);
  const items = menu.items.map((m, i) => ({ ...m, rank: i + 1 }));
  const cats = menu.categories.map((m, i) => ({ ...m, rank: i + 1 }));
  const unitsByName = new Map(itemUnitsRange(branchId, date, date).map((u) => [u.name, u.units]));
  const weekdayTh = thaiWeekday(date);
  const discountPct = pct(Math.abs(row.discount), row.gross);
  const voidPct = pct(row.void_amount, row.gross);
  const peakHour = dayPeakHour(branchId, date);
  const topItems = attachUnits(items.slice(0, topN), unitsByName);

  return {
    date,
    dateLabel: thaiDate(date),
    row,
    discountPct,
    voidPct,
    weekdayTh,
    dom,
    wowLabel: `วัน${weekdayTh}ที่แล้ว`,
    momLabel: `สะสม ${dom} วันแรก · เดือนก่อน`,
    wowHasData,
    momHasData,
    metrics,
    topItems,
    // lowest-earning end of the ranked list (owner: เมนูขายน้อยสุด) — only
    // meaningful within the menus the POS export actually lists.
    bottomItems: items.length > topN ? attachUnits(items.slice(-topN).reverse(), unitsByName) : [],
    topCategories: cats.slice(0, topN),
    peakHour,
    advice: dailyAdvice({ metrics, wowHasData, wowLabel: `วัน${weekdayTh}ที่แล้ว`, momHasData, momLabel: `สะสม ${dom} วันแรก · เดือนก่อน`, discountPct, voidPct, topItems, peakHour }),
    eventNotes: eventNotesForDay(branchId, date)
  };
}

/** Month-level cumulative comparisons (owner 2026-09-17): month-to-date this
 *  month vs the same day-count last month, and vs the same month last year.
 *  `throughDay` is the last day-of-month covered — today for the current month,
 *  else the latest imported day. Null pcts when there's no baseline to compare. */
/** One same-period MTD metric: this month's day 1..N vs last month's day 1..N. */
export type MtdMetric = { key: string; label: string; kind: "baht" | "int"; value: number; prev: number | null; pct: number | null };

export type MonthComparison = {
  year: number;
  month: number;
  throughDay: number;          // 0 = no data this month
  mtdNett: number;             // Σ nett, day 1..throughDay this month
  prevMonthNett: number | null;
  prevMonthPct: number | null; // bullet 4: MTD this vs last month
  lastYearNett: number | null;
  lastYearPct: number | null;  // bullet 3: this month vs same month last year (same day-count)
  // Same-period (day 1..throughDay) trend across dimensions vs the previous
  // month's identical window — so the current partial month compares apples to
  // apples, not against a full month (owner 2026-09-20: ดูเทรนด์ 1–19 vs 1–19).
  trend: MtdMetric[];
};

type MtdAgg = { nett: number; bills: number; pax: number; discount: number; days: number };
function aggMtd(branchId: number, year: number, month: number, throughDay: number): MtdAgg | null {
  if (throughDay < 1) return null;
  const mm = String(month).padStart(2, "0");
  const last = Math.min(throughDay, daysInMonth(year, month));
  const rows = listRange(branchId, `${year}-${mm}-01`, `${year}-${mm}-${String(last).padStart(2, "0")}`)
    .filter((d) => d.has_sales);
  if (!rows.length) return null;
  return {
    nett: round2(rows.reduce((s, d) => s + d.nett, 0)),
    bills: rows.reduce((s, d) => s + d.bill_count, 0),
    pax: rows.reduce((s, d) => s + d.pax, 0),
    discount: round2(rows.reduce((s, d) => s + d.discount, 0)),
    days: rows.length
  };
}

function sumNett(branchId: number, year: number, month: number, throughDay: number): number | null {
  return aggMtd(branchId, year, month, throughDay)?.nett ?? null;
}

export function monthComparison(branchId: number, year: number, month: number, todayIso: string): MonthComparison {
  const rows = listRange(branchId, `${year}-${String(month).padStart(2, "0")}-01`,
    `${year}-${String(month).padStart(2, "0")}-${String(daysInMonth(year, month)).padStart(2, "0")}`)
    .filter((d) => d.has_sales);
  const isCurrentMonth = todayIso.startsWith(`${year}-${String(month).padStart(2, "0")}`);
  // Cover through today (current month) or through the latest imported day.
  const maxImported = rows.reduce((mx, d) => Math.max(mx, Number(d.sale_date.slice(8, 10))), 0);
  const throughDay = isCurrentMonth ? Number(todayIso.slice(8, 10)) : maxImported;

  const pm = month === 1 ? 12 : month - 1;
  const pmY = month === 1 ? year - 1 : year;
  const cur = aggMtd(branchId, year, month, throughDay);
  const prev = aggMtd(branchId, pmY, pm, throughDay);
  const mtdNett = cur?.nett ?? 0;
  const prevMonthNett = prev?.nett ?? null;
  const lastYearNett = sumNett(branchId, year - 1, month, throughDay);

  // Same-window trend across dimensions (owner 2026-09-20). avg/head guard 0.
  const mtdMetric = (key: string, label: string, kind: "baht" | "int", value: number, prevVal: number | null): MtdMetric =>
    ({ key, label, kind, value: round2(value), prev: prevVal == null ? null : round2(prevVal), pct: relPct(value, prevVal) });
  const trend: MtdMetric[] = cur ? [
    mtdMetric("nett", "ยอดขาย", "baht", cur.nett, prev?.nett ?? null),
    mtdMetric("bills", "จำนวนบิล", "int", cur.bills, prev?.bills ?? null),
    mtdMetric("pax", "ลูกค้า", "int", cur.pax, prev?.pax ?? null),
    mtdMetric("avgBill", "เฉลี่ยต่อบิล", "baht", cur.bills > 0 ? cur.nett / cur.bills : 0, prev && prev.bills > 0 ? prev.nett / prev.bills : null),
    mtdMetric("avgHead", "เฉลี่ยต่อหัว", "baht", cur.pax > 0 ? cur.nett / cur.pax : 0, prev && prev.pax > 0 ? prev.nett / prev.pax : null),
    mtdMetric("discount", "ส่วนลด", "baht", Math.abs(cur.discount), prev == null ? null : Math.abs(prev.discount))
  ] : [];

  return {
    year, month, throughDay,
    mtdNett,
    prevMonthNett,
    prevMonthPct: relPct(mtdNett, prevMonthNett),
    lastYearNett,
    lastYearPct: relPct(mtdNett, lastYearNett),
    trend
  };
}

// ── Remaining-days-of-month outlook (owner 2026-09-26) ──────────────────────
// As of today, how much does the TAIL of the month (the days after today,
// through month end) usually bring? Benchmarks the current month's remaining
// window against the same day-window in the previous month and the pooled
// average of the last 3 months, and projects an expected figure for the days
// still to come. "ยอดที่เหลือของเดือนน่าจะเป็นประมาณเท่าไร."

export type OutlookBenchmark = {
  label: string;             // "เดือนก่อน" / "เฉลี่ย N เดือน" (N = months with data, ≤3)
  expected: number;          // ฿ expected for this month's remaining days
  avgPerDay: number;         // expected ÷ remaining days
};

export type RemainingMonthOutlook = {
  year: number;
  month: number;
  todayDom: number;          // today's day-of-month
  remainingDays: number;     // calendar days AFTER today through month end
  windowStartDom: number;    // first day of the tail window (todayDom + 1)
  windowEndDom: number;      // last day of the current month
  mtdNett: number;           // this month so far (context)
  prevMonth: OutlookBenchmark | null;
  avg3: OutlookBenchmark | null;
};

/** Nett over a month's LAST `n` calendar days, and how many of those days had
 *  sales. Using the last-n-days (a fixed length) instead of a fixed date range
 *  keeps every benchmark month the same length as the current month's remaining
 *  window — a fair apples-to-apples "tail of the month" total, and no month is
 *  dropped for being shorter. salesDays==0 ⇒ no data for that window. */
function lastNDaysTail(branchId: number, y: number, m: number, n: number): { nett: number; salesDays: number } {
  const last = daysInMonth(y, m);
  const startDom = Math.max(1, last - n + 1);
  const mm = String(m).padStart(2, "0");
  const rows = listRange(branchId, `${y}-${mm}-${String(startDom).padStart(2, "0")}`, `${y}-${mm}-${String(last).padStart(2, "0")}`)
    .filter((d) => d.has_sales);
  return { nett: round2(rows.reduce((s, d) => s + d.nett, 0)), salesDays: rows.length };
}

/** Outlook for the remaining days of the current month: what the tail usually
 *  brings, benchmarked against the same-length tail of the previous month and
 *  the average of the last 3 months. Returns null on the month's last day
 *  (nothing left to project). `todayIso` is Bangkok-local. */
export function remainingMonthOutlook(branchId: number, todayIso: string): RemainingMonthOutlook | null {
  const year = Number(todayIso.slice(0, 4));
  const month = Number(todayIso.slice(5, 7));
  const todayDom = Number(todayIso.slice(8, 10));
  const lastCur = daysInMonth(year, month);
  const remainingDays = lastCur - todayDom;               // days strictly after today
  if (remainingDays <= 0) return null;
  const n = remainingDays;

  // MTD context: nett from the 1st through today.
  const mm = String(month).padStart(2, "0");
  const mtdNett = round2(
    listRange(branchId, `${year}-${mm}-01`, `${year}-${mm}-${String(todayDom).padStart(2, "0")}`)
      .filter((d) => d.has_sales)
      .reduce((s, d) => s + d.nett, 0)
  );

  const monthBack = (k: number): { y: number; m: number } => {
    let y = year, m = month - k;
    while (m <= 0) { m += 12; y -= 1; }
    return { y, m };
  };

  // Compute each of the last 3 months' tail ONCE (prevMonth reuses the first).
  const tails = [1, 2, 3].map((k) => { const { y, m } = monthBack(k); return lastNDaysTail(branchId, y, m, n); });

  const prevMonth: OutlookBenchmark | null = tails[0].salesDays > 0
    ? { label: "เดือนก่อน", expected: tails[0].nett, avgPerDay: round2(tails[0].nett / n) }
    : null;

  // The multi-month average needs at least 2 months to be distinct from
  // "เดือนก่อน"; with only 1 month of data it would just repeat that card AND
  // read as the confusing "เฉลี่ย 3 เดือน (1 เดือน)". So show it only when ≥2 of
  // the last 3 months have data, and label it with the real month count. No
  // "ล่าสุด" — those months aren't necessarily the most recent consecutive ones
  // (last month can be a gap), so the label states the count only (owner 2026-09-26).
  const withData = tails.filter((t) => t.salesDays > 0);
  const avg3: OutlookBenchmark | null = withData.length >= 2
    ? (() => {
        const mean = withData.reduce((s, t) => s + t.nett, 0) / withData.length;
        return { label: `เฉลี่ย ${withData.length} เดือน`, expected: round2(mean), avgPerDay: round2(mean / n) };
      })()
    : null;

  return {
    year, month, todayDom, remainingDays,
    windowStartDom: todayDom + 1, windowEndDom: lastCur,
    mtdNett, prevMonth, avg3
  };
}

// ── Expense analysis, sourced from ACCOUNTA (owner 2026-09-26) ──────────────
// ANALYTICA reads confirmed ACCOUNTA expenses so cost sits next to sales: the
// month's spend, its ratio to POS sales (nett), a rough sales−cost figure, and
// the biggest categories. Pure composer — the route fetches the ACCOUNTA totals
// (summarise / categoryBudget) and SALESA nett and passes them in, so this lib
// stays decoupled from accounta-db and is unit-testable.

export type ExpenseCategoryRow = { name: string; spent: number; pctOfSales: number | null };
export type MonthExpenseAnalysis = {
  month: string;              // "YYYY-MM"
  salesNett: number;          // POS nett for the month (ANALYTICA's sales figure)
  expenseTotal: number;       // confirmed accrual spend this month
  expensePrev: number | null; // same, previous month
  expensePrevPct: number | null;   // MoM change in spend
  expenseToSalesPct: number | null; // spend ÷ sales
  netProxy: number;           // salesNett − expenseTotal (rough; VAT not reconciled)
  categories: ExpenseCategoryRow[];  // biggest first, capped at topN
};

/** Compose the expense analysis from figures the caller already fetched. */
export function composeExpenseAnalysis(input: {
  month: string;
  salesNett: number;
  expenseTotal: number;
  expensePrev: number | null;
  categorySpends: Array<{ name: string; spent: number }>;
  topN?: number;
}): MonthExpenseAnalysis {
  const topN = input.topN ?? 6;
  const salesNett = round2(input.salesNett);
  const expenseTotal = round2(input.expenseTotal);
  const categories: ExpenseCategoryRow[] = input.categorySpends
    .filter((c) => c.spent > 0)
    .sort((a, b) => b.spent - a.spent)
    .slice(0, topN)
    .map((c) => ({
      name: c.name,
      spent: round2(c.spent),
      pctOfSales: salesNett > 0 ? round2((c.spent / salesNett) * 100) : null
    }));
  return {
    month: input.month,
    salesNett,
    expenseTotal,
    expensePrev: input.expensePrev == null ? null : round2(input.expensePrev),
    expensePrevPct: relPct(expenseTotal, input.expensePrev),
    expenseToSalesPct: salesNett > 0 ? round2((expenseTotal / salesNett) * 100) : null,
    netProxy: round2(salesNett - expenseTotal),
    categories
  };
}

export type WeeklyAnalytics = {
  weekStart: string;
  weekEnd: string;
  label: string;
  days: Array<{ date: string; dateLabel: string; nett: number; billCount: number; pax: number }>;
  dayCount: number;
  totalNett: number;
  totalBills: number;
  totalPax: number;
  totalDiscount: number;
  avgPerDay: number | null;
  avgPerBill: number | null;
  bestDate: string | null;
  bestNett: number | null;
  // Week-over-week comparison vs the previous ISO week (owner 2026-09-17).
  prevWeekDays: number;
  prevWeekNett: number | null;
  wowNettPct: number | null;
  wowBillsPct: number | null;
  wowPaxPct: number | null;
  topItems: MenuRank[];
  topCategories: MenuRank[];
  menuRisers: MenuMomentum[];   // biggest revenue gains vs last week (owner B)
  menuFallers: MenuMomentum[];  // biggest revenue drops vs last week
  eventNotes: EventNoteDay[];   // team-tagged context per day this week (owner 2026-09-27)
};

/** A menu's week-over-week revenue change (owner 2026-09-17, B). */
export type MenuMomentum = {
  name: string;
  thisNett: number;
  prevNett: number;
  deltaPct: number | null;   // null when it's brand-new this week (no prior)
  isNew: boolean;
};

/** Weekly rollup for the ISO week starting `weekStart` (a Monday). */
export function weeklyAnalytics(branchId: number, weekStart: string, topN = 5): WeeklyAnalytics {
  const start = mondayOf(weekStart);
  const end = addDaysIso(start, 6);
  const rows = listRange(branchId, start, end).filter((d) => d.has_sales);

  const days = rows.map((d) => ({
    date: d.sale_date, dateLabel: thaiDate(d.sale_date), nett: d.nett, billCount: d.bill_count, pax: d.pax
  }));
  const totalNett = round2(rows.reduce((s, d) => s + d.nett, 0));
  const totalBills = rows.reduce((s, d) => s + d.bill_count, 0);
  const totalPax = rows.reduce((s, d) => s + d.pax, 0);
  const totalDiscount = round2(rows.reduce((s, d) => s + d.discount, 0));
  const best = rows.reduce<DailyRow | null>((b, d) => (b == null || d.nett > b.nett ? d : b), null);

  const items = menuRange(branchId, start, end, "item").map((m, i) => ({ ...m, rank: i + 1 }));
  const cats = menuRange(branchId, start, end, "category").map((m, i) => ({ ...m, rank: i + 1 }));
  const unitsByName = new Map(itemUnitsRange(branchId, start, end).map((u) => [u.name, u.units]));

  // Previous ISO week totals (owner 2026-09-17: เทียบสัปดาห์ก่อน).
  const prevStart = addDaysIso(start, -7);
  const prevEnd = addDaysIso(start, -1);
  const prevRows = listRange(branchId, prevStart, prevEnd).filter((d) => d.has_sales);
  const prevNett = prevRows.length ? round2(prevRows.reduce((s, d) => s + d.nett, 0)) : null;
  const prevBills = prevRows.reduce((s, d) => s + d.bill_count, 0);
  const prevPax = prevRows.reduce((s, d) => s + d.pax, 0);

  // Menu momentum: this week's item revenue vs the previous week's (owner B).
  const prevItems = new Map(menuRange(branchId, prevStart, prevEnd, "item").map((m) => [m.name, m.nett]));
  const momentum: MenuMomentum[] = items.map((m) => {
    const prevNett = prevItems.get(m.name) ?? 0;
    const isNew = !prevItems.has(m.name);
    return { name: m.name, thisNett: m.nett, prevNett, isNew, deltaPct: relPct(m.nett, prevNett) };
  });
  // Risers: biggest positive delta% (established menus), then new menus by size.
  const withPrev = momentum.filter((m) => !m.isNew && m.deltaPct != null);
  const menuRisers = [...withPrev].filter((m) => (m.deltaPct ?? 0) > 0).sort((a, b) => (b.deltaPct ?? 0) - (a.deltaPct ?? 0)).slice(0, topN);
  const menuFallers = [...withPrev].filter((m) => (m.deltaPct ?? 0) < 0).sort((a, b) => (a.deltaPct ?? 0) - (b.deltaPct ?? 0)).slice(0, topN);

  return {
    weekStart: start,
    weekEnd: end,
    label: roundLabel(days[0]?.date ?? start, days[days.length - 1]?.date ?? end),
    days,
    dayCount: rows.length,
    totalNett,
    totalBills,
    totalPax,
    totalDiscount,
    avgPerDay: rows.length ? round2(totalNett / rows.length) : null,
    avgPerBill: totalBills > 0 ? round2(totalNett / totalBills) : null,
    bestDate: best?.sale_date ?? null,
    bestNett: best?.nett ?? null,
    prevWeekDays: prevRows.length,
    prevWeekNett: prevNett,
    wowNettPct: relPct(totalNett, prevNett),
    wowBillsPct: prevBills > 0 ? relPct(totalBills, prevBills) : null,
    wowPaxPct: prevPax > 0 ? relPct(totalPax, prevPax) : null,
    topItems: attachUnits(items.slice(0, topN), unitsByName),
    topCategories: cats.slice(0, topN),
    menuRisers,
    menuFallers,
    eventNotes: eventNotesForRange(branchId, start, end, thaiDate)
  };
}

// ── F · monthly summary (for the LINE card sent on the 1st) ─────────────────

export type MonthlyAnalytics = {
  year: number;
  month: number;
  ym: string;
  label: string;               // "กันยายน 2569"
  dayCount: number;
  totalNett: number;         // POS + settled RevShare (revshareIncome), for display
  revshareIncome: number;    // ส่วนแบ่งยอดขาย folded into totalNett this month
  totalBills: number;
  totalPax: number;
  totalDiscount: number;
  avgPerDay: number | null;
  avgPerBill: number | null;
  bestDate: string | null;
  bestNett: number | null;
  prevMonthNett: number | null;   // prev month, same 1..throughDay window
  prevMonthPct: number | null;     // vs same-period prev month
  lastYearNett: number | null;     // last year same month, same 1..throughDay window
  lastYearPct: number | null;      // vs same-period last year
  topItems: MenuRank[];
  topCategories: MenuRank[];
};

const TH_MONTHS_LOCAL = ["", "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];

/** Whole-month rollup + same-period MoM/YoY (1..throughDay both periods) + top menus (owner F). */
export function monthlyAnalytics(branchId: number, year: number, month: number, topN = 5): MonthlyAnalytics {
  const mm = String(month).padStart(2, "0");
  const end = `${year}-${mm}-${String(daysInMonth(year, month)).padStart(2, "0")}`;
  const rows = listRange(branchId, `${year}-${mm}-01`, end).filter((d) => d.has_sales);
  const posNett = round2(rows.reduce((s, d) => s + d.nett, 0));
  // Settled ส่วนแบ่งยอดขาย (RevShare) folded into the displayed monthly total (owner
  // 2026-09-23: must join the 3-file POS import). MoM/YoY % below stay POS-only.
  const revshareIncome = revshareIncomeForBranch(branchId, year, month);
  const totalNett = round2(posNett + revshareIncome);
  const totalBills = rows.reduce((s, d) => s + d.bill_count, 0);
  const totalPax = rows.reduce((s, d) => s + d.pax, 0);
  const totalDiscount = round2(rows.reduce((s, d) => s + d.discount, 0));
  const best = rows.reduce<DailyRow | null>((b, d) => (b == null || d.nett > b.nett ? d : b), null);
  // Same-period MoM/YoY (owner 2026-09-23): compare 1..last-day-with-data of this
  // month against the SAME 1..throughDay window of the previous month / last year,
  // so an in-progress month isn't judged against a full prior month.
  const throughDay = rows.reduce((mx, d) => Math.max(mx, Number(d.sale_date.slice(8, 10))), 0);
  const pm = month === 1 ? 12 : month - 1;
  const pmY = month === 1 ? year - 1 : year;
  const prevMonthNett = sumNett(branchId, pmY, pm, throughDay);
  const lastYearNett = sumNett(branchId, year - 1, month, throughDay);
  const items = menuRange(branchId, `${year}-${mm}-01`, end, "item").map((m, i) => ({ ...m, rank: i + 1 }));
  const cats = menuRange(branchId, `${year}-${mm}-01`, end, "category").map((m, i) => ({ ...m, rank: i + 1 }));
  const unitsByName = new Map(itemUnitsRange(branchId, `${year}-${mm}-01`, end).map((u) => [u.name, u.units]));

  return {
    year, month, ym: `${year}-${mm}`,
    label: `${TH_MONTHS_LOCAL[month]} พ.ศ. ${year + 543}`,
    dayCount: rows.length,
    totalNett, revshareIncome, totalBills, totalPax, totalDiscount,
    // Averages + MoM/YoY % stay on POS (a month-end lump isn't a per-day/per-bill
    // figure and has no comparable day-window).
    avgPerDay: rows.length ? round2(posNett / rows.length) : null,
    avgPerBill: totalBills > 0 ? round2(posNett / totalBills) : null,
    bestDate: best?.sale_date ?? null,
    bestNett: best?.nett ?? null,
    prevMonthNett, prevMonthPct: relPct(posNett, prevMonthNett),
    lastYearNett, lastYearPct: relPct(posNett, lastYearNett),
    topItems: attachUnits(items.slice(0, topN), unitsByName),
    topCategories: cats.slice(0, topN)
  };
}

// ── C · monthly target progress ─────────────────────────────────────────────

export type TargetProgress = {
  target: number;
  mtdNett: number;
  throughDay: number;
  daysInMonth: number;
  pctOfTarget: number;         // MTD / target
  projectedNett: number;       // linear pace to month end
  projectedPct: number;        // projected / target
  onTrack: boolean;
};

/** Progress toward a monthly sales target given MTD (owner C). */
export function targetProgress(target: number, mtdNett: number, throughDay: number, year: number, month: number): TargetProgress | null {
  if (!(target > 0)) return null;
  const dim = daysInMonth(year, month);
  const projectedNett = throughDay > 0 ? round2((mtdNett / throughDay) * dim) : 0;
  return {
    target,
    mtdNett,
    throughDay,
    daysInMonth: dim,
    pctOfTarget: round2((mtdNett / target) * 100),
    projectedNett,
    projectedPct: round2((projectedNett / target) * 100),
    onTrack: projectedNett >= target
  };
}

// ── Annual projection (owner 2026-09-20): full-year target = monthly × 12, vs
// year-to-date sales and a run-rate projection to year end. ──────────────────
export type AnnualProjection = {
  year: number;
  annualTarget: number;   // year-available target (monthly×12, prorated if opened mid-year)
  fullYearTarget: number; // monthly target × 12 (the un-prorated figure, for reference)
  prorated: boolean;      // true when the target was cut to the branch's open span
  openedIso: string | null; // a branch that opened this year: its first-sale date (null for company roll-up / full-year branch)
  ytdNett: number;        // Σ nett, Jan 1 .. throughDate
  pctOfTarget: number;
  projectedNett: number;  // run-rate to Dec 31
  projectedPct: number;
  onTrack: boolean;
  throughDate: string;
  branchCount: number;    // 1 for a branch; N for the company roll-up
};

/** YTD nett + a run-rate projection to year end for ONE branch, based on the
 *  branch's OWN active span (first sale this year → today) — so a branch that
 *  opened mid-year isn't annualised against the whole calendar (owner 2026-09-20). */
function branchYtdProjection(branchId: number, todayIso: string): { ytd: number; projected: number } {
  const y = Number(todayIso.slice(0, 4));
  const rows = listRange(branchId, `${y}-01-01`, todayIso).filter((d) => d.has_sales); // ascending
  const posYtd = rows.reduce((s, d) => s + d.nett, 0);
  // Settled ส่วนแบ่งยอดขาย (RevShare) Jan..this month — actual income, added flat to
  // YTD + projection (POS drives the run-rate; no future revshare is guessed).
  const revYtd = revshareYtdForBranch(branchId, y, Number(todayIso.slice(5, 7)));
  // Clinic billed net + its own run-rate projection, added on top of POS so a
  // hybrid branch keeps both streams (owner 2026-09-27: รายปี/เป้าทั้งปี ต้องรวมคลินิก).
  const cli = clinicaYtdProjection(branchId, todayIso);
  if (!rows.length) return { ytd: round2(revYtd + cli.ytd), projected: round2(revYtd + cli.projected) };
  const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
  // Run-rate span starts at the branch's authoritative opening date when it
  // opened this year (owner 2026-09-24: "คาดจากวันแรกที่เปิดร้าน"), so a store
  // that opened 25/07 is annualised over its true operating window rather than
  // the calendar year. Falls back to the first sale date when opens_on isn't
  // set / is out of range.
  const opensOn = branchOpensOn(branchId);
  const firstSale = rows[0].sale_date;
  const openedThisYear = opensOn != null && opensOn.slice(0, 4) === String(y) && opensOn > `${y}-01-01`;
  // Span from the opening date, but never later than the first counted sale —
  // otherwise a soft-opening sale before opens_on would be in posYtd yet
  // excluded from the span, overstating the run-rate.
  const spanStart = openedThisYear && opensOn! <= todayIso && opensOn! < firstSale ? opensOn! : firstSale;
  const spanDays = Math.max(1, day(todayIso) - day(spanStart) + 1);
  const dailyRate = posYtd / spanDays;
  const remainingDays = Math.max(0, day(`${y}-12-31`) - day(todayIso));
  return { ytd: round2(posYtd + revYtd + cli.ytd), projected: round2(posYtd + dailyRate * remainingDays + revYtd + cli.projected) };
}

const dayNum = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

/** A branch's target for the calendar year = the sum of its 12 effective monthly
 *  targets (a month's own figure, else the default — owner 2026-10-02); but a
 *  branch whose authoritative opening date (branches.opens_on) falls within this
 *  year is prorated to its available span (open date → Dec 31), so a store that
 *  opened 25/07 isn't judged against a whole-year figure (owner 2026-09-21). */
function branchAnnualTarget(branchId: number, year: number): { annualTarget: number; fullYearTarget: number; openedIso: string | null } | null {
  const months = Array.from({ length: 12 }, (_, i) => Math.max(0, getMonthlyTargetFor(branchId, year, i + 1) ?? 0));
  const fullYearTarget = round2(months.reduce((a, m) => a + m, 0));
  if (fullYearTarget <= 0) return null;
  const jan1 = `${year}-01-01`;
  const opensOn = branchOpensOn(branchId);
  const openedThisYear = opensOn != null && opensOn.slice(0, 4) === String(year) && opensOn > jan1;
  if (!openedThisYear) return { annualTarget: fullYearTarget, fullYearTarget, openedIso: null };
  // Month-wise proration (targets may differ per month): months before opening
  // count 0, the opening month counts its remaining days, later months in full.
  const openM = Number((opensOn as string).slice(5, 7)), openD = Number((opensOn as string).slice(8, 10));
  const dim = daysInMonth(year, openM);
  if (!Number.isFinite(openM) || !Number.isFinite(openD) || openM < 1 || openM > 12 || openD < 1 || openD > dim) {
    return { annualTarget: fullYearTarget, fullYearTarget, openedIso: null };
  }
  const annualTarget = round2(months.reduce((a, m, i) => {
    const mo = i + 1;
    if (mo < openM) return a;
    if (mo === openM) return a + m * ((dim - openD + 1) / dim);
    return a + m;
  }, 0));
  return { annualTarget, fullYearTarget, openedIso: opensOn };
}

function buildAnnual(year: number, t: { annualTarget: number; fullYearTarget: number; openedIso: string | null }, ytd: number, projected: number, todayIso: string, branchCount: number): AnnualProjection | null {
  if (!(t.annualTarget > 0)) return null;
  return {
    year, annualTarget: round2(t.annualTarget), fullYearTarget: round2(t.fullYearTarget),
    prorated: t.annualTarget < t.fullYearTarget - 0.005, openedIso: t.openedIso,
    ytdNett: round2(ytd),
    pctOfTarget: round2((ytd / t.annualTarget) * 100),
    projectedNett: round2(projected),
    projectedPct: round2((projected / t.annualTarget) * 100),
    onTrack: projected >= t.annualTarget,
    throughDate: todayIso, branchCount
  };
}

/** Per-branch annual projection. Null when the branch has no monthly target. */
export function annualProjection(branchId: number, todayIso: string): AnnualProjection | null {
  const y = Number(todayIso.slice(0, 4));
  const t = branchAnnualTarget(branchId, y);
  if (!t) return null;
  const { ytd, projected } = branchYtdProjection(branchId, todayIso);
  return buildAnnual(y, t, ytd, projected, todayIso, 1);
}

/** Company roll-up: project EACH branch on its own active span, then sum — so
 *  branches that opened on different dates aggregate correctly (owner 2026-09-20:
 *  ยอดทั้งปีสองสาขาไม่เท่ากัน ให้คาดการณ์แต่ละสาขาแล้วค่อยรวม). Each branch's annual
 *  target is prorated to its own open span before summing. Only branches with a
 *  target contribute. Scoped to a company's branches by the caller. */
export function annualProjectionForBranches(branchIds: number[], todayIso: string): AnnualProjection | null {
  const y = Number(todayIso.slice(0, 4));
  let annualTarget = 0, fullYearTarget = 0, ytd = 0, projected = 0, n = 0, anyProrated = false;
  for (const id of branchIds) {
    const t = branchAnnualTarget(id, y);
    if (!t) continue;
    const p = branchYtdProjection(id, todayIso);   // includes settled RevShare YTD
    annualTarget += t.annualTarget; fullYearTarget += t.fullYearTarget; ytd += p.ytd; projected += p.projected; n++;
    if (t.openedIso) anyProrated = true;
  }
  // Company view: openedIso is per-branch, so leave it null; `prorated` still
  // flags that at least one branch's target was cut to its open span.
  const out = buildAnnual(y, { annualTarget, fullYearTarget, openedIso: null }, ytd, projected, todayIso, n);
  if (out) out.prorated = anyProrated;
  return out;
}

/** Company-wide annual projection — every branch that has a target. */
export function companyAnnualProjection(todayIso: string): AnnualProjection | null {
  return annualProjectionForBranches(branchIdsWithTarget(), todayIso);
}

// ── Company overview (owner 2026-09-21) ──────────────────────────────────────
// Cross-branch roll-up for the ANALYTICA company page: each branch's month-to-
// date sales over ONE shared same-period window (day 1..throughDay), summed to a
// company total and compared to the previous month's identical window; plus the
// company monthly-target progress and the full-year projection roll-up.

export type CompanyBranchRow = {
  branchId: number; branchName: string;
  mtdNett: number; prevSameNett: number | null; momPct: number | null;
  lastYearNett: number | null; lastYearPct: number | null;   // same month last year, same 1..throughDay window
  revshareIncome: number;    // ส่วนแบ่งยอดขาย (RevShare) settled this month, already IN mtdNett
  bills: number; pax: number;
  todayNett: number | null;
  monthTarget: number | null; pctOfTarget: number | null; // MTD ÷ full-month target
};
export type CompanyOverview = {
  year: number; month: number; throughDay: number; isCurrentMonth: boolean; branchCount: number;
  total: { mtdNett: number; prevSameNett: number | null; momPct: number | null; lastYearNett: number | null; lastYearPct: number | null; bills: number; pax: number; todayNett: number | null };
  revshareIncome: number;    // company-wide ส่วนแบ่งยอดขาย added into total.mtdNett this month
  target: TargetProgress | null; targetedBranchCount: number;
  annual: AnnualProjection | null;
  branches: CompanyBranchRow[];
};

/** ส่วนแบ่งยอดขาย (RevShare) income routed to a branch for a settle-month: the
 *  settled GP share the shop invoices the partner (billed GP + output VAT), for
 *  settlements marked PAID (owner 2026-09-23: นับเมื่อจ่ายแล้ว — matches when
 *  ACCOUNTA books the income). Not in the POS Excel; transferred at month-end.
 *  Naturally 0 for the current month until it is paid. income_branch_id overrides
 *  the partner's home branch when set. */
export function revshareIncomeForBranch(branchId: number, year: number, month: number): number {
  const r = getDb().prepare(`
    SELECT COALESCE(SUM(s.billed_gp + s.vat_amount), 0) AS income
    FROM revshare_settlements s
    JOIN revshare_partners p ON p.id = s.partner_id
    WHERE s.settle_year = ? AND s.settle_month = ?
      AND s.status = 'paid'
      AND COALESCE(p.income_branch_id, p.branch_id) = ?
  `).get(year, month, branchId) as { income: number } | undefined;
  return round2(r?.income ?? 0);
}

/** Settled RevShare income routed to a branch for months 1..throughMonth of a
 *  year — the YTD figure, in one query (paid settlements only). */
export function revshareYtdForBranch(branchId: number, year: number, throughMonth: number): number {
  const r = getDb().prepare(`
    SELECT COALESCE(SUM(s.billed_gp + s.vat_amount), 0) AS income
    FROM revshare_settlements s
    JOIN revshare_partners p ON p.id = s.partner_id
    WHERE s.settle_year = ? AND s.settle_month <= ? AND s.status = 'paid'
      AND COALESCE(p.income_branch_id, p.branch_id) = ?
  `).get(year, throughMonth, branchId) as { income: number } | undefined;
  return round2(r?.income ?? 0);
}

/** Add a settled RevShare lump FLAT onto a monthly target's MTD + projection (a
 *  month-end amount is never run-rate-annualized). % of target includes it. */
export function applyRevshareToTarget(target: TargetProgress, rev: number): TargetProgress {
  if (!(rev > 0)) return target;
  const mtd = round2(target.mtdNett + rev);
  const projectedNett = round2(target.projectedNett + rev);
  return {
    ...target, mtdNett: mtd, projectedNett,
    pctOfTarget: round2((mtd / target.target) * 100),
    projectedPct: round2((projectedNett / target.target) * 100),
    onTrack: projectedNett >= target.target
  };
}

export function companyOverview(branchIds: number[], year: number, month: number, todayIso: string): CompanyOverview {
  const db = getDb();
  const mm = String(month).padStart(2, "0");
  const isCurrentMonth = todayIso.startsWith(`${year}-${mm}`);

  const brows = orderedBranches(branchIds);
  const ids = brows.map((b) => b.id);

  // Window: current month → through today; a past month → through the latest day
  // ANY branch imported (matches monthComparison's maxImported so the per-branch
  // page and this page agree, and the prev-month baseline uses the same window).
  let throughDay: number;
  if (isCurrentMonth) throughDay = Number(todayIso.slice(8, 10));
  else if (!ids.length) throughDay = 0;
  else {
    const r = db.prepare(
      `SELECT MAX(sale_date) AS d FROM salesa_daily WHERE has_sales = 1 AND substr(sale_date,1,7) = ? AND branch_id IN (${ids.map(() => "?").join(",")})`
    ).get(`${year}-${mm}`, ...ids) as { d: string | null } | undefined;
    const posDay = r?.d ? Number(r.d.slice(8, 10)) : 0;
    // A clinic-only company has no salesa_daily, so reach the window to the last
    // clinic bill too (owner 2026-09-27).
    throughDay = Math.max(posDay, clinicaMaxBillDayInMonth(ids, year, month));
  }
  const pm = month === 1 ? 12 : month - 1;
  const pmY = month === 1 ? year - 1 : year;

  const rows: CompanyBranchRow[] = [];
  let tMtd = 0, tBills = 0, tPax = 0, tToday = 0, anyToday = false, tRev = 0;
  // Same-store compare: only branches with data in BOTH windows count toward the
  // company MoM %, so a newly-opened branch doesn't inflate the trend.
  let cmpCur = 0, cmpPrev = 0, anyCmp = false;
  // Same-store YoY (owner 2026-09-27: เทียบปีก่อน) — same month last year, same window.
  let cmpLyCur = 0, cmpLyPrev = 0, anyLy = false;
  // Targeted-branch MTD is tracked POS vs revshare separately: the revshare lump
  // is added FLAT to the projection (not run-rate-annualized by targetProgress).
  let tTargetSum = 0, tMtdTargetedPos = 0, tRevTargeted = 0, targetedCount = 0;
  // A clinic branch's revenue lives in clinica_bills, so fold it in ADDITIVELY to
  // POS (owner 2026-09-27: the clinic must show up in ภาพรวมบริษัท, not ฿0). A pure
  // restaurant has clinic 0, a pure clinic has POS 0, and a hypothetical hybrid
  // keeps both — no all-or-nothing branch classifier.
  const clinicAggMtd = (branchId: number, yy: number, mmn: number): MtdAgg | null => {
    if (throughDay < 1) return null;
    const last = Math.min(throughDay, daysInMonth(yy, mmn));
    const mms = String(mmn).padStart(2, "0");
    const a = clinicaRangeAgg(branchId, `${yy}-${mms}-01`, `${yy}-${mms}-${String(last).padStart(2, "0")}`);
    return a.bills > 0 ? { nett: a.nett, bills: a.bills, pax: a.pax, discount: 0, days: a.days } : null;
  };
  const mergeMtd = (p: MtdAgg | null, c: MtdAgg | null): MtdAgg | null => {
    if (!p && !c) return null;
    return {
      nett: round2((p?.nett ?? 0) + (c?.nett ?? 0)), bills: (p?.bills ?? 0) + (c?.bills ?? 0),
      pax: (p?.pax ?? 0) + (c?.pax ?? 0), discount: round2((p?.discount ?? 0) + (c?.discount ?? 0)),
      days: Math.max(p?.days ?? 0, c?.days ?? 0),
    };
  };
  for (const b of brows) {
    const cur = throughDay > 0 ? mergeMtd(aggMtd(b.id, year, month, throughDay), clinicAggMtd(b.id, year, month)) : null;
    const prev = throughDay > 0 ? mergeMtd(aggMtd(b.id, pmY, pm, throughDay), clinicAggMtd(b.id, pmY, pm)) : null;
    const ly = throughDay > 0 ? mergeMtd(aggMtd(b.id, year - 1, month, throughDay), clinicAggMtd(b.id, year - 1, month)) : null;
    const posNett = cur?.nett ?? 0;
    // ส่วนแบ่งยอดขาย (RevShare) settled this month — added into the displayed nett,
    // target and totals. Kept OUT of the same-period MoM % (below), which stays a
    // pure POS day-window comparison (a month-end lump has no day window).
    const revshareIncome = revshareIncomeForBranch(b.id, year, month);
    const mtdNett = round2(posNett + revshareIncome);
    const prevSameNett = prev?.nett ?? null;
    const lastYearNett = ly?.nett ?? null;
    const bills = cur?.bills ?? 0;
    const pax = cur?.pax ?? 0;
    const todayNett = isCurrentMonth
      ? round2(listRange(b.id, todayIso, todayIso).filter((d) => d.has_sales).reduce((s, d) => s + d.nett, 0)
               + clinicaRangeAgg(b.id, todayIso, todayIso).nett)
      : null;
    const monthTarget = getMonthlyTargetFor(b.id, year, month);
    const pctOfTarget = monthTarget && monthTarget > 0 ? round2((mtdNett / monthTarget) * 100) : null;
    rows.push({ branchId: b.id, branchName: b.name, mtdNett, prevSameNett, momPct: relPct(posNett, prevSameNett), lastYearNett, lastYearPct: relPct(posNett, lastYearNett), revshareIncome, bills, pax, todayNett, monthTarget, pctOfTarget });
    tMtd += mtdNett; tBills += bills; tPax += pax; tRev += revshareIncome;
    if (cur && prev) { cmpCur += cur.nett; cmpPrev += prev.nett; anyCmp = true; }
    if (cur && ly) { cmpLyCur += cur.nett; cmpLyPrev += ly.nett; anyLy = true; }
    if (todayNett != null) { tToday += todayNett; anyToday = true; }
    if (monthTarget && monthTarget > 0) { tTargetSum += monthTarget; tMtdTargetedPos += posNett; tRevTargeted += revshareIncome; targetedCount++; }
  }

  const total = {
    mtdNett: round2(tMtd),
    prevSameNett: anyCmp ? round2(cmpPrev) : null,   // comparable (same-store) prev
    momPct: anyCmp ? relPct(cmpCur, cmpPrev) : null, // comparable current vs prev
    lastYearNett: anyLy ? round2(cmpLyPrev) : null,  // comparable same month last year
    lastYearPct: anyLy ? relPct(cmpLyCur, cmpLyPrev) : null,
    bills: tBills, pax: tPax,
    todayNett: isCurrentMonth ? round2(anyToday ? tToday : 0) : null
  };
  // Project POS on its day-window, then add the settled revshare lump flat (a
  // month-end amount must not be run-rate-annualized). % of target includes it.
  let target = tTargetSum > 0 ? targetProgress(tTargetSum, tMtdTargetedPos, throughDay, year, month) : null;
  if (target) target = applyRevshareToTarget(target, tRevTargeted);
  // Annual roll-up only makes sense for the current year (it's a YTD + run-rate
  // projection). Browsing a past year → no annual card, not stale current-year.
  const annual = year === Number(todayIso.slice(0, 4)) ? annualProjectionForBranches(ids, todayIso) : null;
  return { year, month, throughDay, isCurrentMonth, branchCount: brows.length, total, revshareIncome: round2(tRev), target, targetedBranchCount: targetedCount, annual, branches: rows };
}

// Ordered company branches (id + name), sorted by display order then name.
function orderedBranches(branchIds: number[]): Array<{ id: number; name: string }> {
  if (!branchIds.length) return [];
  return (getDb().prepare(
    `SELECT id, name, display_order AS ord FROM branches WHERE id IN (${branchIds.map(() => "?").join(",")})`
  ).all(...branchIds) as Array<{ id: number; name: string; ord: number }>)
    .sort((a, b) => (a.ord - b.ord) || a.name.localeCompare(b.name, "th"))
    .map((b) => ({ id: b.id, name: b.name }));
}

// ── Company weekly same-period compare (owner 2026-09-21) ────────────────────
// This ISO week (Mon..today) vs the previous week's identical day-window, summed
// across the company, with a same-store % (only branches with data both weeks).
export type CompanyWeekRow = { branchId: number; branchName: string; nett: number; prevNett: number | null; wowPct: number | null };
export type CompanyWeekCompare = {
  weekStart: string; throughIso: string; dayCount: number;
  total: { nett: number; prevNett: number | null; wowPct: number | null; bills: number; pax: number };
  branches: CompanyWeekRow[];
};
export function companyWeekCompare(branchIds: number[], todayIso: string): CompanyWeekCompare {
  const db = getDb();
  const weekStart = mondayOf(todayIso);
  const weekEnd = addDaysIso(weekStart, 6);
  const throughIso = todayIso < weekEnd ? todayIso : weekEnd;   // partial current week → through today
  const dayCount = Math.round((Date.parse(`${throughIso}T00:00:00Z`) - Date.parse(`${weekStart}T00:00:00Z`)) / 86_400_000) + 1;
  const prevStart = addDaysIso(weekStart, -7);
  const prevThrough = addDaysIso(throughIso, -7);
  const aggStmt = db.prepare(
    "SELECT SUM(nett) AS nett, SUM(bill_count) AS bills, SUM(pax) AS pax FROM salesa_daily WHERE branch_id = ? AND has_sales = 1 AND sale_date BETWEEN ? AND ?"
  );
  const rangeAgg = (bid: number, s: string, e: string): { nett: number; bills: number; pax: number } | null => {
    // POS + clinic, added (owner 2026-09-27) — a clinic has no salesa_daily, a
    // restaurant has no clinica_bills, a hybrid keeps both.
    const r = aggStmt.get(bid, s, e) as { nett: number | null; bills: number | null; pax: number | null };
    const cli = clinicaRangeAgg(bid, s, e);
    if (r.nett == null && cli.bills === 0) return null;
    return { nett: round2((r.nett ?? 0) + cli.nett), bills: (r.bills ?? 0) + cli.bills, pax: (r.pax ?? 0) + cli.pax };
  };
  const rows: CompanyWeekRow[] = [];
  let tNett = 0, tBills = 0, tPax = 0, cmpCur = 0, cmpPrev = 0, anyCmp = false;
  for (const b of orderedBranches(branchIds)) {
    const cur = rangeAgg(b.id, weekStart, throughIso);
    const prev = rangeAgg(b.id, prevStart, prevThrough);
    const nett = cur?.nett ?? 0;
    const prevNett = prev?.nett ?? null;
    // Skip branches with no sales in either week (never-imported / decommissioned).
    if (nett <= 0 && prevNett == null) continue;
    rows.push({ branchId: b.id, branchName: b.name, nett, prevNett, wowPct: relPct(nett, prevNett) });
    tNett += nett; tBills += cur?.bills ?? 0; tPax += cur?.pax ?? 0;
    if (cur && prev) { cmpCur += cur.nett; cmpPrev += prev.nett; anyCmp = true; }
  }
  return {
    weekStart, throughIso, dayCount,
    total: { nett: round2(tNett), prevNett: anyCmp ? round2(cmpPrev) : null, wowPct: anyCmp ? relPct(cmpCur, cmpPrev) : null, bills: tBills, pax: tPax },
    branches: rows
  };
}

// ── Company top menu / categories (owner 2026-09-21) ─────────────────────────
// Best-selling items and categories over [start, end], summed across every
// company branch. Merge key is the EXACT item/category name as menuRange returns
// it per branch (after that branch's own alias folding) — branches that spell the
// same dish differently stay separate. branchCount = how many branches sold it.
export type CompanyMenuRank = { name: string; nett: number; branchCount: number };
export type NamedNett = { name: string; nett: number };
export type CompanyBranchMenu = { branchId: number; branchName: string; items: NamedNett[]; categories: NamedNett[] };
export type CompanyTopMenu = { start: string; end: string; items: CompanyMenuRank[]; categories: CompanyMenuRank[]; byBranch: CompanyBranchMenu[] };
export function companyTopMenu(branchIds: number[], start: string, end: string, topN = 8): CompanyTopMenu {
  const agg = (kind: "item" | "category"): CompanyMenuRank[] => {
    const m = new Map<string, { nett: number; branches: Set<number> }>();
    for (const id of branchIds) {
      for (const r of menuRange(id, start, end, kind)) {
        if (r.nett <= 0) continue;
        const e = m.get(r.name) ?? { nett: 0, branches: new Set<number>() };
        e.nett += r.nett; e.branches.add(id); m.set(r.name, e);
      }
    }
    return [...m.entries()]
      .map(([name, v]) => ({ name, nett: round2(v.nett), branchCount: v.branches.size }))
      .sort((a, b) => (b.nett - a.nett) || a.name.localeCompare(b.name, "th"))  // stable tie-break
      .slice(0, topN);
  };
  // Per-branch top lists (owner 2026-09-27: "เมนูขายดีรวมสาขา แยกเถอะ … แยกเลเบล").
  // Two different restaurants' menus can't be read as one merged ranking, so each
  // branch gets its own labelled list.
  const branchTop = (id: number, kind: "item" | "category"): NamedNett[] =>
    menuRange(id, start, end, kind).filter((r) => r.nett > 0)
      .map((r) => ({ name: r.name, nett: round2(r.nett) }))
      .sort((a, b) => (b.nett - a.nett) || a.name.localeCompare(b.name, "th"))
      .slice(0, topN);
  const byBranch: CompanyBranchMenu[] = orderedBranches(branchIds)
    .map((b) => ({ branchId: b.id, branchName: b.name, items: branchTop(b.id, "item"), categories: branchTop(b.id, "category") }))
    .filter((b) => b.items.length > 0 || b.categories.length > 0);
  return { start, end, items: agg("item"), categories: agg("category"), byBranch };
}

// ── A · weekday performance, D · discount insight, E · channel mix ──────────

export type WeekdayStat = { dow: number; label: string; avgNett: number; days: number; avgBills: number };

/** Average sales per weekday over a trailing window (default 8 weeks) ending at
 *  `refIso` (owner A: หาว่าวันไหนขายดี/ร้าง). */
export function weekdayStats(branchId: number, refIso: string, lookbackDays = 56): WeekdayStat[] {
  const rows = listRange(branchId, addDaysIso(refIso, -lookbackDays + 1), refIso).filter((d) => d.has_sales);
  const buckets = new Map<number, { nett: number; bills: number; n: number }>();
  for (const d of rows) {
    const dow = new Date(`${d.sale_date}T00:00:00Z`).getUTCDay();
    const b = buckets.get(dow) ?? { nett: 0, bills: 0, n: 0 };
    b.nett += d.nett; b.bills += d.bill_count; b.n += 1;
    buckets.set(dow, b);
  }
  // Mon-first ordering (1..6,0).
  const order = [1, 2, 3, 4, 5, 6, 0];
  return order.map((dow) => {
    const b = buckets.get(dow);
    return {
      dow, label: TH_WEEKDAYS[dow],
      avgNett: b && b.n ? round2(b.nett / b.n) : 0,
      days: b?.n ?? 0,
      avgBills: b && b.n ? Math.round(b.bills / b.n) : 0
    };
  });
}

export type DiscountInsight = {
  avgDiscountPct: number | null;   // month avg |discount|/gross
  totalDiscount: number;
  highDiscAvgNett: number | null;  // avg nett on above-median-discount days
  lowDiscAvgNett: number | null;   // avg nett on at-or-below-median days
  days: number;
};

// ── Range helpers (owner 2026-09-18): the same insights over a month OR an ISO
// week. Public month wrappers stay; a range core does the work so the dashboard
// can toggle สัปดาห์/เดือน. ────────────────────────────────────────────────────
function monthRange(year: number, month: number): [string, string] {
  const mm = String(month).padStart(2, "0");
  return [`${year}-${mm}-01`, `${year}-${mm}-${String(daysInMonth(year, month)).padStart(2, "0")}`];
}
function prevMonthRange(year: number, month: number): [string, string] {
  const pm = month === 1 ? 12 : month - 1;
  const pmY = month === 1 ? year - 1 : year;
  return monthRange(pmY, pm);
}
function salesRows(branchId: number, start: string, end: string): DailyRow[] {
  return listRange(branchId, start, end).filter((d) => d.has_sales);
}

/** Discount ROI signal (owner D): does heavier discounting move sales? Split
 *  days by median discount% and compare average nett. */
function rangeDiscountInsight(branchId: number, start: string, end: string): DiscountInsight {
  const rows = salesRows(branchId, start, end).filter((d) => d.gross > 0);
  if (!rows.length) return { avgDiscountPct: null, totalDiscount: 0, highDiscAvgNett: null, lowDiscAvgNett: null, days: 0 };
  const withPct = rows.map((d) => ({ nett: d.nett, dpct: Math.abs(d.discount) / d.gross }));
  const totalDiscount = round2(rows.reduce((s, d) => s + Math.abs(d.discount), 0));
  const avgDiscountPct = round2((withPct.reduce((s, d) => s + d.dpct, 0) / withPct.length) * 100);
  const sorted = [...withPct].sort((a, b) => a.dpct - b.dpct);
  const median = sorted[Math.floor(sorted.length / 2)].dpct;
  const high = withPct.filter((d) => d.dpct > median);
  const low = withPct.filter((d) => d.dpct <= median);
  const avg = (arr: { nett: number }[]) => (arr.length ? round2(arr.reduce((s, d) => s + d.nett, 0) / arr.length) : null);
  return { avgDiscountPct, totalDiscount, highDiscAvgNett: avg(high), lowDiscAvgNett: avg(low), days: rows.length };
}
export function discountInsight(branchId: number, year: number, month: number): DiscountInsight {
  const [s, e] = monthRange(year, month);
  return rangeDiscountInsight(branchId, s, e);
}

export type ChannelSlice = { name: string; sales: number; qty: number; pct: number; avgTicket: number | null };
export type ChannelMix = { types: ChannelSlice[]; payments: ChannelSlice[]; sources: ChannelSlice[] };

/** Aggregate order types / payment methods / sources over a range, with each
 *  slice's share of the total (owner E). */
function rangeChannelMix(branchId: number, start: string, end: string): ChannelMix {
  const rows = salesRows(branchId, start, end);
  const acc = (pick: (d: DailyRow) => Array<{ name: string; sales: number; qty: number }>): ChannelSlice[] => {
    const map = new Map<string, { sales: number; qty: number }>();
    for (const d of rows) for (const e of pick(d)) {
      const m = map.get(e.name) ?? { sales: 0, qty: 0 };
      m.sales += e.sales; m.qty += e.qty; map.set(e.name, m);
    }
    const total = [...map.values()].reduce((s, m) => s + m.sales, 0);
    return [...map.entries()]
      .map(([name, m]) => ({ name, sales: round2(m.sales), qty: m.qty, pct: total > 0 ? round2((m.sales / total) * 100) : 0, avgTicket: m.qty > 0 ? round2(m.sales / m.qty) : null }))
      .sort((a, b) => b.sales - a.sales);
  };
  return {
    types: acc((d) => d.types.map((t) => ({ name: t.name, sales: t.sales, qty: t.qty }))),
    payments: acc((d) => d.payments.map((p) => ({ name: p.name, sales: p.total, qty: p.qty }))),
    sources: acc((d) => d.sources.map((s) => ({ name: s.name, sales: s.sales, qty: s.qty })))
  };
}
export function monthChannelMix(branchId: number, year: number, month: number): ChannelMix {
  const [s, e] = monthRange(year, month);
  return rangeChannelMix(branchId, s, e);
}

// ── Deeper marketing insights (owner 2026-09-18: เอาหมดเลย) ──────────────────

// #1 Menu engineering — classify menus by revenue (high/low vs median) × momentum
// (rising/falling vs the previous period). Star / Plowhorse / Puzzle / Dog.
// units = จำนวนจานที่ขาย (owner 2026-09-19), joined from receipt data by name;
// null when there's no receipt match (the revenue-only overview file has no unit
// count). Shown alongside nett.
export type MenuClass = { name: string; nett: number; units: number | null; deltaPct: number | null; isNew: boolean };
export type MenuEngineering = {
  stars: MenuClass[];        // high revenue + rising
  plowhorses: MenuClass[];   // high revenue + flat/falling
  puzzles: MenuClass[];      // low revenue + rising
  dogs: MenuClass[];         // low revenue + falling
  medianNett: number;
};
function rangeMenuEngineering(branchId: number, start: string, end: string, prevStart: string, prevEnd: string, topN = 6): MenuEngineering {
  const items = menuRange(branchId, start, end, "item");
  const prev = new Map(menuRange(branchId, prevStart, prevEnd, "item").map((m) => [m.name, m.nett]));
  if (!items.length) return { stars: [], plowhorses: [], puzzles: [], dogs: [], medianNett: 0 };
  // จำนวนจาน per menu from receipt data (by name). Null when no receipt match.
  const unitsByName = new Map(itemUnitsRange(branchId, start, end).map((u) => [u.name, u.units]));
  const sorted = [...items].map((m) => m.nett).sort((a, b) => a - b);
  const medianNett = sorted[Math.floor(sorted.length / 2)];
  const classed: MenuClass[] = items.map((m) => {
    const isNew = !prev.has(m.name);
    return { name: m.name, nett: m.nett, units: unitsByName.get(m.name) ?? null, isNew, deltaPct: isNew ? null : relPct(m.nett, prev.get(m.name) ?? 0) };
  });
  const rising = (c: MenuClass) => c.isNew || (c.deltaPct ?? 0) > 0;
  const high = (c: MenuClass) => c.nett >= medianNett;
  const pick = (pred: (c: MenuClass) => boolean) => classed.filter(pred).sort((a, b) => b.nett - a.nett).slice(0, topN);
  return {
    stars: pick((c) => high(c) && rising(c)),
    plowhorses: pick((c) => high(c) && !rising(c)),
    puzzles: pick((c) => !high(c) && rising(c)),
    dogs: pick((c) => !high(c) && !rising(c)),
    medianNett: round2(medianNett)
  };
}
export function menuEngineering(branchId: number, year: number, month: number, topN = 6): MenuEngineering {
  const [s, e] = monthRange(year, month);
  const [ps, pe] = prevMonthRange(year, month);
  return rangeMenuEngineering(branchId, s, e, ps, pe, topN);
}

// #2 Beverage / dessert attach — classify categories by name (auto; adjustable).
const BEV_RE = /wine|beer|เบียร์|soft\s*drink|ซอฟ|ดริ่ง|drink|coffee|กาแฟ|matcha|มัจฉะ|tea|ชา|juice|น้ำผลไม้|soda|โซดา|น้ำอัดลม|refreshing|tropical|non-coffee|mocktail|cocktail|เครื่องดื่ม|beverage|smoothie|latte|americano|espresso/i;
const DESSERT_RE = /cake|เค้ก|dessert|ของหวาน|ice\s*cream|ไอศ|shaved\s*ice|น้ำแข็งไส|pie|พาย|cheese\s*cake|บิงซู|โมจิ|pudding|บราวนี|brownie/i;
export type BeverageMix = {
  total: number;
  beverageNett: number; beveragePct: number;
  dessertNett: number; dessertPct: number;
  foodNett: number; foodPct: number;
  bevToFoodPct: number | null;   // beverage as % of food (attach signal)
};
function rangeBeverageMix(branchId: number, start: string, end: string): BeverageMix {
  const cats = menuRange(branchId, start, end, "category");
  let bev = 0, dessert = 0, food = 0;
  for (const c of cats) {
    if (BEV_RE.test(c.name)) bev += c.nett;
    else if (DESSERT_RE.test(c.name)) dessert += c.nett;
    else food += c.nett;
  }
  const total = round2(bev + dessert + food);
  const p = (x: number) => (total > 0 ? round2((x / total) * 100) : 0);
  return {
    total,
    beverageNett: round2(bev), beveragePct: p(bev),
    dessertNett: round2(dessert), dessertPct: p(dessert),
    foodNett: round2(food), foodPct: p(food),
    bevToFoodPct: food > 0 ? round2((bev / food) * 100) : null
  };
}
export function beverageMix(branchId: number, year: number, month: number): BeverageMix {
  const [s, e] = monthRange(year, month);
  return rangeBeverageMix(branchId, s, e);
}

// #7 Revenue concentration (80/20) over the range's menus.
export type MenuConcentration = { itemCount: number; total: number; top5Pct: number | null; countFor80: number };
function rangeMenuConcentration(branchId: number, start: string, end: string): MenuConcentration {
  const items = menuRange(branchId, start, end, "item"); // already sorted desc
  const total = round2(items.reduce((s, m) => s + m.nett, 0));
  if (!items.length || total <= 0) return { itemCount: items.length, total, top5Pct: null, countFor80: 0 };
  const top5 = items.slice(0, 5).reduce((s, m) => s + m.nett, 0);
  let cum = 0, countFor80 = 0;
  for (const m of items) { cum += m.nett; countFor80++; if (cum / total >= 0.8) break; }
  return { itemCount: items.length, total, top5Pct: round2((top5 / total) * 100), countFor80 };
}
export function menuConcentration(branchId: number, year: number, month: number): MenuConcentration {
  const [s, e] = monthRange(year, month);
  return rangeMenuConcentration(branchId, s, e);
}

// #3 Guest metrics — party size (heads/bill) + spend per head, vs prev period.
export type GuestMetrics = {
  avgPartySize: number | null; avgSpendPerHead: number | null;
  prevPartySize: number | null; partyMomPct: number | null;
  prevSpendPerHead: number | null; spendMomPct: number | null;
};
/** Sales totals of a branch over a range (days with sales only) — shared by the branch comparison (owner 2026-12-07). */
export type RangeSalesTotals = { nett: number; gross: number; bills: number; pax: number; days: number };
export function rangeSalesTotals(branchId: number, start: string, end: string): RangeSalesTotals {
  const rows = salesRows(branchId, start, end);
  return {
    nett: round2(rows.reduce((s, d) => s + d.nett, 0)), gross: round2(rows.reduce((s, d) => s + d.gross, 0)),
    bills: rows.reduce((s, d) => s + d.bill_count, 0), pax: rows.reduce((s, d) => s + d.pax, 0), days: rows.length
  };
}
function rangeTotals(branchId: number, start: string, end: string): { nett: number; bills: number; pax: number; days: number } {
  const rows = salesRows(branchId, start, end);
  return { nett: rows.reduce((s, d) => s + d.nett, 0), bills: rows.reduce((s, d) => s + d.bill_count, 0), pax: rows.reduce((s, d) => s + d.pax, 0), days: rows.length };
}
function rangeGuestMetrics(branchId: number, start: string, end: string, prevStart: string, prevEnd: string): GuestMetrics {
  const t = rangeTotals(branchId, start, end);
  const p = rangeTotals(branchId, prevStart, prevEnd);
  const party = t.bills > 0 ? round2(t.pax / t.bills) : null;
  const spend = t.pax > 0 ? round2(t.nett / t.pax) : null;
  const prevParty = p.bills > 0 ? round2(p.pax / p.bills) : null;
  const prevSpend = p.pax > 0 ? round2(p.nett / p.pax) : null;
  return {
    avgPartySize: party, avgSpendPerHead: spend,
    prevPartySize: prevParty, partyMomPct: relPct(party ?? 0, prevParty),
    prevSpendPerHead: prevSpend, spendMomPct: relPct(spend ?? 0, prevSpend)
  };
}
export function guestMetrics(branchId: number, year: number, month: number): GuestMetrics {
  const [s, e] = monthRange(year, month);
  const [ps, pe] = prevMonthRange(year, month);
  return rangeGuestMetrics(branchId, s, e, ps, pe);
}

// #5 Payday / weekend effect within the range.
export type RhythmInsight = {
  paydayAvgNett: number | null; otherAvgNett: number | null; paydayLiftPct: number | null; paydayDays: number;
  weekendAvgNett: number | null; weekdayAvgNett: number | null; weekendLiftPct: number | null;
};
function rangeRhythm(branchId: number, start: string, end: string): RhythmInsight {
  const rows = salesRows(branchId, start, end);
  const avg = (arr: DailyRow[]) => (arr.length ? round2(arr.reduce((s, d) => s + d.nett, 0) / arr.length) : null);
  const isPayday = (iso: string) => { const dd = Number(iso.slice(8, 10)); return dd === 15 || dd === 16 || dd >= 25; };
  const isWeekend = (iso: string) => { const w = new Date(`${iso}T00:00:00Z`).getUTCDay(); return w === 0 || w === 6; };
  const pay = rows.filter((d) => isPayday(d.sale_date));
  const other = rows.filter((d) => !isPayday(d.sale_date));
  const wknd = rows.filter((d) => isWeekend(d.sale_date));
  const wkdy = rows.filter((d) => !isWeekend(d.sale_date));
  const payAvg = avg(pay), otherAvg = avg(other), wkndAvg = avg(wknd), wkdyAvg = avg(wkdy);
  return {
    paydayAvgNett: payAvg, otherAvgNett: otherAvg, paydayLiftPct: relPct(payAvg ?? 0, otherAvg), paydayDays: pay.length,
    weekendAvgNett: wkndAvg, weekdayAvgNett: wkdyAvg, weekendLiftPct: relPct(wkndAvg ?? 0, wkdyAvg)
  };
}
export function rhythmInsight(branchId: number, year: number, month: number): RhythmInsight {
  const [s, e] = monthRange(year, month);
  return rangeRhythm(branchId, s, e);
}

// #6 Void / refund quality signal, with the prev period's void rate.
export type QualitySignal = {
  voidAmount: number; voidBillCount: number; refund: number;
  voidRatePct: number | null;      // void amount / gross
  voidBillRatePct: number | null;  // void bills / bills
  prevVoidRatePct: number | null;
  flag: boolean;                   // void rate above threshold
};
function rangeQualitySignal(branchId: number, start: string, end: string, prevStart: string, prevEnd: string): QualitySignal {
  const rows = salesRows(branchId, start, end);
  const sum = (get: (d: DailyRow) => number, arr: DailyRow[]) => arr.reduce((s, d) => s + get(d), 0);
  const gross = sum((d) => d.gross, rows);
  const bills = sum((d) => d.bill_count, rows);
  const voidAmount = round2(sum((d) => d.void_amount, rows));
  const voidRate = gross > 0 ? round2((voidAmount / gross) * 100) : null;
  const prevRows = salesRows(branchId, prevStart, prevEnd);
  const prevGross = sum((d) => d.gross, prevRows);
  const prevVoid = sum((d) => d.void_amount, prevRows);
  const prevVoidRate = prevGross > 0 ? round2((prevVoid / prevGross) * 100) : null;
  return {
    voidAmount, voidBillCount: sum((d) => d.void_bill_count, rows), refund: round2(sum((d) => d.refund, rows)),
    voidRatePct: voidRate,
    voidBillRatePct: bills > 0 ? round2((sum((d) => d.void_bill_count, rows) / bills) * 100) : null,
    prevVoidRatePct: prevVoidRate,
    flag: (voidRate ?? 0) > 2
  };
}
export function qualitySignal(branchId: number, year: number, month: number): QualitySignal {
  const [s, e] = monthRange(year, month);
  const [ps, pe] = prevMonthRange(year, month);
  return rangeQualitySignal(branchId, s, e, ps, pe);
}

// ── Receipt insights (owner 2026-09-18): peak hour + basket + units ─────────

export type HourStat = { hour: number; bills: number; nett: number };
export type ItemUnits = { name: string; units: number; bills: number };
export type BasketPair = { a: string; b: string; count: number };
export type ReceiptInsights = {
  hasData: boolean;
  hourly: HourStat[];        // hours present, ascending
  peakHour: number | null;
  topUnits: ItemUnits[];     // best-sellers by units sold (excl staff)
  bottomUnits: ItemUnits[];  // fewest units among items present
  basket: BasketPair[];      // menus most often bought together
};

function rangeReceiptInsights(branchId: number, start: string, end: string, topN = 8): ReceiptInsights {
  if (!hasReceiptData(branchId, start, end)) {
    return { hasData: false, hourly: [], peakHour: null, topUnits: [], bottomUnits: [], basket: [] };
  }
  const hourly = hourlyReceipts(branchId, start, end);
  const peak = hourly.reduce<HourStat | null>((p, h) => (p == null || h.nett > p.nett ? h : p), null);

  const units = itemUnitsRange(branchId, start, end);
  const topUnits = units.slice(0, topN);
  const bottomUnits = units.length > topN ? units.slice(-topN).reverse() : [];

  // Basket co-occurrence: count distinct-item pairs across non-staff bills.
  const pairCount = new Map<string, number>();
  for (const set of receiptItemSets(branchId, start, end)) {
    const names = [...new Set(set)].sort();
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
      const key = JSON.stringify([names[i], names[j]]);
      pairCount.set(key, (pairCount.get(key) ?? 0) + 1);
    }
  }
  const basket: BasketPair[] = [...pairCount.entries()]
    .map(([k, count]) => { const [a, b] = JSON.parse(k) as [string, string]; return { a, b, count }; })
    .filter((p) => p.count >= 2)
    .sort((x, y) => y.count - x.count)
    .slice(0, topN);

  return { hasData: true, hourly, peakHour: peak?.hour ?? null, topUnits, bottomUnits, basket };
}
export function receiptInsights(branchId: number, year: number, month: number, topN = 8): ReceiptInsights {
  const [s, e] = monthRange(year, month);
  return rangeReceiptInsights(branchId, s, e, topN);
}


// ── Best / worst days (owner 2026-10-01: "เราทำอะไรกับวันที่ขายดีที่สุด กับขายแย่สุด
// ได้บ้าง") ─────────────────────────────────────────────────────────────────────
// Rank the range's sales days, explain WHY each extreme day landed where it did
// (same-day-type baseline, bills vs ticket, channel, menu, discount, peak hour,
// holiday, team notes), then turn the pattern into actions: repeat the good days,
// fix the bad ones. Public holidays count as weekend days for the baseline
// (owner 2026-10-01) — customers behave like a weekend on them.

export type ExtremeDay = {
  date: string; dateLabel: string; weekdayTh: string;
  weekendLike: boolean;             // Sat/Sun or public holiday
  holiday: string | null;
  payday: boolean;                  // 15th/16th or 25th→end
  nett: number; bills: number; avgTicket: number | null;
  baselineNett: number | null;      // avg nett of same-type peers in the range (excl. this day)
  vsBaselinePct: number | null;
  billsVsBasePct: number | null;
  ticketVsBasePct: number | null;
  discountPct: number | null;
  peakHour: number | null;
  reasons: string[];                // the "why" lines, most telling first
  notes: string[];                  // team event notes that day
  drivers: ExtremeDrivers;          // the same findings, structured (feeds the actions)
};
export type ExtremeDrivers = {
  bills: boolean;                   // traffic moved the day
  ticket: boolean;                  // spend per bill moved the day
  channel: string | null;           // order type that over-indexed (best) / collapsed (worst)
  menu: string | null;              // dish that over-indexed (best) / core dish that under-sold (worst)
  discount: boolean;                // discount well above the range's usual level
};
export type DayExtremes = {
  days: number;                     // sales days in the range
  n: number;                        // how many per side
  best: ExtremeDay[];
  worst: ExtremeDay[];
  bestActions: string[];            // ทำซ้ำวันดี
  worstActions: string[];           // แก้วันแย่
};

const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;
const isPaydayIso = (iso: string) => { const dd = Number(iso.slice(8, 10)); return dd === 15 || dd === 16 || dd >= 25; };

/** Public holidays (date → Thai name) within [start, end]. */
function holidaysIn(start: string, end: string): Map<string, string> {
  const rows = getDb().prepare("SELECT date, name_th FROM public_holidays WHERE date BETWEEN ? AND ?")
    .all(start, end) as Array<{ date: string; name_th: string }>;
  return new Map(rows.map((r) => [r.date, r.name_th]));
}

function rangeDayExtremes(branchId: number, start: string, end: string, n = 3): DayExtremes {
  const rows = salesRows(branchId, start, end).filter((d) => d.nett > 0);
  const empty: DayExtremes = { days: rows.length, n: 0, best: [], worst: [], bestActions: [], worstActions: [] };
  if (rows.length < 2) return empty;
  const holidays = holidaysIn(start, end);
  const weekendLike = (iso: string) => isWeekendIso(iso) || holidays.has(iso);
  const take = Math.min(n, Math.floor(rows.length / 2));

  // Range-wide references the "why" lines compare against.
  const rangeNett = rows.reduce((s, d) => s + d.nett, 0);
  const typeShare = new Map<string, number>();       // order type → share of range sales
  for (const d of rows) for (const t of d.types) typeShare.set(t.name, (typeShare.get(t.name) ?? 0) + t.sales);
  const typeTotal = [...typeShare.values()].reduce((s, v) => s + v, 0);
  const rangeItems = menuRange(branchId, start, end, "item");
  const itemShare = new Map(rangeItems.map((m) => [m.name, rangeNett > 0 ? m.nett / rangeNett : 0]));
  const topItems = rangeItems.slice(0, 3).map((m) => m.name);
  const grossTotal = rows.reduce((s, d) => s + d.gross, 0);
  const rangeDiscPct = grossTotal > 0 ? (rows.reduce((s, d) => s + Math.abs(d.discount), 0) / grossTotal) * 100 : null;
  const rangePeak = hasReceiptData(branchId, start, end)
    ? hourlyReceipts(branchId, start, end).reduce<HourStat | null>((p, h) => (p == null || h.nett > p.nett ? h : p), null)?.hour ?? null
    : null;
  const notesByDate = eventNotesForRange(branchId, start, end, (iso) => iso);

  const describe = (d: DailyRow, side: "best" | "worst"): ExtremeDay => {
    const wk = weekendLike(d.sale_date);
    // Same-type peers (excl. this day); fall back to every other day when thin.
    let peers = rows.filter((x) => x.sale_date !== d.sale_date && weekendLike(x.sale_date) === wk);
    if (peers.length < 2) peers = rows.filter((x) => x.sale_date !== d.sale_date);
    const avg = (get: (x: DailyRow) => number) => (peers.length ? peers.reduce((s, x) => s + get(x), 0) / peers.length : null);
    const baseNett = avg((x) => x.nett);
    const baseBills = avg((x) => x.bill_count);
    const baseTicket = (() => { const b = peers.reduce((s, x) => s + x.bill_count, 0); return b > 0 ? peers.reduce((s, x) => s + x.nett, 0) / b : null; })();
    const ticket = d.bill_count > 0 ? d.nett / d.bill_count : null;
    const vsBase = relPct(d.nett, baseNett);
    const billsVs = relPct(d.bill_count, baseBills);
    const ticketVs = ticket != null ? relPct(ticket, baseTicket) : null;
    const discPct = pct(Math.abs(d.discount), d.gross);
    const peakHour = dayPeakHour(branchId, d.sale_date);
    const reasons: string[] = [];
    const up = side === "best";
    const drivers: ExtremeDrivers = { bills: false, ticket: false, channel: null, menu: null, discount: false };

    // 1) Traffic vs ticket — which one moved the day in the day's own direction.
    //    Only movers pointing the same way as the extreme qualify; of those, the
    //    larger one leads and the other is mentioned as a secondary effect.
    if (billsVs != null && ticketVs != null) {
      const billsOk = Math.abs(billsVs) >= 5 && (billsVs > 0) === up;
      const ticketOk = Math.abs(ticketVs) >= 5 && (ticketVs > 0) === up;
      const lead = billsOk && ticketOk ? (Math.abs(billsVs) >= Math.abs(ticketVs) ? "bills" : "ticket") : billsOk ? "bills" : ticketOk ? "ticket" : null;
      if (lead === "bills") {
        drivers.bills = true;
        reasons.push(`${up ? "ลูกค้ามากกว่าปกติ" : "ลูกค้าน้อยกว่าปกติ"} ${intPct(billsVs)} (${d.bill_count} บิล เทียบเฉลี่ย ${Math.round(baseBills ?? 0)})`);
        if (Math.abs(ticketVs) >= 10) reasons.push(`${ticketVs > 0 ? "ยอดต่อบิลก็สูงขึ้น" : "แต่ยอดต่อบิลต่ำลง"} ${intPct(ticketVs)}`);
      } else if (lead === "ticket") {
        drivers.ticket = true;
        reasons.push(`${up ? "ยอดต่อบิลสูงกว่าปกติ" : "ยอดต่อบิลต่ำกว่าปกติ"} ${intPct(ticketVs)} (฿${Math.round(ticket ?? 0).toLocaleString("th-TH")} เทียบ ฿${Math.round(baseTicket ?? 0).toLocaleString("th-TH")})`);
        if (Math.abs(billsVs) >= 10) reasons.push(`${billsVs > 0 ? "จำนวนบิลก็เพิ่ม" : "แต่จำนวนบิลลดลง"} ${intPct(billsVs)}`);
      }
    }
    // 2) Channel: on a best day the order type that over-indexed the most, on a
    //    worst day the one that collapsed the most (≥ 8 share points either way).
    //    Types the day didn't record at all count as 0% that day.
    if (typeTotal > 0 && d.types.length) {
      const dayTotal = d.types.reduce((s, t) => s + t.sales, 0);
      let pick: { name: string; day: number; usual: number } | null = null;
      for (const name of typeShare.keys()) {
        const t = d.types.find((x) => x.name === name);
        const dayPct = dayTotal > 0 && t ? (t.sales / dayTotal) * 100 : 0;
        const usual = ((typeShare.get(name) ?? 0) / typeTotal) * 100;
        const dev = dayPct - usual;
        if ((up ? dev : -dev) >= 8 && (!pick || Math.abs(dev) > Math.abs(pick.day - pick.usual))) pick = { name, day: dayPct, usual };
      }
      if (pick) {
        drivers.channel = pick.name;
        reasons.push(`ช่องทาง ${pick.name} ${up ? "มากกว่าปกติ" : "น้อยกว่าปกติ"}: ${Math.round(pick.day)}% ของยอด (ปกติ ${Math.round(pick.usual)}%)`);
      }
    }
    // 3) Menu: a dish that over-indexed (best) or a core dish that under-sold (worst).
    const menu = getMenu(branchId, d.sale_date).items;
    if (menu.length && d.nett > 0) {
      if (up) {
        const hit = menu.map((m) => ({ name: m.name, ratio: (itemShare.get(m.name) ?? 0) > 0 ? (m.nett / d.nett) / (itemShare.get(m.name) ?? 1) : 0, nett: m.nett }))
          .filter((m) => m.ratio >= 1.5 && m.nett >= d.nett * 0.08).sort((a, b) => b.ratio - a.ratio)[0];
        if (hit) { drivers.menu = hit.name; reasons.push(`เมนู "${hit.name}" ขายได้ ${hit.ratio.toFixed(1)} เท่าของสัดส่วนปกติ`); }
      } else {
        const dayByName = new Map(menu.map((m) => [m.name, m.nett]));
        const miss = topItems.map((name) => ({ name, ratio: (itemShare.get(name) ?? 0) > 0 ? ((dayByName.get(name) ?? 0) / d.nett) / (itemShare.get(name) ?? 1) : 1 }))
          .filter((m) => m.ratio <= 0.6).sort((a, b) => a.ratio - b.ratio)[0];
        if (miss) { drivers.menu = miss.name; reasons.push(`เมนูหลัก "${miss.name}" ขายได้แค่ ${Math.round(miss.ratio * 100)}% ของสัดส่วนปกติ`); }
      }
    }
    // 4) Discount vs the range's usual level.
    if (discPct != null && rangeDiscPct != null && discPct - rangeDiscPct >= 5) {
      drivers.discount = true;
      reasons.push(`ส่วนลดสูง ${discPct.toFixed(0)}% ของยอดก่อนลด (ปกติ ${rangeDiscPct.toFixed(0)}%)${up ? " — ยอดมาพร้อมส่วนลด" : " — ลดแล้วยอดก็ไม่ขึ้น"}`);
    }
    // 5) Peak hour that day vs the range's usual peak.
    if (peakHour != null) {
      reasons.push(rangePeak != null && rangePeak !== peakHour ? `พีค ${hh(peakHour)} (ปกติ ${hh(rangePeak)})` : `พีค ${hh(peakHour)}`);
    }
    // 6) Calendar context.
    const holiday = holidays.get(d.sale_date) ?? null;
    if (holiday) reasons.push(`วันหยุด: ${holiday}`);
    else if (wk) reasons.push("วันหยุดสุดสัปดาห์");
    if (isPaydayIso(d.sale_date)) reasons.push("ช่วงเงินเดือนออก");
    const notes = notesByDate.find((x) => x.date === d.sale_date)?.notes ?? [];

    return {
      date: d.sale_date, dateLabel: thaiDate(d.sale_date), weekdayTh: thaiWeekday(d.sale_date),
      weekendLike: wk, holiday, payday: isPaydayIso(d.sale_date),
      nett: round2(d.nett), bills: d.bill_count, avgTicket: ticket != null ? round2(ticket) : null,
      baselineNett: baseNett != null ? round2(baseNett) : null, vsBaselinePct: vsBase,
      billsVsBasePct: billsVs, ticketVsBasePct: ticketVs, discountPct: discPct, peakHour,
      reasons: reasons.slice(0, 5), notes, drivers
    };
  };

  const sorted = [...rows].sort((a, b) => b.nett - a.nett);
  const best = sorted.slice(0, take).map((d) => describe(d, "best"));
  const worst = sorted.slice(-take).reverse().map((d) => describe(d, "worst"));
  return { days: rows.length, n: take, best, worst, bestActions: extremeActions(best, "best"), worstActions: extremeActions(worst, "worst") };
}

const intPct = (p: number) => `${p > 0 ? "+" : ""}${Math.round(p)}%`;

/** Turn the extreme days' drivers into a short, concrete to-do list. Pure. */
function extremeActions(list: ExtremeDay[], side: "best" | "worst"): string[] {
  if (!list.length) return [];
  const out: string[] = [];
  const count = (pred: (d: ExtremeDay) => boolean) => list.filter(pred).length;
  // Shared weekday / day-type pattern across the extreme days.
  const byWeekday = new Map<string, number>();
  for (const d of list) byWeekday.set(d.weekdayTh, (byWeekday.get(d.weekdayTh) ?? 0) + 1);
  const repeatDay = [...byWeekday.entries()].find(([, c]) => c >= 2)?.[0] ?? null;
  const weekendDays = list.filter((d) => d.weekendLike);
  const bills = list.some((d) => d.drivers.bills);
  const ticket = list.some((d) => d.drivers.ticket);
  const channel = list.map((d) => d.drivers.channel).find((c) => c != null) ?? null;
  const menu = list.map((d) => d.drivers.menu).find((m) => m != null) ?? null;
  const discount = list.some((d) => d.drivers.discount);
  const holiday = count((d) => d.holiday != null) > 0;
  const noNotes = list.every((d) => d.notes.length === 0);

  if (side === "best") {
    if (repeatDay) out.push(`วัน${repeatDay}ขายดีซ้ำ → จัดกำลังคนและสต๊อกวัน${repeatDay}ให้เท่ากับวันที่ดีที่สุด (${list[0].bills} บิล)`);
    else if (weekendDays.length >= 2) {
      const lifts = weekendDays.map((d) => d.vsBaselinePct).filter((p): p is number => p != null);
      const avgLift = lifts.length ? Math.round(lifts.reduce((s, p) => s + p, 0) / lifts.length) : null;
      out.push(`วันหยุดคือวันทำเงิน → ล็อกกะเต็มและเตรียมของเผื่อ${avgLift != null && avgLift > 0 ? ` +${avgLift}%` : ""} ในวันหยุดทุกสัปดาห์`);
    }
    if (bills) out.push("ยอดมาจากจำนวนลูกค้า → ทำซ้ำสิ่งที่ดึงคนวันนั้น (โปร/อีเวนต์/โพสต์) และเปิดโต๊ะ/คิวให้รับได้เต็มที่");
    if (ticket) out.push("ยอดมาจากยอดต่อบิล → ทำเซ็ต/อัปเซลแบบวันนั้นให้เป็นมาตรฐานทุกวัน");
    if (channel) out.push(`ช่องทาง ${channel} ดันยอด → ลงโปรหรือยิงแอดช่องทางนี้เพิ่ม`);
    if (menu) out.push(`เมนู "${menu}" คือตัวดึง → ตั้งเป็นเมนูแนะนำ ถ่ายรูปใหม่ ใส่หน้าแรกของเมนู`);
    if (discount) out.push("ยอดดีมาพร้อมส่วนลดสูง → เช็คกำไรจริงก่อนทำโปรซ้ำ ลองลดส่วนลดลงครึ่งหนึ่งแล้วดูว่ายอดยังอยู่ไหม");
    if (holiday) out.push("วันหยุดทำยอด → ดูการ์ด \"วันสำคัญที่กำลังมาถึง\" แล้วเตรียมของและคนล่วงหน้า");
    if (noNotes) out.push("ยังไม่มีโน้ตทีมในวันที่ขายดี → บันทึกว่าวันนั้นทำอะไรไว้ ระบบจะใช้ทำนายวันแบบเดียวกัน");
  } else {
    if (repeatDay) out.push(`วัน${repeatDay}ยอดต่ำซ้ำ → ลดกะ/สลับวันหยุดพนักงานมาลงวัน${repeatDay} หรือจัดโปรเฉพาะวัน${repeatDay}`);
    if (bills) out.push("ลูกค้าน้อย → จัด Happy Hour ช่วงที่ร้าง ยิงแอดเจาะวันนั้น หรือแจ้งเตือนลูกค้าเก่าทาง LINE");
    if (ticket) out.push("ยอดต่อบิลต่ำ → ฝึกอัปเซลเครื่องดื่ม/ของหวาน และทำเซ็ตคู่หูจากเมนูที่มักสั่งคู่กัน");
    if (channel) out.push(`ช่องทาง ${channel} หายไป → เช็คว่าร้านเปิดในแอป ค่าส่ง และเวลารับออเดอร์ตรงหรือไม่`);
    if (menu) out.push(`เมนูหลัก "${menu}" ขายไม่ออก → เช็ควัตถุดิบหมด/ปิดเมนูในวันนั้น`);
    if (discount) out.push("ส่วนลดสูงแต่ยอดไม่ขึ้น → ทบทวนโปรนั้น เปลี่ยนเป็นของแถมหรือเซ็ตแทนการลดราคา");
    if (noNotes) out.push("ยังไม่มีโน้ตทีมในวันแย่ → บันทึกสาเหตุ (ฝนตก/ปิดถนน/ไฟดับ/พนักงานขาด) เพื่อแยกเหตุสุดวิสัยออกจากปัญหาร้าน");
    out.push("ใช้ \"แผนผลักดันยอดขาย\" ด้านล่างตั้งเป้าชดเชยในวันที่เหลือ");
  }
  return out.slice(0, 5);
}
export function dayExtremes(branchId: number, year: number, month: number, n = 3): DayExtremes {
  const [s, e] = monthRange(year, month);
  return rangeDayExtremes(branchId, s, e, n);
}

// ── Peak hours by day type (owner 2026-10-01: พีคไทม์ แยก weekday vs weekend) ──
// Hourly bills/nett from receipt data, split into weekdays and weekend-like days
// (Sat/Sun + public holidays), each AVERAGED PER DAY so five weekdays compare
// fairly with two weekend days. Peak = highest average nett.

export type DayTypeHour = { hour: number; bills: number; nett: number; avgBills: number; avgNett: number };
export type DayTypeHours = {
  days: number;                     // receipt days of this type in the range
  hourly: DayTypeHour[];            // hours present, ascending
  peakHour: number | null;
  avgBillsPerDay: number | null;
  avgNettPerDay: number | null;
};
export type HourlyDayType = {
  hasData: boolean;
  weekday: DayTypeHours;
  weekend: DayTypeHours;
  holidayDays: number;              // public holidays folded into the weekend side
  insight: string[];
};

function rangeHourlyByDayType(branchId: number, start: string, end: string): HourlyDayType {
  const blank = (): DayTypeHours => ({ days: 0, hourly: [], peakHour: null, avgBillsPerDay: null, avgNettPerDay: null });
  if (!hasReceiptData(branchId, start, end)) return { hasData: false, weekday: blank(), weekend: blank(), holidayDays: 0, insight: [] };
  const holidays = holidaysIn(start, end);
  const rows = hourlyReceiptsByDay(branchId, start, end);
  const build = (pick: (date: string) => boolean): DayTypeHours => {
    const mine = rows.filter((r) => pick(r.date));
    const days = new Set(mine.map((r) => r.date)).size;
    if (!days) return blank();
    const byHour = new Map<number, { bills: number; nett: number }>();
    for (const r of mine) { const c = byHour.get(r.hour) ?? { bills: 0, nett: 0 }; c.bills += r.bills; c.nett += r.nett; byHour.set(r.hour, c); }
    const hourly = [...byHour.entries()].sort((a, b) => a[0] - b[0])
      .map(([hour, c]) => ({ hour, bills: c.bills, nett: round2(c.nett), avgBills: round2(c.bills / days), avgNett: round2(c.nett / days) }));
    const peak = hourly.reduce<DayTypeHour | null>((p, h) => (p == null || h.avgNett > p.avgNett ? h : p), null);
    const totBills = hourly.reduce((s, h) => s + h.bills, 0);
    const totNett = hourly.reduce((s, h) => s + h.nett, 0);
    return { days, hourly, peakHour: peak?.hour ?? null, avgBillsPerDay: round2(totBills / days), avgNettPerDay: round2(totNett / days) };
  };
  const weekendLike = (iso: string) => isWeekendIso(iso) || holidays.has(iso);
  const weekday = build((d) => !weekendLike(d));
  const weekend = build(weekendLike);
  const holidayDays = new Set(rows.filter((r) => holidays.has(r.date)).map((r) => r.date)).size;

  const insight: string[] = [];
  const peakLine = (label: string, t: DayTypeHours) => {
    if (t.peakHour == null) return null;
    const h = t.hourly.find((x) => x.hour === t.peakHour)!;
    return `${label}พีค ${hh(t.peakHour)} (เฉลี่ย ${h.avgBills.toFixed(1)} บิลต่อชั่วโมง · ${t.days} วัน)`;
  };
  const a = peakLine("วันธรรมดา", weekday), b = peakLine("วันหยุด", weekend);
  if (a) insight.push(a);
  if (b) insight.push(b);
  if (weekday.peakHour != null && weekend.peakHour != null) {
    insight.push(weekday.peakHour === weekend.peakHour
      ? "พีคเวลาเดียวกันทั้งสองแบบ → จัดกะหลักเหมือนกัน ต่างกันแค่จำนวนคน"
      : `พีคคนละเวลา → วันธรรมดาเน้นช่วง ${hh(weekday.peakHour)} วันหยุดเน้นช่วง ${hh(weekend.peakHour)} จัดกะให้ต่างกัน`);
  }
  if (weekday.avgBillsPerDay != null && weekend.avgBillsPerDay != null && weekday.avgBillsPerDay > 0) {
    const lift = relPct(weekend.avgBillsPerDay, weekday.avgBillsPerDay);
    if (lift != null && Math.abs(lift) >= 10) insight.push(`วันหยุดมีบิลต่อวัน ${lift > 0 ? "มากกว่า" : "น้อยกว่า"}วันธรรมดา ${intPct(lift)}`);
  }
  // The CONTIGUOUS quiet stretch (< 25% of that type's peak; an hour with no
  // receipts counts as quiet) right after the peak, ending where business picks
  // up again = the Happy Hour slot. A quiet tail that never picks up is closing
  // time, not a slot, so it is not reported.
  const quiet = (label: string, t: DayTypeHours) => {
    if (t.peakHour == null || !t.hourly.length) return;
    const byHour = new Map(t.hourly.map((x) => [x.hour, x.avgNett]));
    const peakNett = byHour.get(t.peakHour) ?? 0;
    const lastHour = t.hourly[t.hourly.length - 1].hour;
    let endExcl = t.peakHour + 1;
    while (endExcl <= lastHour && (byHour.get(endExcl) ?? 0) < peakNett * 0.25) endExcl++;
    const len = endExcl - (t.peakHour + 1);
    if (len >= 1 && endExcl <= lastHour) insight.push(`${label}ช่วง ${hh(t.peakHour + 1)}–${hh(endExcl)} เงียบ → จัด Happy Hour หรือเมนูช่วงบ่ายกระตุ้น`);
  };
  quiet("วันธรรมดา", weekday);
  if (weekend.peakHour !== weekday.peakHour) quiet("วันหยุด", weekend);
  return { hasData: true, weekday, weekend, holidayDays, insight: insight.slice(0, 5) };
}
export function hourlyByDayType(branchId: number, year: number, month: number): HourlyDayType {
  const [s, e] = monthRange(year, month);
  return rangeHourlyByDayType(branchId, s, e);
}

// ── Period bundle (owner 2026-09-18): all range-based insight panels for one
// period (this month or the current ISO week), so the dashboard can toggle. ──
export type InsightPeriod = "month" | "week";
export type InsightRange = {
  period: InsightPeriod;
  start: string; end: string;
  prevStart: string; prevEnd: string;
  rangeLabel: string;   // e.g. "15 กันยายน 2569 – 21 กันยายน 2569"
  prevLabel: string;    // "เทียบเดือนก่อน" | "เทียบสัปดาห์ก่อน"
  nowLabel: string;     // "เดือนนี้" | "สัปดาห์นี้"
};
export type InsightBundle = {
  range: InsightRange;
  channels: ChannelMix;
  discount: DiscountInsight;
  menuEngineering: MenuEngineering;
  beverage: BeverageMix;
  concentration: MenuConcentration;
  guests: GuestMetrics;
  rhythm: RhythmInsight;
  quality: QualitySignal;
  receipt: ReceiptInsights;
  extremes: DayExtremes;            // best / worst days + actions (owner 2026-10-01)
  hourlyDayType: HourlyDayType;     // peak hours, weekday vs weekend (owner 2026-10-01)
};

/** Resolve the date range for a period. `todayIso` anchors the current ISO week;
 *  for month, `year`/`month` name the viewed month. */
export function insightRangeFor(period: InsightPeriod, year: number, month: number, todayIso: string): InsightRange {
  if (period === "week") {
    const monday = mondayOf(todayIso);
    const sunday = addDaysIso(monday, 6);
    return {
      period, start: monday, end: sunday,
      prevStart: addDaysIso(monday, -7), prevEnd: addDaysIso(monday, -1),
      rangeLabel: `${thaiDate(monday)} – ${thaiDate(sunday)}`,
      prevLabel: "เทียบสัปดาห์ก่อน", nowLabel: "สัปดาห์นี้"
    };
  }
  // Same-period month comparison (owner 2026-09-20): compare day 1..N of this
  // month against day 1..N of last month — so a partial current month is never
  // measured against a FULL previous month. N = today (current month), or the
  // month's own last day when reviewing a completed month. This makes every
  // "vs เดือนก่อน" panel (menu momentum, guests, quality) apples-to-apples.
  const mm = String(month).padStart(2, "0");
  const isCurrent = todayIso.startsWith(`${year}-${mm}`);
  const throughDay = isCurrent ? Number(todayIso.slice(8, 10)) : daysInMonth(year, month);
  const pm = month === 1 ? 12 : month - 1;
  const pmY = month === 1 ? year - 1 : year;
  const pmm = String(pm).padStart(2, "0");
  const s = `${year}-${mm}-01`;
  const e = `${year}-${mm}-${String(Math.min(throughDay, daysInMonth(year, month))).padStart(2, "0")}`;
  const ps = `${pmY}-${pmm}-01`;
  const pe = `${pmY}-${pmm}-${String(Math.min(throughDay, daysInMonth(pmY, pm))).padStart(2, "0")}`;
  return { period, start: s, end: e, prevStart: ps, prevEnd: pe, rangeLabel: roundLabel(s, e), prevLabel: "เทียบเดือนก่อน", nowLabel: "เดือนนี้" };
}

export function insightBundle(branchId: number, r: InsightRange): InsightBundle {
  return {
    range: r,
    channels: rangeChannelMix(branchId, r.start, r.end),
    discount: rangeDiscountInsight(branchId, r.start, r.end),
    menuEngineering: rangeMenuEngineering(branchId, r.start, r.end, r.prevStart, r.prevEnd),
    beverage: rangeBeverageMix(branchId, r.start, r.end),
    concentration: rangeMenuConcentration(branchId, r.start, r.end),
    guests: rangeGuestMetrics(branchId, r.start, r.end, r.prevStart, r.prevEnd),
    rhythm: rangeRhythm(branchId, r.start, r.end),
    quality: rangeQualitySignal(branchId, r.start, r.end, r.prevStart, r.prevEnd),
    receipt: rangeReceiptInsights(branchId, r.start, r.end),
    extremes: rangeDayExtremes(branchId, r.start, r.end),
    hourlyDayType: rangeHourlyByDayType(branchId, r.start, r.end)
  };
}

// ── Festival / important-day analysis (owner 2026-09-20) ─────────────────────
// Cross-branch: for each public-holiday date in a year, each POS branch's sales
// that day vs the branch's average daily sales that month (uplift %) — so the
// owner can plan next year's festivals per branch. Only past dates (<= today)
// with at least one branch's sales appear.

export type FestivalBranchCell = {
  branchId: number; branchName: string;
  sales: number | null;      // that day's nett (null = no data)
  baseline: number | null;   // avg daily nett of the SAME day-type that month (excl. the day)
  upliftPct: number | null;  // (sales − baseline) / baseline × 100
};
export type FestivalRow = { date: string; dateLabel: string; nameTh: string; branches: FestivalBranchCell[] };
export type FestivalAnalysis = { year: number; branches: Array<{ id: number; name: string }>; rows: FestivalRow[] };

/** Branches that recorded sales in `yr` (year-scoped, has_sales & nett>0), sorted
 *  by display order, optionally restricted to allowedBranchIds. Shared by the
 *  cross-branch year panels (festival + growth bars) so the two never diverge. */
function branchesWithSalesInYear(yr: string, allowedBranchIds?: number[] | null): Array<{ id: number; name: string }> {
  let branches = (getDb().prepare(`
    SELECT DISTINCT d.branch_id AS id, b.name AS name, b.display_order AS ord
    FROM salesa_daily d JOIN branches b ON b.id = d.branch_id
    WHERE substr(d.sale_date, 1, 4) = ? AND d.has_sales = 1 AND d.nett > 0
  `).all(yr) as Array<{ id: number; name: string; ord: number }>)
    .sort((a, b) => (a.ord - b.ord) || a.name.localeCompare(b.name, "th"))
    .map((b) => ({ id: b.id, name: b.name }));
  if (allowedBranchIds && allowedBranchIds.length) {
    const allow = new Set(allowedBranchIds);
    branches = branches.filter((b) => allow.has(b.id));
  }
  return branches;
}

export function festivalAnalysis(year: number, todayIso: string, allowedBranchIds?: number[] | null): FestivalAnalysis {
  const db = getDb();
  const yr = String(year);

  // Branches that have SALESA data IN THIS YEAR, optionally restricted to what
  // the caller may see (a per-branch admin only sees their own; super_admin sees
  // all). Year-scoping keeps decommissioned/other-year branches out of the table.
  const branches = branchesWithSalesInYear(yr, allowedBranchIds);
  if (!branches.length) return { year, branches: [], rows: [] };

  const holidays = db.prepare(
    "SELECT date, name_th FROM public_holidays WHERE substr(date, 1, 4) = ? ORDER BY date"
  ).all(yr) as Array<{ date: string; name_th: string }>;
  const holidaySet = new Set(holidays.map((h) => h.date));

  // Pull only the branches we'll actually render (small droplet — avoid loading
  // every branch's year of dailies just to discard them for a per-branch admin).
  const bids = branches.map((b) => b.id);
  const daily = db.prepare(`
    SELECT branch_id AS b, sale_date AS d, nett AS n
    FROM salesa_daily
    WHERE substr(sale_date, 1, 4) = ? AND has_sales = 1 AND nett > 0
      AND branch_id IN (${bids.map(() => "?").join(",")})
  `).all(yr, ...bids) as Array<{ b: number; d: string; n: number }>;
  const byBranchDate = new Map<string, number>();
  const byBranchMonth = new Map<string, Array<{ d: string; n: number }>>();
  for (const r of daily) {
    byBranchDate.set(`${r.b}:${r.d}`, r.n);
    const mk = `${r.b}:${r.d.slice(0, 7)}`;
    const arr = byBranchMonth.get(mk) ?? []; arr.push({ d: r.d, n: r.n }); byBranchMonth.set(mk, arr);
  }

  const rows: FestivalRow[] = [];
  for (const h of holidays) {
    if (h.date > todayIso) continue; // future festival — no sales yet
    const cells: FestivalBranchCell[] = branches.map((br) => {
      const sales = byBranchDate.get(`${br.id}:${h.date}`) ?? null;
      // Baseline = same-month, same-day-type NORMAL days (excl. this day and other
      // holidays) — a Songkran-Monday reads against weekdays, a Saturday festival
      // against weekends (owner 2026-09-27).
      const baseline = sameTypeBaseline(byBranchMonth.get(`${br.id}:${h.date.slice(0, 7)}`) ?? [], h.date, holidaySet);
      const upliftPct = (sales != null && baseline != null && baseline > 0)
        ? Math.round(((sales - baseline) / baseline) * 1000) / 10 : null;
      return { branchId: br.id, branchName: br.name, sales, baseline: baseline != null ? round2(baseline) : null, upliftPct };
    });
    if (cells.some((c) => c.sales != null)) {
      rows.push({ date: h.date, dateLabel: thaiDate(h.date), nameTh: h.name_th, branches: cells });
    }
  }
  return { year, branches, rows };
}

// ── Upcoming special-days outlook (owner 2026-09-27) ─────────────────────────
// Look ahead at public holidays / special days in the next `horizonDays`, and for
// each one use past occurrences' sales history to predict this year's, so the exec
// team can prep วัตถุดิบ / อัตรากำลัง / โปรโมชั่น ahead of time. Uplift is measured
// against the SAME day-type baseline (weekday vs weekend), matching festivalAnalysis.

export type SpecialDayBranchPrep = {
  branchId: number; branchName: string; isClinic: boolean;
  baselineDaily: number | null;      // recent typical daily nett of the upcoming day's type
  expectedUpliftPct: number | null;  // avg historical uplift for this day (or generic holiday)
  expectedNett: number | null;       // baselineDaily × (1 + uplift)
  sampleCount: number;               // past occurrences that fed the uplift
  basis: "same-day" | "generic" | "none";
  suggestions: string[];
};
export type SpecialDayPrep = {
  date: string; dateLabel: string; nameTh: string;
  dow: number; dowLabel: string; weekend: boolean; daysAway: number;
  branches: SpecialDayBranchPrep[];
};
export type SpecialDaysOutlook = { fromDate: string; horizonDays: number; days: SpecialDayPrep[] };

/** Default look-ahead window for the upcoming special-days outlook — one source
 *  so the on-screen panel, the preview, and the LINE send all agree. */
export const SPECIAL_DAYS_HORIZON_DAYS = 60;

/** How far back the uplift history reaches — a rolling 12 months (owner
 *  2026-09-29). Recent holiday behaviour only, so the forecast reflects the
 *  business as it is now, not occurrences from years ago. */
export const SPECIAL_DAYS_UPLIFT_LOOKBACK_DAYS = 365;

/** A branch's realised daily net over an inclusive range — POS for a restaurant,
 *  billed net for a clinic — as a date→nett map (positive days only). */
function branchDailyNetMap(branchId: number, isClinic: boolean, startIso: string, endIso: string): Map<string, number> {
  const m = new Map<string, number>();
  if (isClinic) {
    for (const d of clinicaDailyNetRange(branchId, startIso, endIso)) if (d.net > 0) m.set(d.date, d.net);
  } else {
    for (const d of listRange(branchId, startIso, endIso)) if (d.has_sales && d.nett > 0) m.set(d.sale_date, d.nett);
  }
  return m;
}

/** Average uplift (%) of the given past special-day dates for one branch, each
 *  measured against its own month's same-day-type NORMAL-day average (via the
 *  shared `sameTypeBaseline`, so it agrees with the festival table). */
function avgUpliftForDates(daily: Map<string, number>, byMonth: Map<string, Array<{ d: string; n: number }>>, dates: string[], holidaySet: Set<string>): { uplift: number | null; count: number } {
  const ups: number[] = [];
  for (const d of dates) {
    const sales = daily.get(d);
    if (sales == null) continue;
    const base = sameTypeBaseline(byMonth.get(d.slice(0, 7)) ?? [], d, holidaySet);
    if (base != null && base > 0) ups.push(((sales - base) / base) * 100);
  }
  if (!ups.length) return { uplift: null, count: 0 };
  return { uplift: round2(ups.reduce((s, n) => s + n, 0) / ups.length), count: ups.length };
}

function specialDaySuggestions(isClinic: boolean, upliftPct: number | null, expectedNett: number | null, holiday: string): string[] {
  const out: string[] = [];
  if (upliftPct == null) {
    out.push("ยังไม่มีประวัติวันนี้ — เตรียมตามวันปกติ แล้วเฝ้าดูหน้างาน");
    return out;
  }
  const up = Math.round(upliftPct), absUp = Math.abs(up);
  const strongUp = upliftPct >= 15, strongDown = upliftPct <= -15;
  if (isClinic) {
    if (strongUp) {
      out.push(`คนไข้มักมากกว่าวันปกติ ~${up}% — เปิดคิว/นัดหมายเพิ่ม`);
      out.push("เตรียมเวชภัณฑ์/ยาให้พอ และจัดกำลังแพทย์–พยาบาลเผื่อ");
    } else if (strongDown) {
      out.push(`คนไข้มักน้อยกว่าวันปกติ ~${absUp}% — จัดตารางเวรเบาลงได้`);
    } else {
      out.push("คนไข้ใกล้เคียงวันปกติ — เตรียมกำลังคน/เวชภัณฑ์ตามปกติ");
    }
    return out;
  }
  if (strongUp) {
    out.push(`วัตถุดิบ: เตรียมเพิ่มจากวันปกติ ~${up}%${expectedNett != null ? ` (คาดยอด ฿${Math.round(expectedNett).toLocaleString("th-TH")})` : ""}`);
    out.push("อัตรากำลัง: จัดกะ/คนให้พอรับลูกค้าที่มากขึ้น");
    out.push(`โปรโมชั่น: จัดเซ็ต/โปรฯ รับ${holiday} ดึงยอดเพิ่ม`);
  } else if (strongDown) {
    out.push(`วัตถุดิบ: ลดของสดลง ~${absUp}% — วันนี้มักเงียบ`);
    out.push("อัตรากำลัง: จัดกำลังคนเบาลงได้");
    out.push("โปรโมชั่น: จัดโปรฯ/โปรโมทเดลิเวอรีกระตุ้นยอด");
  } else {
    out.push("ยอดใกล้เคียงวันปกติ — เตรียมวัตถุดิบ/กำลังคนตามปกติ");
  }
  return out;
}

/** Forward-looking special-days plan for a set of branches. For each upcoming
 *  holiday within the horizon, predicts each branch's uplift from its own history
 *  of that same day (falling back to a generic-holiday average), and hands the
 *  exec team prep suggestions. */
export function upcomingSpecialDaysOutlook(branchIds: number[], todayIso: string, horizonDays = 60): SpecialDaysOutlook {
  const out: SpecialDaysOutlook = { fromDate: todayIso, horizonDays, days: [] };
  if (!branchIds.length) return out;
  const db = getDb();
  const endIso = addDaysIso(todayIso, horizonDays);

  const upcoming = db.prepare(
    "SELECT date, name_th FROM public_holidays WHERE date > ? AND date <= ? ORDER BY date"
  ).all(todayIso, endIso) as Array<{ date: string; name_th: string }>;
  if (!upcoming.length) return out;

  // Uplift history is a ROLLING 12 MONTHS (owner 2026-09-29): recent holiday
  // behaviour only, so the forecast tracks the current business, not occurrences
  // from years ago. Grouped by name for same-day matching plus a flat list for the
  // generic-holiday fallback. It stays a % uplift (not absolute baht) so a growing
  // branch — or a brand-new one with no holiday history of its own — is still
  // forecast against its own recent normal-day level.
  const upliftStart = addDaysIso(todayIso, -SPECIAL_DAYS_UPLIFT_LOOKBACK_DAYS);
  const recentPast = db.prepare(
    "SELECT date, name_th FROM public_holidays WHERE date > ? AND date <= ? ORDER BY date"
  ).all(upliftStart, todayIso) as Array<{ date: string; name_th: string }>;
  const pastByName = new Map<string, string[]>();
  const pastAll: string[] = [];
  for (const p of recentPast) {
    pastAll.push(p.date);
    const arr = pastByName.get(p.name_th) ?? []; arr.push(p.date); pastByName.set(p.name_th, arr);
  }

  // Branch metadata + 2-year daily history (covers a recent baseline and enough
  // context for holiday exclusion) — built once per branch, with the trailing-8-week
  // weekday and weekend baselines precomputed (they depend only on the branch).
  const lookbackStart = addDaysIso(todayIso, -730);
  const recentStart = addDaysIso(todayIso, -56);
  // EVERY holiday across the whole daily-history window — not just the 12-month
  // uplift sample — is excluded from a "normal-day" baseline, so a holiday-dense
  // month never drags the baseline toward the festival level.
  const holidaySet = new Set<string>((db.prepare(
    "SELECT date FROM public_holidays WHERE date >= ? AND date <= ? ORDER BY date"
  ).all(lookbackStart, endIso) as Array<{ date: string }>).map((r) => r.date));
  const branchMeta = branchIds.map((id) => {
    const row = db.prepare("SELECT name, display_order AS ord FROM branches WHERE id = ?").get(id) as { name: string; ord: number } | undefined;
    const isClinic = isClinicaBranch(id);
    const daily = branchDailyNetMap(id, isClinic, lookbackStart, endIso);
    // Group by month for baseline lookups, and accumulate the recent same-type avgs.
    const byMonth = new Map<string, Array<{ d: string; n: number }>>();
    const recent = { wkday: [] as number[], wkend: [] as number[] };
    for (const [d, n] of daily) {
      const arr = byMonth.get(d.slice(0, 7)) ?? []; arr.push({ d, n }); byMonth.set(d.slice(0, 7), arr);
      if (d >= recentStart && d <= todayIso) (isWeekendIso(d) ? recent.wkend : recent.wkday).push(n);
    }
    const avg = (xs: number[]) => xs.length ? round2(xs.reduce((s, n) => s + n, 0) / xs.length) : null;
    return { id, name: row?.name ?? `สาขา #${id}`, ord: row?.ord ?? 0, isClinic, daily, byMonth, baseWkday: avg(recent.wkday), baseWkend: avg(recent.wkend) };
  }).filter((b) => b.daily.size > 0) // only branches with any sales history
    .sort((a, b) => (a.ord - b.ord) || a.name.localeCompare(b.name, "th"));
  if (!branchMeta.length) return out;

  for (const h of upcoming) {
    const weekend = isWeekendIso(h.date);
    const dow = dowOf(h.date);
    const daysAway = Math.round((Date.parse(`${h.date}T00:00:00Z`) - Date.parse(`${todayIso}T00:00:00Z`)) / 86_400_000);
    const branches: SpecialDayBranchPrep[] = branchMeta.map((b) => {
      // Recent baseline for the upcoming day's own type (trailing 8 weeks).
      const baselineDaily = weekend ? b.baseWkend : b.baseWkday;

      // Uplift: this exact special day's history first, else any past holiday.
      const same = avgUpliftForDates(b.daily, b.byMonth, pastByName.get(h.name_th) ?? [], holidaySet);
      let uplift = same.uplift, count = same.count, basis: SpecialDayBranchPrep["basis"] = "same-day";
      if (uplift == null) {
        const generic = avgUpliftForDates(b.daily, b.byMonth, pastAll, holidaySet);
        uplift = generic.uplift; count = generic.count; basis = generic.uplift != null ? "generic" : "none";
      }
      const expectedNett = (baselineDaily != null && uplift != null) ? round2(baselineDaily * (1 + uplift / 100)) : null;
      return {
        branchId: b.id, branchName: b.name, isClinic: b.isClinic,
        baselineDaily, expectedUpliftPct: uplift, expectedNett, sampleCount: count, basis,
        suggestions: specialDaySuggestions(b.isClinic, uplift, expectedNett, h.name_th),
      };
    });
    out.days.push({ date: h.date, dateLabel: thaiDate(h.date), nameTh: h.name_th, dow, dowLabel: TH_WEEKDAYS[dow], weekend, daysAway, branches });
  }
  return out;
}

// ── Full-year growth bars (owner 2026-09-21) ─────────────────────────────────
// Per branch, monthly nett across the year (Jan → the last month with data), so
// the owner can see each branch's growth trend once a full year is imported.
// Cross-branch (super_admin) or the active branch only.

export type BranchYearBars = {
  branchId: number; branchName: string;
  months: Array<number | null>; // index 0..monthCount-1 = Jan.. ; null = no data that month
  total: number;
  growthPct: number | null;     // first month with data → last month with data
  peakMonth: number | null;     // 1..12 of the biggest month
};
export type AnnualBranchBars = { year: number; monthCount: number; branches: BranchYearBars[] };

export function annualBranchBars(year: number, todayIso: string, allowedBranchIds?: number[] | null): AnnualBranchBars {
  const db = getDb();
  const yr = String(year);

  // Restaurants (POS) + clinic branches that billed this year, so a clinic shows
  // up in the annual view too (owner 2026-09-27: "รายปีก็ต้องเห็นสรุป").
  const posBranches = branchesWithSalesInYear(yr, allowedBranchIds);
  const cliBranches = clinicaBranchesWithBillsInYear(year, allowedBranchIds);
  const seen = new Set(posBranches.map((b) => b.id));
  const branches = [...posBranches, ...cliBranches.filter((c) => !seen.has(c.id)).map((c) => ({ id: c.id, name: c.name }))];
  // Render Jan..Dec for a past year; only through the current month for this year.
  const isThisYear = year === Number(todayIso.slice(0, 4));
  const monthCount = isThisYear ? Number(todayIso.slice(5, 7)) : 12;
  // Growth % ignores the in-progress current month (it's a partial figure that
  // would read spuriously low) — compare only fully-elapsed months.
  const completeUpTo = isThisYear ? Math.max(0, monthCount - 1) : monthCount;
  if (!branches.length) return { year, monthCount, branches: [] };

  const bids = branches.map((b) => b.id);
  const rows = db.prepare(`
    SELECT branch_id AS b, substr(sale_date, 6, 2) AS m, SUM(nett) AS n
    FROM salesa_daily
    WHERE substr(sale_date, 1, 4) = ? AND has_sales = 1 AND nett > 0
      AND branch_id IN (${bids.map(() => "?").join(",")})
    GROUP BY branch_id, m
  `).all(yr, ...bids) as Array<{ b: number; m: string; n: number }>;
  const byBranchMonth = new Map<number, number>(); // key = branchId*100 + monthIdx
  for (const r of rows) {
    const idx = Number(r.m) - 1;
    if (idx >= 0 && idx < monthCount) byBranchMonth.set(r.b * 100 + idx, round2(r.n));
  }
  // Fold each clinic branch's monthly billed net into the same map.
  for (const c of cliBranches) {
    const monthly = clinicaMonthlyNet(c.id, year);
    for (let i = 0; i < monthCount; i++) {
      if (monthly[i] > 0) byBranchMonth.set(c.id * 100 + i, round2((byBranchMonth.get(c.id * 100 + i) ?? 0) + monthly[i]));
    }
  }

  const out: BranchYearBars[] = branches.map((br) => {
    const months: Array<number | null> = [];
    for (let i = 0; i < monthCount; i++) months.push(byBranchMonth.has(br.id * 100 + i) ? (byBranchMonth.get(br.id * 100 + i) as number) : null);
    const active = months.map((v, i) => ({ v, i })).filter((x) => x.v != null) as Array<{ v: number; i: number }>;
    const total = round2(active.reduce((s, x) => s + x.v, 0));
    // Growth compares the first vs last month with data among fully-elapsed
    // months only (drops the in-progress current month).
    const gActive = active.filter((x) => x.i < completeUpTo);
    const gFirst = gActive[0], gLast = gActive[gActive.length - 1];
    const growthPct = gActive.length >= 2 && gFirst.v > 0 ? Math.round(((gLast.v - gFirst.v) / gFirst.v) * 1000) / 10 : null;
    const peak = active.reduce<{ v: number; i: number } | null>((best, x) => (!best || x.v > best.v ? x : best), null);
    return { branchId: br.id, branchName: br.name, months, total, growthPct, peakMonth: peak ? peak.i + 1 : null };
  }).filter((b) => b.total > 0);

  return { year, monthCount, branches: out };
}

// ── Full-year DAILY bars (owner 2026-09-21) ──────────────────────────────────
// Per branch, one bar per calendar day across the year (Jan 1 → Dec 31, or → today
// for the current year) — ~365 bars for a fine-grained view of the whole year.
// null = a day with no imported sales. Same role scoping as the monthly bars.

export type BranchYearDailyBars = {
  branchId: number; branchName: string;
  values: Array<number | null>; // index 0 = Jan 1 ... ; null = no data that day
  total: number;
  peakIdx: number | null;       // index of the biggest selling day
  lowIdx: number | null;        // index of the smallest selling day (days with sales only)
  avgPerDay: number | null;     // over days that have data
};
export type AnnualBranchDailyBars = { year: number; dayCount: number; startIso: string; branches: BranchYearDailyBars[] };

export function annualBranchDailyBars(year: number, todayIso: string, allowedBranchIds?: number[] | null): AnnualBranchDailyBars {
  const db = getDb();
  const yr = String(year);
  const startIso = `${yr}-01-01`;
  const startMs = Date.UTC(year, 0, 1);
  const isThisYear = year === Number(todayIso.slice(0, 4));
  const endMs = isThisYear
    ? Date.UTC(Number(todayIso.slice(0, 4)), Number(todayIso.slice(5, 7)) - 1, Number(todayIso.slice(8, 10)))
    : Date.UTC(year, 11, 31);
  const dayCount = Math.max(1, Math.floor((endMs - startMs) / 86_400_000) + 1);

  // Restaurants (POS) + clinic branches that billed this year, so the clinic
  // shows in the full-year daily chart too (owner 2026-09-27), consistent with
  // the monthly bars.
  const posBranches = branchesWithSalesInYear(yr, allowedBranchIds);
  const cliBranches = clinicaBranchesWithBillsInYear(year, allowedBranchIds);
  const seen = new Set(posBranches.map((b) => b.id));
  const branches = [...posBranches, ...cliBranches.filter((c) => !seen.has(c.id)).map((c) => ({ id: c.id, name: c.name }))];
  if (!branches.length) return { year, dayCount, startIso, branches: [] };

  const dayIdxOf = (d: string) => Math.floor((Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) - startMs) / 86_400_000);
  const bids = posBranches.map((b) => b.id);
  const byBranchDay = new Map<number, number>(); // key = branchId * 512 + dayIdx  (512 > 366)
  if (bids.length) {
    const rows = db.prepare(`
      SELECT branch_id AS b, sale_date AS d, SUM(nett) AS n
      FROM salesa_daily
      WHERE substr(sale_date, 1, 4) = ? AND has_sales = 1 AND nett > 0
        AND branch_id IN (${bids.map(() => "?").join(",")})
      GROUP BY branch_id, sale_date
    `).all(yr, ...bids) as Array<{ b: number; d: string; n: number }>;
    for (const r of rows) {
      const idx = dayIdxOf(r.d);
      if (idx >= 0 && idx < dayCount) byBranchDay.set(r.b * 512 + idx, round2(r.n));
    }
  }
  // Fold each clinic branch's per-day billed net into the same map. Include all
  // non-zero days (incl. refund/negative) so this chart's total matches the
  // monthly bars + YTD, which sum all clinic bills.
  for (const c of cliBranches) {
    for (const r of clinicaDailyNet(c.id, year)) {
      if (!r.net) continue;
      const idx = dayIdxOf(r.date);
      if (idx >= 0 && idx < dayCount) byBranchDay.set(c.id * 512 + idx, round2((byBranchDay.get(c.id * 512 + idx) ?? 0) + r.net));
    }
  }

  const out: BranchYearDailyBars[] = branches.map((br) => {
    const values: Array<number | null> = [];
    for (let i = 0; i < dayCount; i++) values.push(byBranchDay.has(br.id * 512 + i) ? (byBranchDay.get(br.id * 512 + i) as number) : null);
    const active = values.map((v, i) => ({ v, i })).filter((x) => x.v != null) as Array<{ v: number; i: number }>;
    let total = 0;
    let peak: { v: number; i: number } | null = null;
    let low: { v: number; i: number } | null = null;
    for (const x of active) {
      total += x.v;
      if (!peak || x.v > peak.v) peak = x;
      if (!low || x.v < low.v) low = x;
    }
    total = round2(total);
    const avgPerDay = active.length ? round2(total / active.length) : null;
    return { branchId: br.id, branchName: br.name, values, total, peakIdx: peak ? peak.i : null, lowIdx: low ? low.i : null, avgPerDay };
  }).filter((b) => b.total > 0);

  return { year, dayCount, startIso, branches: out };
}

// ── Per-branch daily trend: sales per day and spend per head (owner 2026-11-07) ──
// One series per branch for the picked month (and the month before, for a faint overlay), read from the imported
// daily POS rows. Per head = nett ÷ pax of that day (no pax → no point). Clinic branches have no POS rows, so they come
// back empty and the page says so instead of drawing a flat line.
export type TrendDay = { date: string; day: number; nett: number; pax: number; perHead: number | null };
export type BranchTrend = {
  branchId: number; branchName: string;
  days: TrendDay[]; prevDays: TrendDay[];
  avgPerDay: number | null; avgPerHead: number | null;           // this month: Σnett ÷ days with sales, Σnett ÷ Σpax
  prevAvgPerDay: number | null; prevAvgPerHead: number | null;   // same figures for the previous month
  perDayMomPct: number | null; perHeadMomPct: number | null;
};

function trendRows(branchId: number, ym: string): TrendDay[] {
  return (getDb().prepare(
    "SELECT sale_date AS d, nett, pax FROM salesa_daily WHERE branch_id = ? AND has_sales = 1 AND substr(sale_date, 1, 7) = ? ORDER BY sale_date"
  ).all(branchId, ym) as Array<{ d: string; nett: number; pax: number }>).map((r) => ({
    date: r.d, day: Number(r.d.slice(8, 10)), nett: Math.round(r.nett * 100) / 100, pax: r.pax || 0,
    perHead: r.pax > 0 ? Math.round((r.nett / r.pax) * 100) / 100 : null
  }));
}
function trendAvg(days: TrendDay[]): { perDay: number | null; perHead: number | null } {
  if (days.length === 0) return { perDay: null, perHead: null };
  const nett = days.reduce((s, d) => s + d.nett, 0);
  const paxDays = days.filter((d) => d.pax > 0);
  const pax = paxDays.reduce((s, d) => s + d.pax, 0);
  return {
    perDay: Math.round((nett / days.length) * 100) / 100,
    perHead: pax > 0 ? Math.round((paxDays.reduce((s, d) => s + d.nett, 0) / pax) * 100) / 100 : null
  };
}
const pctChange = (cur: number | null, prev: number | null): number | null =>
  cur != null && prev != null && prev > 0 ? Math.round(((cur - prev) / prev) * 1000) / 10 : null;

export function branchTrends(branchIds: number[], year: number, month: number): BranchTrend[] {
  const ym = `${year}-${String(month).padStart(2, "0")}`;
  const pm = month === 1 ? 12 : month - 1, py = month === 1 ? year - 1 : year;
  const pym = `${py}-${String(pm).padStart(2, "0")}`;
  return orderedBranches(branchIds).map((b) => {
    const days = trendRows(b.id, ym), prevDays = trendRows(b.id, pym);
    const cur = trendAvg(days), prev = trendAvg(prevDays);
    return {
      branchId: b.id, branchName: b.name, days, prevDays,
      avgPerDay: cur.perDay, avgPerHead: cur.perHead, prevAvgPerDay: prev.perDay, prevAvgPerHead: prev.perHead,
      perDayMomPct: pctChange(cur.perDay, prev.perDay), perHeadMomPct: pctChange(cur.perHead, prev.perHead)
    };
  });
}

export { movingAverage } from "./trend-math";

// ── Whole-year trend (owner 2026-11-08): 12 monthly points per branch + all branches combined, with last year behind ──
export type YearMonth = { month: number; nett: number; pax: number; salesDays: number; avgPerDay: number | null; avgPerHead: number | null };
export type BranchYearTrend = {
  branchId: number; branchName: string;        // branchId 0 = every branch combined
  months: YearMonth[]; prevMonths: YearMonth[];
  avgPerDay: number | null; avgPerHead: number | null; prevAvgPerDay: number | null; prevAvgPerHead: number | null;
  perDayYoyPct: number | null; perHeadYoyPct: number | null;
};

function yearMonths(branchIds: number[], year: number): YearMonth[] {
  const out: YearMonth[] = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, nett: 0, pax: 0, salesDays: 0, avgPerDay: null, avgPerHead: null }));
  if (branchIds.length === 0) return out;
  const ph = branchIds.map(() => "?").join(",");
  const rows = getDb().prepare(
    `SELECT CAST(substr(sale_date, 6, 2) AS INTEGER) m, SUM(nett) nett, SUM(pax) pax,
            SUM(CASE WHEN pax > 0 THEN nett ELSE 0 END) nettPax, COUNT(DISTINCT sale_date) days
       FROM salesa_daily WHERE branch_id IN (${ph}) AND has_sales = 1 AND substr(sale_date, 1, 4) = ? GROUP BY m`
  ).all(...branchIds, String(year)) as Array<{ m: number; nett: number; pax: number; nettPax: number; days: number }>;
  for (const r of rows) {
    const o = out[r.m - 1]; if (!o) continue;
    o.nett = Math.round(r.nett * 100) / 100; o.pax = r.pax || 0; o.salesDays = r.days;
    o.avgPerDay = r.days > 0 ? Math.round((r.nett / r.days) * 100) / 100 : null;
    o.avgPerHead = r.pax > 0 ? Math.round((r.nettPax / r.pax) * 100) / 100 : null;
  }
  return out;
}
function yearAvg(months: YearMonth[], branchIds: number[], year: number): { perDay: number | null; perHead: number | null } {
  const days = months.reduce((s, m) => s + m.salesDays, 0);
  const nett = months.reduce((s, m) => s + m.nett, 0);
  if (days === 0 || branchIds.length === 0) return { perDay: null, perHead: null };
  const r = getDb().prepare(
    `SELECT SUM(CASE WHEN pax > 0 THEN nett ELSE 0 END) nettPax, SUM(pax) pax FROM salesa_daily
      WHERE branch_id IN (${branchIds.map(() => "?").join(",")}) AND has_sales = 1 AND substr(sale_date, 1, 4) = ?`
  ).get(...branchIds, String(year)) as { nettPax: number | null; pax: number | null };
  return { perDay: Math.round((nett / days) * 100) / 100, perHead: r.pax && r.pax > 0 ? Math.round(((r.nettPax ?? 0) / r.pax) * 100) / 100 : null };
}

/** Combined row first (branchId 0), then every branch in display order. */
export function branchYearTrends(branchIds: number[], year: number): BranchYearTrend[] {
  const build = (ids: number[], id: number, name: string): BranchYearTrend => {
    const months = yearMonths(ids, year), prevMonths = yearMonths(ids, year - 1);
    const cur = yearAvg(months, ids, year), prev = yearAvg(prevMonths, ids, year - 1);
    return { branchId: id, branchName: name, months, prevMonths, avgPerDay: cur.perDay, avgPerHead: cur.perHead, prevAvgPerDay: prev.perDay, prevAvgPerHead: prev.perHead,
      perDayYoyPct: pctChange(cur.perDay, prev.perDay), perHeadYoyPct: pctChange(cur.perHead, prev.perHead) };
  };
  const ordered = orderedBranches(branchIds);
  return [build(ordered.map((b) => b.id), 0, "ทุกสาขารวม"), ...ordered.map((b) => build([b.id], b.id, b.name))];
}
