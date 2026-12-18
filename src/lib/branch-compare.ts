// ANALYTICA · เทียบสองสาขา ซ้าย-ขวา ทีละพารามิเตอร์ (owner 2026-12-07).
// Two branches over the SAME period (a month — same-period like the dashboard — or one ISO week), grouped by parameter. Each metric
// carries both values, the gap and who is ahead (only where "better" has a meaning). Missing data is reported as such, never as 0.
// The comparison itself is pure (buildComparison takes plain snapshots) so it can be tested without a database.

import {
  insightBundle, insightRangeFor, rangeSalesTotals, targetProgress,
  type InsightBundle, type InsightRange, type RangeSalesTotals
} from "./salesa-analytics";
import { effectiveMonthlyTarget } from "./sales-target";
import { menuRange } from "./salesa-db";

export type Unit = "baht" | "pct" | "count" | "num" | "text";
export type Winner = "a" | "b" | "tie" | null;
export type CompareMetric = {
  key: string; label: string; unit: Unit; hint?: string;
  a: number | null; b: number | null; aText?: string | null; bText?: string | null;
  higherIsBetter: boolean | null;          // null = descriptive, no winner
  diff: number | null;                     // a − b
  diffPct: number | null;                  // (a − b) / b × 100 (null for pct/text units or b = 0)
  winner: Winner;
};
export type DetailRow = { label: string; a: string; b: string };
export type CompareDetail = { title: string; rows: DetailRow[] };
export type CompareGroup = { key: string; title: string; blurb: string; metrics: CompareMetric[]; details: CompareDetail[] };
export type Highlight = { key: string; label: string; winnerName: string | null; text: string; magnitude: number };
export type BranchRef = { id: number; name: string };
export type BranchComparison = {
  range: { start: string; end: string; label: string; prevLabel: string; period: "month" | "week" };
  a: BranchRef & { hasData: boolean }; b: BranchRef & { hasData: boolean };
  groups: CompareGroup[]; highlights: Highlight[]; summary: string[];
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const MIN_PCT_GAP = 10;     // a relative gap below this is not "important"
const MIN_PP_GAP = 3;       // …and for percentage-point metrics

// ── Metric construction ─────────────────────────────────────────────────────

export function makeMetric(key: string, label: string, unit: Unit, a: number | null, b: number | null,
  opts: { higherIsBetter?: boolean | null; hint?: string; aText?: string | null; bText?: string | null } = {}): CompareMetric {
  const hib = opts.higherIsBetter ?? null;
  const both = a != null && b != null;
  const diff = both ? round2(a! - b!) : null;
  const diffPct = both && unit !== "pct" && unit !== "text" && b !== 0 ? round2(((a! - b!) / Math.abs(b!)) * 100) : null;
  let winner: Winner = null;
  if (both && hib != null) {
    if (a === b) winner = "tie";
    else winner = (a! > b!) === hib ? "a" : "b";
  }
  return { key, label, unit, hint: opts.hint, a, b, aText: opts.aText ?? null, bText: opts.bText ?? null, higherIsBetter: hib, diff, diffPct, winner };
}

/** A text metric (a name + share, a peak hour…) — descriptive, never has a winner. */
const textMetric = (key: string, label: string, a: string | null, b: string | null, hint?: string): CompareMetric =>
  ({ ...makeMetric(key, label, "text", null, null, { hint }), aText: a, bText: b });

const nz = (n: number | null | undefined): number | null => (n == null || Number.isNaN(n) ? null : n);
const ratio = (n: number, d: number): number | null => (d > 0 ? round2(n / d) : null);
const hh = (h: number | null | undefined): string | null => (h == null ? null : `${String(h).padStart(2, "0")}:00`);
const thb = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 0 });

export type BranchSnapshot = {
  ref: BranchRef;
  totals: RangeSalesTotals;
  prevTotals: RangeSalesTotals;
  bundle: InsightBundle;
  target: { target: number; projectedPct: number | null; pctOfTarget: number | null } | null;
  topItems: Array<{ name: string; nett: number }>;
};

const topSlice = (xs: Array<{ name: string; pct: number }>): string | null => (xs.length ? `${xs[0].name} ${xs[0].pct}%` : null);

/** Rows of a share table: every name seen on either side, ordered by the larger share. */
function unionRows(a: Array<{ name: string; sales: number; pct: number }>, b: Array<{ name: string; sales: number; pct: number }>): DetailRow[] {
  const names = new Map<string, number>();
  for (const x of [...a, ...b]) names.set(x.name, Math.max(names.get(x.name) ?? 0, x.pct));
  const find = (xs: typeof a, n: string) => xs.find((x) => x.name === n);
  const fmt = (x: { sales: number; pct: number } | undefined) => (x ? `${x.pct}% · ฿${thb(x.sales)}` : "—");
  return [...names.entries()].sort((p, q) => q[1] - p[1]).slice(0, 10).map(([n]) => ({ label: n, a: fmt(find(a, n)), b: fmt(find(b, n)) }));
}

export function buildComparison(range: InsightRange, A: BranchSnapshot, B: BranchSnapshot): BranchComparison {
  const aHas = A.totals.days > 0, bHas = B.totals.days > 0;
  const ba = A.bundle, bb = B.bundle;
  const groups: CompareGroup[] = [];

  // 1) sales
  const growth = (t: RangeSalesTotals, p: RangeSalesTotals) => (p.nett > 0 && t.days > 0 ? round2(((t.nett - p.nett) / p.nett) * 100) : null);
  groups.push({
    key: "sales", title: "Sales · bills · target ยอดขาย · บิล · เป้า", blurb: "ภาพรวมรายได้ของสองสาขาในช่วงเดียวกัน",
    metrics: [
      makeMetric("nett", "ยอดขายสุทธิ", "baht", aHas ? A.totals.nett : null, bHas ? B.totals.nett : null, { higherIsBetter: true }),
      makeMetric("bills", "จำนวนบิล", "count", aHas ? A.totals.bills : null, bHas ? B.totals.bills : null, { higherIsBetter: true }),
      makeMetric("avgBill", "ยอดต่อบิล", "baht", aHas ? ratio(A.totals.nett, A.totals.bills) : null, bHas ? ratio(B.totals.nett, B.totals.bills) : null, { higherIsBetter: true, hint: "ยอดขายสุทธิ ÷ จำนวนบิล" }),
      makeMetric("days", "จำนวนวันที่มียอดขาย", "count", aHas ? A.totals.days : null, bHas ? B.totals.days : null, { hint: "วันที่ร้านเปิดขายจริงในช่วงนี้" }),
      makeMetric("avgDay", "ยอดเฉลี่ยต่อวันขาย", "baht", aHas ? ratio(A.totals.nett, A.totals.days) : null, bHas ? ratio(B.totals.nett, B.totals.days) : null, { higherIsBetter: true }),
      makeMetric("growth", `เติบโต${range.prevLabel}`, "pct", growth(A.totals, A.prevTotals), growth(B.totals, B.prevTotals), { higherIsBetter: true, hint: "ช่วงเวลาเดียวกันของช่วงก่อนหน้า" }),
      ...(A.target || B.target ? [
        makeMetric("target", "เป้ายอดขายเดือนนี้", "baht", nz(A.target?.target), nz(B.target?.target), { hint: "เป้าที่ตั้งไว้ของแต่ละสาขา (เปรียบกันตรงๆ ไม่ได้)" }),
        makeMetric("projPct", "คาดว่าจะถึงเป้า (ตามจังหวะปัจจุบัน)", "pct", nz(A.target?.projectedPct), nz(B.target?.projectedPct), { higherIsBetter: true })
      ] : [])
    ],
    details: []
  });

  // 2) guests
  groups.push({
    key: "guests", title: "Customers ลูกค้า", blurb: "จำนวนคนต่อบิลและยอดใช้จ่ายต่อหัว (จากจำนวนลูกค้าใน POS)",
    metrics: [
      makeMetric("party", "คนต่อบิล", "num", nz(ba.guests.avgPartySize), nz(bb.guests.avgPartySize), { hint: "ยิ่งมาเป็นกลุ่มใหญ่ ยอดต่อบิลมักสูง" }),
      makeMetric("perHead", "ยอดต่อหัว", "baht", nz(ba.guests.avgSpendPerHead), nz(bb.guests.avgSpendPerHead), { higherIsBetter: true }),
      makeMetric("partyMom", `คนต่อบิล ${range.prevLabel}`, "pct", nz(ba.guests.partyMomPct), nz(bb.guests.partyMomPct)),
      makeMetric("spendMom", `ยอดต่อหัว ${range.prevLabel}`, "pct", nz(ba.guests.spendMomPct), nz(bb.guests.spendMomPct), { higherIsBetter: true })
    ],
    details: []
  });

  // 3) discount / void
  groups.push({
    key: "quality", title: "Discounts · voids · refunds ส่วนลด · ยกเลิกบิล · คืนเงิน", blurb: "คุณภาพการขายและการควบคุม — ยิ่งต่ำยิ่งดี",
    metrics: [
      makeMetric("discPct", "ส่วนลดเฉลี่ย % ของยอดก่อนลด", "pct", aHas ? nz(ba.discount.avgDiscountPct) : null, bHas ? nz(bb.discount.avgDiscountPct) : null, { higherIsBetter: false }),
      makeMetric("discTotal", "ส่วนลดรวม", "baht", aHas ? ba.discount.totalDiscount : null, bHas ? bb.discount.totalDiscount : null, { higherIsBetter: false }),
      makeMetric("voidRate", "ยกเลิกบิล % ของยอดก่อนลด", "pct", aHas ? nz(ba.quality.voidRatePct) : null, bHas ? nz(bb.quality.voidRatePct) : null, { higherIsBetter: false }),
      makeMetric("voidBillRate", "บิลที่ถูกยกเลิก %", "pct", aHas ? nz(ba.quality.voidBillRatePct) : null, bHas ? nz(bb.quality.voidBillRatePct) : null, { higherIsBetter: false }),
      makeMetric("voidAmount", "ยอดยกเลิกบิล", "baht", aHas ? ba.quality.voidAmount : null, bHas ? bb.quality.voidAmount : null, { higherIsBetter: false }),
      makeMetric("refund", "คืนเงิน", "baht", aHas ? ba.quality.refund : null, bHas ? bb.quality.refund : null, { higherIsBetter: false })
    ],
    details: []
  });

  // 4) channels
  groups.push({
    key: "channels", title: "Sales channels · payments · sources ช่องทางขาย · ช่องทางจ่ายเงิน · แหล่งที่มา", blurb: "สัดส่วนยอดขายตามประเภทออร์เดอร์ วิธีชำระเงิน และแหล่งที่มา",
    metrics: [
      textMetric("topType", "ช่องทางขายหลัก", topSlice(ba.channels.types), topSlice(bb.channels.types)),
      textMetric("topPay", "วิธีจ่ายเงินหลัก", topSlice(ba.channels.payments), topSlice(bb.channels.payments)),
      textMetric("topSource", "แหล่งที่มาหลัก", topSlice(ba.channels.sources), topSlice(bb.channels.sources))
    ],
    details: [
      { title: "Order types ประเภทออร์เดอร์ (ช่องทางขาย)", rows: unionRows(ba.channels.types, bb.channels.types) },
      { title: "Payment methods วิธีจ่ายเงิน", rows: unionRows(ba.channels.payments, bb.channels.payments) },
      { title: "Sources แหล่งที่มา", rows: unionRows(ba.channels.sources, bb.channels.sources) }
    ]
  });

  // 5) rhythm
  const hourRows = (x: InsightBundle["receipt"], y: InsightBundle["receipt"]): DetailRow[] => {
    const hours = new Set<number>([...x.hourly.map((h) => h.hour), ...y.hourly.map((h) => h.hour)]);
    const fx = (h: number, r: InsightBundle["receipt"]) => { const s = r.hourly.find((q) => q.hour === h); return s ? `฿${thb(s.nett)} · ${s.bills} บิล` : "—"; };
    return [...hours].sort((p, q) => p - q).map((h) => ({ label: hh(h)!, a: fx(h, x), b: fx(h, y) }));
  };
  groups.push({
    key: "rhythm", title: "Timing patterns จังหวะเวลา", blurb: "วันธรรมดา / สุดสัปดาห์ / วันเงินออก และชั่วโมงที่ขายดี",
    metrics: [
      makeMetric("wkdayAvg", "ยอดเฉลี่ยวันธรรมดา", "baht", nz(ba.rhythm.weekdayAvgNett), nz(bb.rhythm.weekdayAvgNett), { higherIsBetter: true }),
      makeMetric("wkendAvg", "ยอดเฉลี่ยสุดสัปดาห์", "baht", nz(ba.rhythm.weekendAvgNett), nz(bb.rhythm.weekendAvgNett), { higherIsBetter: true }),
      makeMetric("wkendLift", "สุดสัปดาห์สูงกว่าวันธรรมดา", "pct", nz(ba.rhythm.weekendLiftPct), nz(bb.rhythm.weekendLiftPct), { hint: "ยิ่งสูง = พึ่งพาสุดสัปดาห์มาก" }),
      makeMetric("paydayAvg", "ยอดเฉลี่ยวันเงินออก (15–16, 25–สิ้นเดือน)", "baht", nz(ba.rhythm.paydayAvgNett), nz(bb.rhythm.paydayAvgNett), { higherIsBetter: true }),
      makeMetric("paydayLift", "วันเงินออกสูงกว่าวันอื่น", "pct", nz(ba.rhythm.paydayLiftPct), nz(bb.rhythm.paydayLiftPct)),
      textMetric("peakHour", "ชั่วโมงขายดีที่สุด", hh(ba.receipt.peakHour), hh(bb.receipt.peakHour), "จากข้อมูลใบเสร็จ"),
      textMetric("peakWkday", "ชั่วโมงขายดี (วันธรรมดา)", hh(ba.hourlyDayType.weekday.peakHour), hh(bb.hourlyDayType.weekday.peakHour)),
      textMetric("peakWkend", "ชั่วโมงขายดี (สุดสัปดาห์)", hh(ba.hourlyDayType.weekend.peakHour), hh(bb.hourlyDayType.weekend.peakHour))
    ],
    details: [{ title: "Hourly sales ยอดขายรายชั่วโมง", rows: hourRows(ba.receipt, bb.receipt) }]
  });

  // 6) menu
  const itemRows = (x: Array<{ name: string; nett: number }>, y: Array<{ name: string; nett: number }>, tx: number, ty: number): DetailRow[] => {
    const f = (it: { name: string; nett: number } | undefined, tot: number) => (it ? `${it.name} · ฿${thb(it.nett)}${tot > 0 ? ` (${round2((it.nett / tot) * 100)}%)` : ""}` : "—");
    return Array.from({ length: Math.max(x.length, y.length, 0) }, (_, i) => ({ label: `#${i + 1}`, a: f(x[i], tx), b: f(y[i], ty) }));
  };
  groups.push({
    key: "menu", title: "Menu เมนู", blurb: "เมนูขายดี สัดส่วนเครื่องดื่ม/ของหวาน/อาหาร และความกระจุกของเมนู",
    metrics: [
      makeMetric("beverage", "สัดส่วนเครื่องดื่ม %", "pct", aHas ? nz(ba.beverage.beveragePct) : null, bHas ? nz(bb.beverage.beveragePct) : null),
      makeMetric("dessert", "สัดส่วนของหวาน %", "pct", aHas ? nz(ba.beverage.dessertPct) : null, bHas ? nz(bb.beverage.dessertPct) : null),
      makeMetric("food", "สัดส่วนอาหาร %", "pct", aHas ? nz(ba.beverage.foodPct) : null, bHas ? nz(bb.beverage.foodPct) : null),
      makeMetric("bevToFood", "เครื่องดื่มต่ออาหาร %", "pct", nz(ba.beverage.bevToFoodPct), nz(bb.beverage.bevToFoodPct), { hint: "สัญญาณว่าลูกค้าสั่งเครื่องดื่มคู่กับอาหารมากแค่ไหน" }),
      makeMetric("itemCount", "จำนวนเมนูที่ขายได้", "count", ba.concentration.itemCount || null, bb.concentration.itemCount || null),
      makeMetric("top5", "เมนู Top 5 คิดเป็น % ของยอด", "pct", nz(ba.concentration.top5Pct), nz(bb.concentration.top5Pct), { hint: "สูง = พึ่งไม่กี่เมนู · ต่ำ = กระจายดี" }),
      makeMetric("for80", "จำนวนเมนูที่ทำยอดถึง 80%", "count", ba.concentration.countFor80 || null, bb.concentration.countFor80 || null)
    ],
    details: [{ title: "Top 8 menu items เมนูขายดี 8 อันดับ (ตามยอดขาย)", rows: itemRows(A.topItems, B.topItems, ba.concentration.total, bb.concentration.total) }]
  });

  const { highlights, summary } = deriveHighlights(groups, A.ref, B.ref);
  return {
    range: { start: range.start, end: range.end, label: range.rangeLabel, prevLabel: range.prevLabel, period: range.period },
    a: { ...A.ref, hasData: aHas }, b: { ...B.ref, hasData: bHas },
    groups, highlights, summary
  };
}

// ── Highlights ("ถอดบทเรียน") ───────────────────────────────────────────────

function fmtVal(m: CompareMetric, v: number | null): string {
  if (v == null) return "—";
  if (m.unit === "pct") return `${v}%`;
  if (m.unit === "baht") return `฿${thb(v)}`;
  return String(m.unit === "count" ? Math.round(v) : v);
}

/** The differences worth a conversation: a relative gap ≥ 10 % (or ≥ 3 points for percentage metrics), biggest first. */
export function deriveHighlights(groups: CompareGroup[], A: BranchRef, B: BranchRef): { highlights: Highlight[]; summary: string[] } {
  const items: Highlight[] = [];
  for (const g of groups) for (const m of g.metrics) {
    if (m.unit === "text" || m.a == null || m.b == null || m.winner === "tie") continue;
    const isPp = m.unit === "pct";
    const mag = isPp ? Math.abs(m.diff ?? 0) / MIN_PP_GAP : Math.abs(m.diffPct ?? 0) / MIN_PCT_GAP;
    if (!(mag >= 1)) continue;
    const aHigher = m.a > m.b;
    const gap = isPp ? `${Math.abs(m.diff ?? 0)} จุดเปอร์เซ็นต์` : `${Math.abs(m.diffPct ?? 0)}%`;
    const winnerName = m.winner === "a" ? A.name : m.winner === "b" ? B.name : null;
    const hi = aHigher ? A.name : B.name, lo = aHigher ? B.name : A.name;
    const text = winnerName
      ? `${m.label}: ${winnerName} ${m.higherIsBetter ? "สูงกว่า" : "ต่ำกว่า"}${isPp ? "" : "อีก"} ${gap} (${A.name} ${fmtVal(m, m.a)} · ${B.name} ${fmtVal(m, m.b)})`
      : `${m.label}: ${hi} สูงกว่า ${lo} ${gap} (${A.name} ${fmtVal(m, m.a)} · ${B.name} ${fmtVal(m, m.b)})`;
    items.push({ key: m.key, label: m.label, winnerName, text, magnitude: round2(mag) });
  }
  items.sort((p, q) => q.magnitude - p.magnitude);
  const highlights = items.slice(0, 10);

  const lead = (name: string) => items.filter((h) => h.winnerName === name).slice(0, 4).map((h) => h.label);
  const summary: string[] = [];
  const la = lead(A.name), lb = lead(B.name);
  if (la.length) summary.push(`${A.name} เด่นกว่าในเรื่อง: ${la.join(", ")}`);
  if (lb.length) summary.push(`${B.name} เด่นกว่าในเรื่อง: ${lb.join(", ")}`);
  const neutral = items.filter((h) => h.winnerName == null).slice(0, 3).map((h) => h.label);
  if (neutral.length) summary.push(`ต่างกันมากแต่ไม่มีฝั่งที่ "ดีกว่า" ตายตัว (ชวนคุยว่าเกิดจากอะไร): ${neutral.join(", ")}`);
  if (summary.length === 0) summary.push("สองสาขาใกล้เคียงกันในทุกพารามิเตอร์ที่เทียบ (ต่างกันไม่ถึงเกณฑ์ที่ควรสังเกต)");
  return { highlights, summary };
}

// ── Database-backed entry point ─────────────────────────────────────────────

export type ComparePeriodInput = { kind: "month"; ym: string } | { kind: "week"; date: string };

function mondayOf(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const dow = d.getUTCDay();
  d.setUTCDate(d.getUTCDate() - (dow === 0 ? 6 : dow - 1));
  return d.toISOString().slice(0, 10);
}
const addDays = (iso: string, n: number): string => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const TH_MONTHS = ["", "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const thDate = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return `${d} ${TH_MONTHS[m]} ${y + 543}`; };

export function compareRange(p: ComparePeriodInput, todayIso: string): InsightRange {
  if (p.kind === "month") return insightRangeFor("month", Number(p.ym.slice(0, 4)), Number(p.ym.slice(5, 7)), todayIso);
  const mon = mondayOf(p.date), sun = addDays(mon, 6);
  return { period: "week", start: mon, end: sun, prevStart: addDays(mon, -7), prevEnd: addDays(mon, -1), rangeLabel: `${thDate(mon)} – ${thDate(sun)}`, prevLabel: "เทียบสัปดาห์ก่อน", nowLabel: "สัปดาห์นี้" };
}

function snapshot(ref: BranchRef, range: InsightRange): BranchSnapshot {
  const totals = rangeSalesTotals(ref.id, range.start, range.end);
  const prevTotals = rangeSalesTotals(ref.id, range.prevStart, range.prevEnd);
  let target: BranchSnapshot["target"] = null;
  if (range.period === "month") {
    const ym = range.start.slice(0, 7);
    const t = effectiveMonthlyTarget(ref.id, ym).target;
    if (t > 0 && totals.days > 0) {
      const tp = targetProgress(t, totals.nett, Number(range.end.slice(8, 10)), Number(ym.slice(0, 4)), Number(ym.slice(5, 7)));
      target = { target: t, projectedPct: tp ? tp.projectedPct : null, pctOfTarget: tp ? tp.pctOfTarget : null };
    } else if (t > 0) target = { target: t, projectedPct: null, pctOfTarget: null };
  }
  const topItems = menuRange(ref.id, range.start, range.end, "item").slice(0, 8).map((m) => ({ name: m.name, nett: m.nett }));
  return { ref, totals, prevTotals, bundle: insightBundle(ref.id, range), target, topItems };
}

export function compareBranches(a: BranchRef, b: BranchRef, p: ComparePeriodInput, todayIso: string): BranchComparison {
  const range = compareRange(p, todayIso);
  return buildComparison(range, snapshot(a, range), snapshot(b, range));
}
