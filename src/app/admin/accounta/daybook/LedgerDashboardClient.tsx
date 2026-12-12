"use client";

import { Fragment, useState, useTransition, useEffect, useRef, useMemo } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { apiUrl } from "@/lib/url";
import { fmtMoney, grpMoney, parseMoney } from "@/lib/format";
import PinPromptModal from "@/app/components/PinPromptModal";
import Combobox, { type ComboOption } from "@/app/components/Combobox";
import ExpenseEditModal, { type EditableExpense } from "./ExpenseEditModal";
import { MoveLink } from "../MoveBranch";
import IncomeEditModal, { type EditableIncome } from "./IncomeEditModal";
import { STARTUP_CATEGORY_LABEL } from "@/lib/feasibility";
import Select from "@/app/components/Select";
import ActionBar from "@/app/components/ActionBar";
import { useConfirm } from "@/app/components/useConfirm";

// grpMoney / parseMoney now shared from @/lib/format (separators in every money input).

type LedgerPeriod = "week" | "month" | "year";

type CatItem = {
  code: string | null; name: string; spent: number;
  pct: number | null; targetMin: number | null; targetMax: number | null;
  status: "over" | "under" | "ok" | "na";
};
type Dash = {
  period: LedgerPeriod; start: string; end: string; label: string;
  revenue: number; salesRevenue: number; financing: number; expense: number; net: number;
  inputVat: number; outputVat: number; vatPayable: number; vatRegistered: boolean;
  costRule?: { pending?: { colTotal: number; cogTotal: number } };
  daysWithRevenue: number; avgPerDay: number; avgWeekday: number; avgWeekend: number;
  salesPerBillMonth: number | null; salesPerBillYear: number | null;
  forecast: number | null; categories: CatItem[]; uncategorized: number;
  periodShifts: Array<{ id: number; billDate: string; vendor: string; category: string; amount: number; counted: number; periodStart: string | null; periodEnd: string | null; kind: "payroll" | "payout" | "other" }>;
  dailyRows: Array<{ date: string; revenue: number; financing: number; expense: number; net: number; balance: number; billCount: number | null }>;
  incomeByChannel: Array<{ channel: string; amount: number }>;
  incomeRows: Array<{ date: string; channel: string; amount: number; ar: number; cash: number }>;
  byVendor: Array<{ vendor: string; amount: number }>;
  byPaymentMethod: Array<{ method: string; amount: number }>;
  cashReceived: number;
  outstandingTotal: number;
  outstandingByEntity: Array<{ channel: string; amount: number; count: number }>;
};
type MonthlyRow = { month: number; revenue: number; expense: number; profit: number };
type Payables = { whtUnpaid: number; ssoUnpaid: number; branchUnpaidTotal: number; branchUnpaidCount: number };
type CashAccount = { id: number; name: string; type: string; bank_label: string | null; balance: number; balance_as_of: string | null; company_wide: boolean };
export type LedgerExpenseRow = {
  id: number; bill_date: string; vendor_name: string | null; invoice_no: string | null; doc_type: string | null;
  category: string | null; amount_total: number; vat_amount: number;
  payment_status: "paid" | "unpaid"; has_doc: boolean; due_date: string | null;
  // extra fields so the in-page edit modal has the full row (owner 2026-06-29)
  capex_bucket: string | null; description: string | null; has_tax_invoice: boolean;
  wht_rate: number; awaiting_doc: boolean; is_fixed: boolean; due_mode: string | null;
  payment_method: string | null; paid_date: string | null;
  branch_id: number | null; company_id: number | null;
};
// Raw income row (matches /api/accounta/income) — id + source let the inline
// daybook detail edit manual rows while leaving shift-close rows read-only.
type IncomeDayRow = {
  id: number; branch_id: number | null; company_id: number | null;
  income_date: string; channel: string | null; amount: number; note: string | null;
  source: string; is_outstanding: number; settled_date: string | null;
  is_vat?: number; is_revenue?: number;
};
// Pending scanned-bill draft the รายจ่าย panel can pull in (owner 2026-06-25).
type DraftLite = {
  id: number; vendor_name: string | null; category: string | null;
  amount_total: number; has_tax_invoice: boolean; payment_status: "paid" | "unpaid";
  has_doc: boolean; doc_mime: string | null; bill_date: string;
};

// Vendor picker option — name is shown/saved; tax_id is searchable + shown muted.
// last_bill = the vendor's most-recent bill snapshot, prefilled into the expense
// form when the vendor is picked (owner 2026-07-24).
type VendorOpt = {
  name: string; tax_id: string | null; last_description?: string | null;
  last_bill?: {
    category: string | null; description: string | null; doc_type: string | null;
    payment_method: string | null; payment_status: string;
    has_tax_invoice: number; wht_rate: number; is_fixed: number;
    due_mode: string | null; capex_bucket: string | null;
  } | null;
};

const WEEKDAY_TH = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];

// Remittances to the authorities that payroll posts automatically (owner
// 2026-09-02): they are booked on the pay date, but the actual นำส่ง (remit)
// date is a different day. While still unpaid we flag them so the admin
// remembers to set the real date via "จ่ายแล้ว" — the amount is already correct.
const REMIT_CATEGORIES = new Set(["ประกันสังคม", "ภาษีหัก ณ ที่จ่าย"]);

// Next occurrence of `weekday` (0=Sun..6=Sat) on or after `isoDate` (YYYY-MM-DD).
// "จ่ายตามรอบบริษัท": a credit bill with no explicit due date defaults to the
// company's weekly pay day. Same weekday as the bill date → that day.
function nextPayDate(isoDate: string, weekday: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const add = (weekday - dt.getUTCDay() + 7) % 7;
  dt.setUTCDate(dt.getUTCDate() + add);
  return dt.toISOString().slice(0, 10);
}

// Build Combobox options so the field matches on name OR 13-digit tax id
// (with or without dashes). The name is what gets stored.
function vendorOptions(vendors: VendorOpt[]): ComboOption[] {
  return vendors.map((v) => {
    const digits = (v.tax_id ?? "").replace(/\D/g, "");
    return {
      value: v.name,
      hint: v.tax_id ?? undefined,
      search: `${v.name} ${v.tax_id ?? ""} ${digits}`
    };
  });
}

const PERIOD_LABEL: Record<LedgerPeriod, string> = { week: "สัปดาห์", month: "เดือน", year: "ปี" };

function shiftAnchor(anchor: string, period: LedgerPeriod, dir: 1 | -1): string {
  const [y, m, d] = anchor.split("-").map(Number);
  if (period === "year") return `${y + dir}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  if (period === "month") {
    const nd = new Date(Date.UTC(y, m - 1 + dir, 15));
    return `${nd.getUTCFullYear()}-${String(nd.getUTCMonth() + 1).padStart(2, "0")}-15`;
  }
  return new Date(Date.UTC(y, m - 1, d) + dir * 7 * 86400_000).toISOString().slice(0, 10);
}

const TH_DOW_FULL = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
const TH_MON_FULL = ["", "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const thShort = (iso: string) => { const [, m, d] = iso.split("-").map(Number); return `${d} ${TH_MON_FULL[m]}`; };
// ISO-8601 week number (Mon-start) of a YYYY-MM-DD date — for "สัปดาห์ที่ x".
function isoWeekNo(isoDate: string): number {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - ((dt.getUTCDay() + 6) % 7) + 3); // Thursday of this week
  const firstThu = new Date(Date.UTC(dt.getUTCFullYear(), 0, 4));
  firstThu.setUTCDate(firstThu.getUTCDate() - ((firstThu.getUTCDay() + 6) % 7) + 3);
  return 1 + Math.round((dt.getTime() - firstThu.getTime()) / 604800000);
}
// Date range of a week, e.g. "14 – 20 มิถุนายน 2570" — collapses the month/year
// when the week sits inside one month; expands when it straddles months/years.
function weekDateRange(start: string, end: string): string {
  const [sy, sm, sd] = start.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  const beS = `พ.ศ. ${sy + 543}`, beE = `พ.ศ. ${ey + 543}`;
  if (sy === ey && sm === em) return `${sd} – ${ed} ${TH_MON_FULL[sm]} ${beE}`;
  if (sy === ey) return `${sd} ${TH_MON_FULL[sm]} – ${ed} ${TH_MON_FULL[em]} ${beE}`;
  return `${sd} ${TH_MON_FULL[sm]} ${beS} – ${ed} ${TH_MON_FULL[em]} ${beE}`;
}
// Full Thai date, e.g. "วันพุธที่ 27 พฤษภาคม 2569" (owner 2026-06-22 — no abbreviations).
function fmtDayLabel(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dow = TH_DOW_FULL[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `วัน${dow}ที่ ${d} ${TH_MON_FULL[m]} พ.ศ. ${y + 543}`;
}

const CAT_STATUS = {
  over: { c: "text-rose-600", t: "เกินเป้า" },
  under: { c: "text-emerald-600", t: "ต่ำกว่าเป้า" },
  ok: { c: "text-slate-600", t: "อยู่ในเป้า" },
  na: { c: "text-slate-400", t: "—" }
} as const;

// Donut palette (income channels / expense categories). Stable order so the
// same slice keeps the same colour across renders.
const DONUT_COLORS = ["#10b981", "#3b82f6", "#6366f1", "#f59e0b", "#ec4899", "#14b8a6", "#a855f7", "#94a3b8"];

// Compact money label for the chart axis/bars: 232000 → "232k", 1.5e6 → "1.5M".
function fmtK(v: number): string {
  const a = Math.abs(v);
  if (a >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (a >= 1_000) return `${Math.round(v / 1_000)}k`;
  return String(Math.round(v));
}
// Round a value up to a clean 1/2/2.5/5/10 × 10ⁿ for tidy gridline labels.
function niceTop(v: number): number {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  const m = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return m * p;
}
// Smooth (Catmull-Rom → bezier) path through points, so the profit line flows
// instead of zig-zagging. Gentle tension to avoid big overshoot on spikes.
function smoothPath(pts: Array<{ x: number; y: number }>, tension = 0.16): string {
  if (pts.length === 0) return "";
  if (pts.length < 3) return pts.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const d = [`M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    const c1x = p1.x + (p2.x - p0.x) * tension;
    const c1y = p1.y + (p2.y - p0.y) * tension;
    const c2x = p2.x - (p3.x - p1.x) * tension;
    const c2y = p2.y - (p3.y - p1.y) * tension;
    d.push(`C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`);
  }
  return d.join(" ");
}

type ComboPoint = { key: string; label: string; revenue: number; financing: number; expense: number; profit: number; tip: string };

// Revenue/expense bars + value labels + thin profit line — pure SVG (no chart
// lib), "style C" (owner 2026-06-23). Period-aware (owner 2026-06-25): year →
// one bar per month, month/week → one bar per day. Value labels only show when
// the bars are few enough not to crowd; x-labels thin out for long series.
function ComboChart({ points }: { points: ComboPoint[] }) {
  const W = 900, Lm = 40, H = 132, padTop = 16, padBottom = 4, labelBand = 24;
  const plotW = W - Lm;
  const n = Math.max(points.length, 1);
  const maxV = Math.max(...points.map((m) => m.revenue + m.financing), ...points.map((m) => m.expense), ...points.map((m) => m.profit), 0);
  const minV = Math.min(...points.map((m) => m.profit), 0);
  const top = niceTop(maxV);
  const bottom = minV < 0 ? -niceTop(-minV) : 0;
  const span = top - bottom || 1;
  const mapY = (v: number) => padTop + ((top - v) / span) * (H - padTop - padBottom);
  const zeroY = mapY(0);
  const colW = plotW / n;
  const barW = Math.min(13, Math.max(2.5, colW / 3.4));
  const N = 4;
  const ticks = Array.from({ length: N + 1 }, (_, i) => bottom + (span * i) / N);
  const linePoints = points.map((m, i) => ({ x: Lm + i * colW + colW / 2, y: mapY(m.profit) }));
  const lineD = smoothPath(linePoints);
  const areaD = linePoints.length
    ? `${lineD} L${linePoints[linePoints.length - 1].x.toFixed(1)},${zeroY.toFixed(1)} L${linePoints[0].x.toFixed(1)},${zeroY.toFixed(1)} Z`
    : "";
  const showValues = n <= 14;            // skip per-bar value labels for long series
  const showDots = n <= 14;              // dots clutter a long daily series
  const stride = Math.ceil(n / 13);      // keep ~13 x-axis labels at most
  const [hover, setHover] = useState<number | null>(null);
  return (
    <svg viewBox={`0 0 ${W} ${H + labelBand}`} preserveAspectRatio="xMidYMid meet" role="img"
      aria-label="กราฟรายรับ รายจ่าย และกำไร"
      style={{ display: "block", width: "100%", height: "auto", aspectRatio: `${W} / ${H + labelBand}`, maxHeight: 260 }}>
      <defs>
        <linearGradient id="profitFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#6366f1" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#6366f1" stopOpacity="0" />
        </linearGradient>
      </defs>
      {/* Y gridlines + labels */}
      {ticks.map((t, i) => {
        const y = mapY(t);
        return (
          <g key={i}>
            <line x1={Lm} y1={y} x2={W} y2={y} stroke={t === 0 && bottom < 0 ? "#cbd5e1" : "#eef2f7"} strokeWidth={1} />
            <text x={Lm - 5} y={y + 3} textAnchor="end" fontSize={8} fill="#94a3b8">{fmtK(t)}</text>
          </g>
        );
      })}
      {/* Bars + value label on revenue */}
      {points.map((m, i) => {
        const cx = Lm + i * colW + colW / 2;
        const rY = mapY(m.revenue), eY = mapY(m.expense);
        const fTopY = mapY(m.revenue + m.financing);   // financing stacks on top of sales
        const inX = cx - barW - 1;                       // money-in bar (sales + financing)
        return (
          <g key={m.key}>
            <rect x={inX} y={Math.min(rY, zeroY)} width={barW} height={Math.abs(zeroY - rY)} rx={3} fill="#10b981" opacity={0.92}>
              <title>{`${m.tip} ยอดขาย ฿${fmtMoney(m.revenue)}`}</title>
            </rect>
            {m.financing > 0 && (
              <rect x={inX} y={fTopY} width={barW} height={Math.max(0, rY - fTopY)} rx={3} fill="#38bdf8" opacity={0.9}>
                <title>{`${m.tip} เงินกู้/เงินเข้าอื่น ฿${fmtMoney(m.financing)}`}</title>
              </rect>
            )}
            <rect x={cx + 1} y={Math.min(eY, zeroY)} width={barW} height={Math.abs(zeroY - eY)} rx={3} fill="#f5c97a">
              <title>{`${m.tip} รายจ่าย ฿${fmtMoney(m.expense)}`}</title>
            </rect>
            {showValues && m.revenue + m.financing > 0 && (
              <text x={cx - barW / 2 - 0.5} y={fTopY - 3} textAnchor="middle" fontSize={7.5} fontWeight={600} fill="#0F6E56">{fmtK(m.revenue + m.financing)}</text>
            )}
            {(i % stride === 0 || i === n - 1) && (
              <text x={cx} y={H + 17} fontSize={n > 16 ? 9 : 11} fontWeight={600} fill="#475569" textAnchor="middle">{m.label}</text>
            )}
          </g>
        );
      })}
      {/* Soft profit area + smooth line + dots (dots only when few points) */}
      {areaD && <path d={areaD} fill="url(#profitFill)" stroke="none" />}
      <path d={lineD} fill="none" stroke="#6366f1" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      {showDots && points.map((m, i) => (
        <circle key={m.key} cx={Lm + i * colW + colW / 2} cy={mapY(m.profit)} r={2} fill="#6366f1" />
      ))}
      {/* Hover layer: full-column capture + a value tooltip for the pointed day */}
      {points.map((m, i) => (
        <rect key={`h${m.key}`} x={Lm + i * colW} y={padTop} width={colW} height={H - padTop} fill="transparent"
          onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover((h) => (h === i ? null : h))} />
      ))}
      {hover != null && points[hover] && (() => {
        const m = points[hover];
        const cx = Lm + hover * colW + colW / 2;
        const hasFin = m.financing > 0;
        const boxH = hasFin ? 68 : 56;
        const boxW = 160, by = 4;
        const bx = Math.min(Math.max(cx - boxW / 2, Lm), W - boxW);
        let yy = by + 28;
        return (
          <g pointerEvents="none">
            <line x1={cx} y1={padTop} x2={cx} y2={H} stroke="#94a3b8" strokeWidth={1} strokeDasharray="3 3" />
            <rect x={bx} y={by} width={boxW} height={boxH} rx={5} fill="#1e293b" opacity={0.95} />
            <text x={bx + 8} y={by + 15} fontSize={9} fontWeight={700} fill="#ffffff">{m.tip}</text>
            <text x={bx + 8} y={yy} fontSize={8.5} fill="#6ee7b7">ยอดขาย ฿{fmtMoney(m.revenue)}</text>
            {hasFin && (<text x={bx + 8} y={(yy += 11)} fontSize={8.5} fill="#7dd3fc">เงินกู้/เงินเข้าอื่น ฿{fmtMoney(m.financing)}</text>)}
            <text x={bx + 8} y={(yy += 11)} fontSize={8.5} fill="#fcd34d">รายจ่าย ฿{fmtMoney(m.expense)}</text>
            <text x={bx + 8} y={(yy += 11)} fontSize={8.5} fill="#c7d2fe">กำไร ฿{fmtMoney(m.profit)}</text>
          </g>
        );
      })()}
    </svg>
  );
}

// All YYYY-MM-DD dates in [start, end] inclusive (for the per-day chart axis).
function enumerateDays(start: string, end: string): string[] {
  const out: string[] = [];
  const [ys, ms, ds] = start.split("-").map(Number);
  const [ye, me, de] = end.split("-").map(Number);
  let t = Date.UTC(ys, ms - 1, ds);
  const tEnd = Date.UTC(ye, me - 1, de);
  let guard = 0;
  while (t <= tEnd && guard++ < 400) {
    out.push(new Date(t).toISOString().slice(0, 10));
    t += 86400_000;
  }
  return out;
}

// Donut chart — pure SVG. items already sorted desc; colour by index.
function Donut({ items }: { items: Array<{ label: string; amount: number }> }) {
  const size = 132, sw = 16, r = size / 2 - sw / 2, cx = size / 2, cy = size / 2;
  const circ = 2 * Math.PI * r;
  const total = items.reduce((s, d) => s + d.amount, 0);
  let offset = 0;
  return (
    <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} className="shrink-0" role="img"
      aria-label="แผนภูมิวงกลมสัดส่วน">
      <circle cx={cx} cy={cy} r={r} fill="none" stroke="#f1f5f9" strokeWidth={sw} />
      {total > 0 && items.map((d, i) => {
        const len = (d.amount / total) * circ;
        const seg = (
          <circle key={i} cx={cx} cy={cy} r={r} fill="none" stroke={DONUT_COLORS[i % DONUT_COLORS.length]}
            strokeWidth={sw} strokeDasharray={`${len} ${circ - len}`} strokeDashoffset={-offset}
            transform={`rotate(-90 ${cx} ${cy})`}>
            <title>{`${d.label}: ฿${fmtMoney(d.amount)}`}</title>
          </circle>
        );
        offset += len;
        return seg;
      })}
    </svg>
  );
}

// Inline drill-down under a day row (owner 2026-06-24): the two-sided ledger
// for one day — รายรับ (per-channel, manual rows editable in place) on the left,
// รายจ่าย on the right, day totals beneath. shift-close income mirrors the
// daily close report and stays read-only here (edit it at ยอดขายรายวัน).
function DayDetail({
  date, rows, loading, err, expenses, channels, categories, branchId, companyId, billCount,
  draftExpenses, expenseVendors, payCycleWeekday, onChanged, removeExpense, onEditExpense, onEditIncome,
  onAddExpense, onAddIncome, busyExpenseId
}: {
  date: string;
  rows: IncomeDayRow[] | undefined;
  loading: boolean;
  err: string | null;
  expenses: LedgerExpenseRow[];
  channels: Array<{ id: number; name: string }>;
  categories: Array<{ code: string | null; name: string }>;
  branchId: number;
  companyId: number | null;
  billCount: number | null;
  draftExpenses: DraftLite[];
  expenseVendors: VendorOpt[];
  payCycleWeekday: number;
  onChanged: () => void;
  removeExpense: (e: LedgerExpenseRow) => void;
  onEditExpense: (e: LedgerExpenseRow) => void;
  onEditIncome: (r: IncomeDayRow) => void;
  onAddExpense: () => void;
  onAddIncome: () => void;
  busyExpenseId: number | null;
}) {
  const { confirm, ConfirmDialog } = useConfirm();
  // Bangkok today — for measuring whether a credit bill is past due / due today.
  const todayStr = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const [editId, setEditId] = useState<number | null>(null);
  const [editAmt, setEditAmt] = useState("");
  const [savingId, setSavingId] = useState<number | null>(null);
  const [addChannel, setAddChannel] = useState(channels[0]?.name ?? "");
  const [addAmt, setAddAmt] = useState("");
  const [adding, setAdding] = useState(false);
  const [rowErr, setRowErr] = useState<string | null>(null);
  // รายจ่าย quick-add (vendor + category + amount + VAT + paid/unpaid)
  const [expVendor, setExpVendor] = useState("");
  const [expCategory, setExpCategory] = useState("");
  const [expAmt, setExpAmt] = useState("");
  const [expVat, setExpVat] = useState(false);
  const [expWht, setExpWht] = useState("0");   // หัก ณ ที่จ่าย rate on the quick-add
  const [expAwaitDoc, setExpAwaitDoc] = useState(false);  // ยังไม่ได้รับเอกสาร
  const [expUnpaid, setExpUnpaid] = useState(false);
  // Credit-bill due date: "cycle" = บริษัทจ่ายตามรอบ (วันจ่ายถัดไป) | "date" = ระบุวันเอง
  const [expDueMode, setExpDueMode] = useState<"cycle" | "date" | "on_receipt">("cycle");
  const [expDueDate, setExpDueDate] = useState("");
  const [expAdding, setExpAdding] = useState(false);
  const expPrefilledRef = useRef<string | null>(null);

  // Prefill the quick-add fields from a vendor's most-recent bill when picked
  // (owner 2026-07-24) — only the amount is left to type. Fires once per match.
  function onExpVendorChange(v: string) {
    setExpVendor(v);
    const m = expenseVendors.find((x) => x.name.trim().toLowerCase() === v.trim().toLowerCase());
    if (!m || m.name === expPrefilledRef.current) return;
    expPrefilledRef.current = m.name;
    const lb = m.last_bill;
    if (!lb) return;
    if (lb.category != null) setExpCategory(lb.category);
    setExpVat(!!lb.has_tax_invoice);
    setExpWht(String(lb.wht_rate ?? 0));
    const unpaid = lb.payment_status === "unpaid";
    setExpUnpaid(unpaid);
    if (unpaid && lb.due_mode) {
      const dm = lb.due_mode as "on_receipt" | "cycle" | "date";
      setExpDueMode(dm);
      if (dm === "date") setExpDueDate("");
    }
  }
  const [expErr, setExpErr] = useState<string | null>(null);
  // Add-rows are hidden until the user taps "+ เพิ่ม" (owner 2026-07-03) — press
  // add first, then fill; don't show a pre-filled form to edit later.
  const [showIncAdd, setShowIncAdd] = useState(false);
  const [showExpAdd, setShowExpAdd] = useState(false);
  const [pinRow, setPinRow] = useState<IncomeDayRow | null>(null); // auto row pending PIN-delete
  const [draftPickerOpen, setDraftPickerOpen] = useState(false);
  const [fromDraft, setFromDraft] = useState<DraftLite | null>(null); // pulling a scanned draft
  // Mark-a-credit-bill-paid inline form: which row + the chosen cash-out date.
  const [payId, setPayId] = useState<number | null>(null);
  const [payDate, setPayDate] = useState("");
  const [payBusy, setPayBusy] = useState(false);

  function openPay(e: LedgerExpenseRow) {
    // Default the cash-out date to today (you're usually marking a bill paid now);
    // editable, and the API rejects a future date.
    const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    setPayId(e.id); setPayDate(today); setExpErr(null);
  }
  async function confirmPay() {
    if (payId == null) return;
    setPayBusy(true); setExpErr(null);
    try {
      const res = await fetch(apiUrl(`/api/accounta/expenses/${payId}/pay`), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paid_date: payDate || undefined })
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setExpErr(j.message || "บันทึกการจ่ายไม่สำเร็จ"); return; }
      setPayId(null); onChanged();
    } finally { setPayBusy(false); }
  }

  function pickDraft(d: DraftLite) {
    setExpVendor(d.vendor_name || "");
    setExpCategory(d.category || "");
    setExpAmt(d.amount_total > 0 ? grpMoney(String(d.amount_total)) : "");
    setExpVat(d.has_tax_invoice);
    setExpUnpaid(d.payment_status === "unpaid");
    setFromDraft(d);
    setDraftPickerOpen(false);
    setExpErr(null);
  }
  function clearDraft() {
    setFromDraft(null);
    setExpVendor(""); setExpCategory(""); setExpAmt(""); setExpVat(false); setExpWht("0"); setExpAwaitDoc(false); setExpUnpaid(false);
    setExpDueMode("cycle"); setExpDueDate("");
  }

  // Insertion order: earliest added on top, latest at the bottom (owner 2026-06-25).
  const allRows = (rows ?? []).slice().sort((a, b) => a.id - b.id);
  const isChannelled = (r: IncomeDayRow) => !!(r.channel && r.channel.trim());
  // Supersede rule (owner 2026-06-25): once a day has a per-channel breakdown,
  // the channel-less close lump is redundant — hide it + drop it from the sum so
  // the breakdown REPLACES it (no double-count, and it's harmless if it regenerates).
  const hasBreakdown = allRows.some(isChannelled);
  const inc = hasBreakdown
    ? allRows.filter((r) => !(r.source === "shift_close" && !isChannelled(r)))
    : allRows;
  const usedChannels = new Set(inc.map((r) => (r.channel || "").trim()).filter(Boolean));
  const availableChannels = channels.filter((c) => !usedChannels.has(c.name));
  const incTotal = inc.reduce((s, r) => s + r.amount, 0);
  const incAR = inc.reduce((s, r) => s + (r.is_outstanding ? r.amount : 0), 0);
  const incCash = incTotal - incAR;
  const expTotal = expenses.reduce((s, e) => s + e.amount_total, 0);
  const net = incTotal - expTotal;

  // Group รายจ่าย by category so a shared category shows once (owner 2026-06-25).
  const expGroups = (() => {
    const order: string[] = [];
    const m = new Map<string, LedgerExpenseRow[]>();
    for (const e of expenses) {
      const k = e.category || "ไม่ระบุหมวด";
      if (!m.has(k)) { m.set(k, []); order.push(k); }
      m.get(k)!.push(e);
    }
    return order.map((cat) => {
      const grp = m.get(cat)!;
      return { cat, rows: grp, subtotal: grp.reduce((s, e) => s + e.amount_total, 0) };
    });
  })();

  async function saveAmount(r: IncomeDayRow) {
    const amt = parseMoney(editAmt);
    if (!Number.isFinite(amt) || amt <= 0) { setRowErr("กรอกยอดเงินให้ถูกต้อง"); return; }
    setSavingId(r.id); setRowErr(null);
    try {
      const res = await fetch(apiUrl(`/api/accounta/income/${r.id}`), {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          branch_id: r.branch_id, company_id: r.company_id, income_date: r.income_date,
          channel: r.channel, amount: amt, note: r.note
        })
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setRowErr(j.message || "บันทึกไม่สำเร็จ"); return; }
      setEditId(null); onChanged();
    } finally { setSavingId(null); }
  }

  async function del(r: IncomeDayRow) {
    const ok = await confirm({ title: "ยืนยันการลบ", body: `ลบรายรับ ${r.channel ?? ""} ฿${fmtMoney(r.amount)} ?`, confirmLabel: "ลบ", cancelLabel: "ยกเลิก", variant: "danger" });
    if (ok === null) return;
    setSavingId(r.id); setRowErr(null);
    try {
      const res = await fetch(apiUrl(`/api/accounta/income/${r.id}`), { method: "DELETE" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setRowErr(j.message || "ลบไม่สำเร็จ"); return; }
      onChanged();
    } finally { setSavingId(null); }
  }

  // Auto (Check list หลังเลิกงาน) row → confirm with a PIN before deleting.
  async function delAuto(pin: string): Promise<{ ok: true } | { ok: false; message: string }> {
    const r = pinRow;
    if (!r) return { ok: false, message: "ไม่พบรายการ" };
    const res = await fetch(apiUrl(`/api/accounta/income/${r.id}?pin=${encodeURIComponent(pin)}`), { method: "DELETE" });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.ok) return { ok: false, message: j.message === undefined ? "ลบไม่สำเร็จ" : (j.error === "pin_required" ? "PIN ไม่ถูกต้อง" : j.message) };
    setPinRow(null); onChanged();
    return { ok: true };
  }

  async function add() {
    const amt = parseMoney(addAmt);
    if (!Number.isFinite(amt) || amt <= 0) { setRowErr("กรอกยอดเงินให้ถูกต้อง"); return; }
    setAdding(true); setRowErr(null);
    try {
      const res = await fetch(apiUrl("/api/accounta/income"), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          branch_id: branchId, company_id: null, income_date: date,
          channel: addChannel || null, amount: amt, note: null
        })
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setRowErr(j.message || "เพิ่มไม่สำเร็จ"); return; }
      setAddAmt(""); onChanged();
    } finally { setAdding(false); }
  }

  async function addExpense() {
    const amt = parseMoney(expAmt);
    if (!Number.isFinite(amt) || amt <= 0) { setExpErr("กรอกยอดเงินให้ถูกต้อง"); return; }
    setExpAdding(true); setExpErr(null);
    const dueDate = expUnpaid
      ? (expDueMode === "on_receipt" ? null : expDueMode === "date" ? (expDueDate || null) : nextPayDate(date, payCycleWeekday))
      : null;
    const body = {
      branch_id: branchId, company_id: companyId, bill_date: date,
      vendor_name: expVendor.trim() || null, category: expCategory || null,
      amount_total: amt, has_tax_invoice: expVat,
      wht_rate: Number(expWht) || 0,
      awaiting_doc: expAwaitDoc,
      payment_status: expUnpaid ? "unpaid" : "paid",
      paid_date: expUnpaid ? null : date,
      due_date: dueDate,
      due_mode: expUnpaid ? expDueMode : null
    };
    try {
      if (fromDraft != null) {
        // Pulling a scanned draft → update it with the reviewed fields then post
        // it (keeps the attached document; no duplicate row).
        const pr = await fetch(apiUrl(`/api/accounta/expenses/${fromDraft.id}`), {
          method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
        });
        const pj = await pr.json().catch(() => ({}));
        if (!pr.ok || !pj.ok) { setExpErr(pj.message || "บันทึกไม่สำเร็จ"); return; }
        const cr = await fetch(apiUrl(`/api/accounta/expenses/${fromDraft.id}/confirm`), { method: "POST" });
        const cj = await cr.json().catch(() => ({}));
        if (!cr.ok || !cj.ok) { setExpErr(cj.message || "ยืนยันลงบัญชีไม่สำเร็จ"); return; }
      } else {
        const res = await fetch(apiUrl("/api/accounta/expenses"), {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok || !j.ok) { setExpErr(j.message || "เพิ่มไม่สำเร็จ"); return; }
      }
      setFromDraft(null);
      setExpVendor(""); setExpAmt(""); setExpVat(false); setExpWht("0"); setExpAwaitDoc(false); setExpUnpaid(false); setExpCategory("");
      setExpDueMode("cycle"); setExpDueDate(""); onChanged();
    } finally { setExpAdding(false); }
  }

  return (
    <div className="space-y-3 px-1 py-2">
      {ConfirmDialog}
      {rowErr && <p className="text-xs text-rose-600">{rowErr}</p>}
      {err && <p className="text-xs text-rose-600">{err}</p>}
      <div className="relative grid grid-cols-1 lg:grid-cols-2 gap-3 lg:gap-7 items-start">
        {/* Centre rule — ledger / T-account look between รายรับ | รายจ่าย */}
        <div className="hidden lg:block absolute left-1/2 top-1 bottom-1 -translate-x-1/2 border-l border-slate-300" aria-hidden />
        {/* รายรับ — per-channel, manual rows editable */}
        <div className="rounded-lg border border-emerald-100 overflow-hidden">
          <div className="bg-emerald-50 px-3 py-1.5 text-[11px] font-bold text-emerald-800">รายรับ (แยกช่องทาง)</div>
          <table className="w-full text-sm tabular-nums">
            <tbody>
              {loading && inc.length === 0 ? (
                <tr><td className="px-3 py-2 text-xs text-slate-400">กำลังโหลด…</td></tr>
              ) : inc.length === 0 ? (
                <tr><td className="px-3 py-2 text-xs text-slate-400">ไม่มีรายรับในวันนี้</td></tr>
              ) : inc.map((r) => {
                const auto = r.source === "shift_close";
                const editing = editId === r.id;
                return (
                  <tr key={r.id} className="border-b border-slate-50">
                    <td className="py-1 px-2">
                      <div className="text-slate-700 flex items-center gap-1.5 flex-wrap">
                        {r.channel || (auto ? "ยอดขายรวม" : "—")}
                        {auto && <span className="text-[9px] font-normal bg-sky-50 text-sky-700 border border-sky-200 rounded-full px-1.5 py-px">รายการตรวจสอบหลังเลิกงาน</span>}
                        {!!r.is_outstanding && (r.settled_date
                          ? <span className="text-[9px] font-normal bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full px-1.5 py-px">รับชำระแล้ว</span>
                          : <span className="text-[9px] font-normal bg-amber-50 text-amber-700 border border-amber-200 rounded-full px-1.5 py-px">ค้างชำระ</span>)}
                      </div>
                    </td>
                    <td className="py-1 px-2 text-right">
                      {editing ? (
                        <input type="text" inputMode="decimal" autoFocus value={editAmt}
                          onChange={(e) => setEditAmt(grpMoney(e.target.value))}
                          onKeyDown={(e) => { if (e.key === "Enter") saveAmount(r); if (e.key === "Escape") setEditId(null); }}
                          className="input !w-28 !py-1 text-right font-mono" />
                      ) : (
                        <span className="font-mono text-emerald-700">{fmtMoney(r.amount)}</span>
                      )}
                    </td>
                    <td className="py-1 px-2 text-right whitespace-nowrap">
                      {auto ? (
                        <button type="button" onClick={() => { setPinRow(r); setRowErr(null); }} disabled={savingId === r.id}
                          className="text-[11px] text-slate-400 hover:text-rose-600 disabled:opacity-50"
                          title="ยอดนี้มาจากรายการตรวจสอบหลังเลิกงาน — กดแล้วจะให้ใส่ PIN ยืนยัน">ลบออก</button>
                      ) : editing ? (
                        <>
                          <button type="button" onClick={() => saveAmount(r)} disabled={savingId === r.id}
                            className="text-[11px] text-brand hover:underline disabled:opacity-50">บันทึก</button>
                          <button type="button" onClick={() => setEditId(null)}
                            className="text-[11px] text-slate-400 hover:underline ml-2">ยกเลิก</button>
                        </>
                      ) : (
                        <>
                          <MoveLink kind="income" id={r.id} summary={`${r.channel ?? "รายรับ"} ฿${fmtMoney(r.amount)}`} />
                          <button type="button" onClick={() => onEditIncome(r)}
                            className="text-[11px] text-slate-500 hover:text-brand">แก้ไข</button>
                          <button type="button" onClick={() => del(r)} disabled={savingId === r.id}
                            className="text-[11px] text-slate-400 hover:text-rose-600 ml-2 disabled:opacity-50">ลบออก</button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
              {/* add รายรับ — opens the full popup form for this day */}
              <tr className="bg-slate-50/60">
                <td colSpan={3} className="py-2 px-2">
                  <button type="button" onClick={onAddIncome}
                    className="w-full sm:w-auto text-center rounded-full bg-emerald-600 text-white px-4 py-2 text-sm font-medium hover:bg-emerald-700">
                    + เพิ่มรายรับ
                  </button>
                </td>
              </tr>
            </tbody>
            <tfoot><tr className="border-t border-slate-200 font-bold bg-slate-50">
              <td className="py-1 px-2 text-slate-700">รวมรายรับ</td>
              <td className="py-1 px-2 text-right font-mono text-emerald-700">฿{fmtMoney(incTotal)}</td>
              <td className="py-1 px-2 text-right text-[10px] font-normal text-slate-400 whitespace-nowrap">
                {incAR > 0 ? `ค้าง ฿${fmtMoney(incAR)} · เข้าจริง ฿${fmtMoney(incCash)}` : ""}
              </td>
            </tr></tfoot>
          </table>
        </div>

        {/* รายจ่าย */}
        <div className="rounded-lg border border-rose-100 overflow-hidden">
          <div className="bg-rose-50 px-3 py-1.5 flex items-center justify-between">
            <span className="text-[11px] font-bold text-rose-800">รายจ่าย ({expenses.length} รายการ)</span>
            <Link href={`/admin/accounta/expenses?month=${date.slice(0, 7)}`} className="text-[10px] text-brand hover:underline">ไปหน้ารายจ่าย →</Link>
          </div>
          <table className="w-full text-sm tabular-nums">
            <tbody>
              {expenses.length === 0 ? (
                <tr><td className="px-3 py-2 text-xs text-slate-400">ไม่มีรายจ่ายในวันนี้</td></tr>
              ) : expGroups.map((g) => (
                <Fragment key={g.cat}>
                  <tr className="bg-rose-50/40 border-b border-rose-100">
                    <td className="py-1 px-2 text-[11px] font-bold text-rose-800">{g.cat}{g.rows.length > 1 ? ` (${g.rows.length})` : ""}</td>
                    <td className="py-1 px-2 text-right font-mono text-[11px] text-rose-700">{fmtMoney(g.subtotal)}</td>
                    <td />
                  </tr>
                  {g.rows.map((e) => {
                    const unpaid = e.payment_status === "unpaid";
                    // Overdue/due is measured against TODAY (a bill sits under its
                    // bill_date row, but whether it's past due depends on now).
                    const overdue = unpaid && e.due_date != null && e.due_date < todayStr;
                    const dueToday = unpaid && e.due_date != null && e.due_date === todayStr;
                    const isCredit = e.doc_type === "credit_note";
                    const tag = [
                      unpaid ? "ค้างชำระ" : "",
                      isCredit ? "ใบลดหนี้" : "",
                      e.vat_amount !== 0 ? `VAT ฿${fmtMoney(e.vat_amount)}` : ""
                    ].filter(Boolean).join(" · ");
                    return (
                      <tr key={e.id} className="border-b border-slate-50 hover:bg-slate-50/60">
                        <td className="py-1 px-2 pl-5">
                          <div className="text-slate-700 flex items-center gap-1.5 flex-wrap">
                            {e.vendor_name || "—"}
                            {e.capex_bucket && <span className="text-[9px] font-normal bg-violet-50 text-violet-700 border border-violet-200 rounded-full px-1.5 py-px" title="ผูกกับ FEASIBILITY (เงินลงทุนตั้งต้น)">FEASIBILITY · {STARTUP_CATEGORY_LABEL[e.capex_bucket as keyof typeof STARTUP_CATEGORY_LABEL] ?? "ลงทุน"}</span>}
                            {overdue && <span className="text-[9px] font-normal bg-rose-50 text-rose-700 border border-rose-200 rounded-full px-1.5 py-px">เลยกำหนด</span>}
                            {dueToday && <span className="text-[9px] font-normal bg-amber-50 text-amber-700 border border-amber-200 rounded-full px-1.5 py-px">ครบกำหนดวันนี้</span>}
                            {e.awaiting_doc && <span className="text-[9px] font-normal bg-amber-100 text-amber-800 border border-amber-300 rounded-full px-1.5 py-px" title="ยังไม่ได้รับใบเสร็จ/ใบกำกับภาษี">รอเอกสาร</span>}
                            {unpaid && REMIT_CATEGORIES.has(e.category ?? "") && (
                              <span className="text-[9px] font-semibold bg-slate-800 text-amber-200 border border-slate-700 rounded-full px-1.5 py-px"
                                title="ยอดถูกต้องแล้ว แต่วันนำส่งจริงมักไม่ใช่วันจ่ายเงินเดือน — กด &quot;จ่ายแล้ว&quot; เพื่อระบุวันที่นำส่งจริงภายหลัง">
                                รอกำหนดวันนำส่ง
                              </span>
                            )}
                          </div>
                          {tag && <div className="text-[10px] text-slate-400">{tag}{unpaid && e.due_date && !overdue && !dueToday ? ` · ครบกำหนด ${e.due_date}` : ""}</div>}
                          {payId === e.id && (
                            <div className="mt-1 flex items-center gap-1.5">
                              <input type="date" value={payDate}
                                onChange={(ev) => setPayDate(ev.target.value)} className="input !py-0.5 !w-auto text-[11px]" />
                              <button type="button" onClick={confirmPay} disabled={payBusy || !payDate}
                                className="text-[10px] text-white bg-emerald-600 hover:bg-emerald-700 rounded px-2 py-0.5 disabled:opacity-50">ยืนยันจ่าย</button>
                              <button type="button" onClick={() => setPayId(null)} disabled={payBusy}
                                className="text-[10px] text-slate-400 hover:text-slate-600">ยกเลิก</button>
                            </div>
                          )}
                        </td>
                        <td className={`py-1 px-2 text-right font-mono ${isCredit ? "text-emerald-700" : "text-rose-700"}`}>{fmtMoney(e.amount_total)}</td>
                        <td className="py-1 px-2 text-right whitespace-nowrap">
                          {unpaid && payId !== e.id && (
                            <button type="button" onClick={() => openPay(e)} className="text-[11px] font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded px-2 py-0.5 mr-2">จ่ายแล้ว</button>
                          )}
                          {/* Credit notes are created via the dedicated flow (negative row) —
                              editing them through the positive-only expense form would corrupt them. */}
                          {!isCredit && <MoveLink kind="expense" id={e.id} summary={`${e.vendor_name ?? "รายจ่าย"} ฿${fmtMoney(e.amount_total)}`} />}
                          {!isCredit && (
                            <button type="button" onClick={() => onEditExpense(e)} className="text-[10px] text-brand hover:underline mr-2">แก้ไข</button>
                          )}
                          <button type="button" onClick={() => removeExpense(e)} disabled={busyExpenseId === e.id} className="text-[10px] text-rose-500 hover:underline disabled:opacity-50">ลบออก</button>
                        </td>
                      </tr>
                    );
                  })}
                </Fragment>
              ))}
              {/* quick-add an expense for this day — hidden until "+ เพิ่มรายจ่าย" tapped */}
              {!showExpAdd ? (
                <tr className="bg-slate-50/60 border-t border-slate-100">
                  <td colSpan={3} className="px-2 py-2">
                    <button type="button" onClick={onAddExpense}
                      className="w-full sm:w-auto text-center rounded-full bg-rose-600 text-white px-4 py-2 text-sm font-medium hover:bg-rose-700">
                      + เพิ่มรายจ่าย
                    </button>
                    {draftExpenses.length > 0 && (
                      <button type="button" onClick={() => setShowExpAdd(true)}
                        className="block sm:inline-block mt-2 sm:mt-0 sm:ml-3 text-[11px] text-brand hover:underline">
                        ดึงจากเอกสารรอลงบัญชี ({draftExpenses.length})
                      </button>
                    )}
                  </td>
                </tr>
              ) : (
              <tr className="bg-slate-50/60 border-t border-slate-100">
                <td colSpan={3} className="px-2 py-2">
                  {expErr && <p className="text-[11px] text-rose-600 mb-1">{expErr}</p>}
                  {/* pull from scanned-bill drafts */}
                  <div className="mb-1.5">
                    <button type="button" onClick={() => setDraftPickerOpen((v) => !v)}
                      className="text-[11px] text-brand hover:underline disabled:opacity-40" disabled={draftExpenses.length === 0}>
                      ดึงจากเอกสารรอลงบัญชี ({draftExpenses.length})
                    </button>
                    {draftPickerOpen && draftExpenses.length > 0 && (
                      <div className="mt-1 border border-slate-200 rounded-md bg-white max-h-44 overflow-y-auto divide-y divide-slate-50">
                        {draftExpenses.map((d) => (
                          <button type="button" key={d.id} onClick={() => pickDraft(d)}
                            className="w-full text-left px-2 py-1.5 hover:bg-slate-50 flex items-center justify-between gap-2">
                            <span className="text-[11px] text-slate-700 truncate">
                              {d.vendor_name || "— ยังไม่ระบุร้าน —"}
                              <span className="text-slate-400"> · {fmtDayLabel(d.bill_date).replace("วัน", "")}</span>
                              {d.has_doc && <span className="text-brand"> · มีเอกสาร</span>}
                            </span>
                            <span className="text-[11px] font-mono text-rose-700 shrink-0">฿{fmtMoney(d.amount_total)}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {fromDraft != null && (
                      <div className="mt-1 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="text-[10px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-1.5 py-0.5">
                            กำลังลงจากเอกสาร #{fromDraft.id} — ตรวจแล้วกด “ยืนยันลงบัญชี”
                          </span>
                          <div className="flex items-center gap-2">
                            <button type="button" onClick={() => { clearDraft(); setDraftPickerOpen(true); }}
                              className="text-[11px] text-brand hover:underline">เลือกใบอื่น</button>
                            <button type="button" onClick={clearDraft}
                              className="text-[11px] text-rose-500 hover:underline">ยกเลิก</button>
                          </div>
                        </div>
                        {fromDraft.has_doc ? (
                          <div className="rounded-lg border border-slate-200 overflow-hidden bg-slate-100">
                            {(fromDraft.doc_mime ?? "").startsWith("image/") ? (
                              // Fit the whole page in the box first; tap "เต็มจอ" to zoom.
                              <img src={apiUrl(`/api/accounta/expenses/${fromDraft.id}/doc`)} alt="เอกสาร"
                                className="w-full h-[42vh] md:h-[55vh] object-contain" />
                            ) : (
                              <iframe src={apiUrl(`/api/accounta/expenses/${fromDraft.id}/doc#view=FitH`)} title="เอกสาร"
                                className="w-full h-[42vh] md:h-[55vh]" />
                            )}
                            <a href={apiUrl(`/api/accounta/expenses/${fromDraft.id}/doc`)} target="_blank" rel="noreferrer"
                              className="block text-center text-[11px] text-brand hover:underline py-1 border-t border-slate-200 bg-white">เปิดเอกสารเต็มจอ (ซูมได้)</a>
                          </div>
                        ) : (
                          <p className="text-[10px] text-amber-600">เอกสารนี้ไม่มีไฟล์แนบ</p>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Combobox value={expVendor} onChange={onExpVendorChange} options={vendorOptions(expenseVendors)}
                      placeholder="ผู้จำหน่าย / รายการ (พิมพ์ชื่อหรือเลขภาษี)" className="flex-[3] !min-w-[15rem]" inputClassName="!py-1" />
                    <Select value={expCategory} onChange={setExpCategory} title="หมวดหมู่"
                      className="!w-auto !min-w-[5.5rem]" buttonClassName="!py-1" placeholder="หมวด"
                      options={categories.map((c) => ({ value: c.name, label: c.code || c.name }))} />
                    <input type="text" inputMode="decimal" value={expAmt} placeholder="0.00"
                      onChange={(e) => setExpAmt(grpMoney(e.target.value))}
                      onKeyDown={(e) => { if (e.key === "Enter") addExpense(); }}
                      className="input !w-28 !py-1 text-right font-mono" />
                    <label className="flex items-center gap-1 text-[11px] text-slate-500"><input type="checkbox" checked={expVat} onChange={(e) => setExpVat(e.target.checked)} />VAT</label>
                    <label className="flex items-center gap-1 text-[11px] text-slate-500" title="หัก ณ ที่จ่าย">หัก
                      <select value={expWht} onChange={(e) => setExpWht(e.target.value)} className="input !w-auto !py-0.5 !text-[11px]">
                        <option value="0">ไม่หัก</option>
                        <option value="0.01">1%</option>
                        <option value="0.03">3%</option>
                        <option value="0.05">5%</option>
                      </select>
                    </label>
                    <label className="flex items-center gap-1 text-[11px] text-slate-500"><input type="checkbox" checked={expUnpaid} onChange={(e) => setExpUnpaid(e.target.checked)} />ค้างชำระ</label>
                    <label className="flex items-center gap-1 text-[11px] text-amber-700" title="จ่าย/ลงบัญชีก่อน ยังไม่ได้รับใบเสร็จ/ใบกำกับภาษี"><input type="checkbox" checked={expAwaitDoc} onChange={(e) => setExpAwaitDoc(e.target.checked)} />รอเอกสาร</label>
                    <button type="button" onClick={addExpense} disabled={expAdding || !expAmt}
                      className="text-[11px] text-brand hover:underline disabled:opacity-40">{fromDraft != null ? "+ ยืนยันลงบัญชี" : "+ เพิ่ม"}</button>
                  </div>
                  {expUnpaid && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-600">
                      <span className="text-slate-400">ครบกำหนดชำระ</span>
                      <Select value={expDueMode} onChange={(v) => setExpDueMode(v as "cycle" | "date" | "on_receipt")}
                        className="!w-auto !min-w-[12rem]" buttonClassName="!py-1"
                        options={[
                          { value: "on_receipt", label: "ชำระหลังได้รับสินค้า" },
                          { value: "cycle", label: `ตามรอบบริษัท (ทุกวัน${WEEKDAY_TH[payCycleWeekday]})` },
                          { value: "date", label: "ระบุวันเอง" }
                        ]} />
                      {expDueMode === "date" ? (
                        <input type="date" value={expDueDate} onChange={(e) => setExpDueDate(e.target.value)}
                          className="input !py-1 !w-auto" />
                      ) : expDueMode === "cycle" ? (
                        <span className="text-slate-500">→ {fmtDayLabel(nextPayDate(date, payCycleWeekday))}</span>
                      ) : (
                        <span className="text-slate-400">— ไม่มีกำหนด (รอรับของ)</span>
                      )}
                    </div>
                  )}
                  <div className="mt-2 text-right">
                    <button type="button" onClick={() => setShowExpAdd(false)}
                      className="text-[11px] text-slate-400 hover:text-slate-600">ยกเลิก</button>
                  </div>
                </td>
              </tr>
              )}
            </tbody>
            <tfoot><tr className="border-t border-slate-200 font-bold bg-slate-50">
              <td className="py-1 px-2 text-slate-700">รวมรายจ่าย</td>
              <td className="py-1 px-2 text-right font-mono text-rose-700">฿{fmtMoney(expTotal)}</td>
              <td />
            </tr></tfoot>
          </table>
        </div>
      </div>

      {/* Day totals */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
        <div className="text-center"><div className="text-[10px] text-slate-400">รายรับรวม</div><div className="font-mono font-bold text-emerald-700">฿{fmtMoney(incTotal)}</div></div>
        <div className="text-center"><div className="text-[10px] text-slate-400">รายจ่ายรวม</div><div className="font-mono font-bold text-rose-700">฿{fmtMoney(expTotal)}</div></div>
        <div className="text-center"><div className="text-[10px] text-slate-400">กำไร/ขาดทุนวันนี้</div><div className={`font-mono font-bold ${net >= 0 ? "text-slate-800" : "text-rose-600"}`}>{net < 0 ? `(฿${fmtMoney(-net)})` : `฿${fmtMoney(net)}`}</div></div>
        <div className="text-center"><div className="text-[10px] text-slate-400">จำนวนบิลวันนี้</div><div className="font-mono font-bold text-slate-700">{billCount != null ? `${billCount.toLocaleString("en-US")} ใบ` : "—"}</div>{billCount != null && billCount > 0 && <div className="text-[10px] text-slate-400">฿{fmtMoney(incTotal / billCount)}/บิล</div>}</div>
      </div>

      {pinRow && (
        <PinPromptModal
          title="ลบยอดจากรายการตรวจสอบหลังเลิกงาน"
          description={<>ยอด <b>{pinRow.channel || "ยอดขายรวม"} ฿{fmtMoney(pinRow.amount)}</b> มาจากรายงานปิดกะ — ใส่ PIN เพื่อยืนยันการลบ (จะกลับมาอีกถ้าปิดกะวันนี้ใหม่)</>}
          submitLabel="ลบ"
          onSubmit={delAuto}
          onClose={() => setPinRow(null)}
        />
      )}
    </div>
  );
}

// ── ปุ่มเจนบทวิเคราะห์สภาพการเงิน (กูรูการเงินระดับโลก) ──────────────
// นั่งใต้การ์ดโควตาสั่งซื้อ. กดแล้วยิงไป /api/admin/accounta/financial-analysis
// ซึ่งประกอบตัวเลขจริงฝั่งเซิร์ฟเวอร์แล้วให้ Claude เขียนบทวิเคราะห์เป็นภาษาไทย.
function FinancialAnalysisCard({
  period, anchor
}: { period: LedgerPeriod; anchor: string }) {
  const [loading, setLoading] = useState(false);
  const [analysis, setAnalysis] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setLoading(true);
    setError(null);
    setAnalysis("");
    try {
      const res = await fetch(apiUrl("/api/admin/accounta/financial-analysis"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ period, anchor })
      });
      // Errors come back as JSON (before the stream starts); success is a plain
      // text stream we append as it arrives so the analysis "types out".
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => null);
        setError(data?.message ?? "วิเคราะห์ไม่สำเร็จ ลองใหม่อีกครั้ง");
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let acc = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        acc += decoder.decode(value, { stream: true });
        setAnalysis(acc);
      }
      acc += decoder.decode();
      if (!acc.trim()) {
        setAnalysis(null);
        setError("AI ไม่ได้ตอบกลับ ลองใหม่อีกครั้ง");
      } else {
        setAnalysis(acc);
      }
    } catch {
      setError("เชื่อมต่อไม่ได้ ลองใหม่อีกครั้ง");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="rounded-2xl border border-amber-200 bg-gradient-to-br from-amber-50 to-white p-4 sm:p-5 shadow-sm">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-brand/10 text-brand">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-4 w-4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 3v18h18" /><path d="M7 15l4-4 3 3 5-6" />
            </svg>
          </span>
          <div>
            <h2 className="font-bold text-slate-800">บทวิเคราะห์สภาพการเงิน</h2>
            <p className="text-[11px] text-slate-500">ให้ “กูรูการเงินระดับโลก” อ่านตัวเลขรอบนี้แล้วสรุปให้</p>
          </div>
        </div>
        <button
          type="button"
          onClick={run}
          disabled={loading}
          className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-brand px-3 py-1.5 text-sm font-medium text-white shadow-sm hover:opacity-90 disabled:opacity-60"
        >
          {loading ? (
            <>
              <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
              </svg>
              กำลังวิเคราะห์…
            </>
          ) : (
            <>{analysis ? "วิเคราะห์อีกครั้ง" : "วิเคราะห์เลย"}</>
          )}
        </button>
      </div>

      {error && (
        <p className="mt-3 rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-700">{error}</p>
      )}

      {analysis && (
        <div className="mt-3 rounded-lg bg-white/70 border border-amber-100 p-3 sm:p-4">
          <div className="text-[13px] text-slate-700 whitespace-pre-wrap leading-relaxed">{analysis}</div>
          <p className="mt-3 text-[10px] text-slate-400">
            บทวิเคราะห์นี้สร้างโดย AI จากตัวเลขในระบบ ใช้ประกอบการตัดสินใจเท่านั้น โปรดตรวจสอบก่อนนำไปใช้
          </p>
        </div>
      )}

      {!analysis && !error && !loading && (
        <p className="mt-3 text-[11px] text-slate-400">
          วิเคราะห์จากตัวเลขรอบที่กำลังดูอยู่ — สุขภาพการเงิน จุดแข็ง สัญญาณเตือน ต้นทุน %ต้นทุนสินค้าและคำแนะนำลงมือทำ
        </p>
      )}
    </div>
  );
}

export default function LedgerDashboardClient({
  dash, expenses, period, anchor, monthly, trendYear, payables, cashAccounts, cashTotal,
  branchId, companyId, branchName, incomeChannels, expenseCategories, draftExpenses, expenseVendors,
  paymentMethods, materialQuota, breakEvenSales = null, projectedMonthlySales, aiEnabled, payCycleWeekday
}: {
  dash: Dash; expenses: LedgerExpenseRow[]; period: LedgerPeriod; anchor: string;
  monthly: MonthlyRow[]; trendYear: number; payables: Payables;
  cashAccounts: CashAccount[]; cashTotal: number;
  branchId: number; companyId: number | null; branchName: string;
  incomeChannels: Array<{ id: number; name: string }>;
  expenseCategories: Array<{ code: string | null; name: string }>;
  draftExpenses: DraftLite[];
  expenseVendors: VendorOpt[];
  paymentMethods: Array<{ id: number; name: string }>;
  // Material-purchase quota for today — mirrors the shift-close card. null when
  // the branch has the feature off.
  materialQuota: {
    targetSales: number; targetSource: "analytica" | "persona" | "none";
    forecastSales: number | null; xUsed: number; xBasis: "target" | "forecast"; isFirstDay: boolean;
    budgetPct: number; goalPct: number | null; weekday: number; weekdayLabel: string;
    monthBudget: number; spentThisMonth: number; remainingBudget: number;
    daysInMonth: number; todayDate: number; daysLeft: number;
    todayIsPurchaseDay: boolean; quotaToday: number; quotaHigh: number; quotaLow: number;
    method: "forecast" | "even"; windowFrom: string | null; windowTo: string | null; windowDays: number;
    windowForecast: number; remainingForecast: number; quotaNextHigh: number; quotaNextLow: number;
    nextDate: string | null; nextForecast: number | null; nextClosed: boolean;
    salesToDate: number; projectedMaterial: number; reqSalesCeil: number; reqSalesGoal: number;
  } | null;
  // จุดคุ้มทุนของเดือน (ยอดขายที่ต้องทำให้ได้) — ใช้เตือนเมื่อยอดคาดการณ์ต่ำกว่า. null = ยังคำนวณไม่ได้.
  breakEvenSales?: number | null;
  // ยอดขายคาดการณ์ทั้งเดือน (= branches.material_target_sales). 0 = สาขายังไม่ตั้งเป้า
  // → ซ่อน % เทียบยอดคาดในการ์ดรายจ่ายแยกหมวด (owner 2026-07-14).
  projectedMonthlySales: number;
  // เปิดปุ่ม "วิเคราะห์สภาพการเงิน" เมื่อผู้ช่วย AI (owl_ai_enabled + ANTHROPIC_API_KEY) เปิดอยู่.
  aiEnabled: boolean;
  payCycleWeekday: number;
}) {
  const { confirm, ConfirmDialog } = useConfirm();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busyId, setBusyId] = useState<number | null>(null);
  // Multiple days can be expanded at once (owner 2026-08-27) — was a single
  // accordion. lastOpened = most-recently opened, used to default the add-date.
  const [openDates, setOpenDates] = useState<Set<string>>(new Set());
  // In-page รายจ่าย edit modal (owner 2026-06-29) — the daybook is the main
  // workspace, so editing a bill opens here instead of jumping to หน้ารายจ่าย.
  const [editExpense, setEditExpense] = useState<LedgerExpenseRow | null>(null);
  const [editIncome, setEditIncome] = useState<IncomeDayRow | null>(null);
  // Top spending view: sum per vendor (default — "พรชัยการไฟฟ้า ทั้งเดือนเท่าไหร่")
  // or biggest individual bills (owner 2026-06-30).
  const [topMode, setTopMode] = useState<"vendor" | "bill">("vendor");
  // SVG charts render client-only — their <title> tooltips otherwise produce
  // an SSR/hydration text-node mismatch with Thai labels. Cards/tables SSR fine.
  const [chartsReady, setChartsReady] = useState(false);
  useEffect(() => { setChartsReady(true); }, []);

  // Expense search/filter over the visible period (owner 2026-08-27):
  //   vendorQuery   — free-text vendor search → lists every entry for that vendor
  //   categoryFilter — highlight one category (e.g. COG); non-matching rows dim,
  //                    so mis-categorised bills stand out.
  const [vendorQuery, setVendorQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const filterActive = vendorQuery.trim() !== "" || categoryFilter !== "";
  const filterResults = useMemo(() => {
    if (!filterActive) return [];
    const q = vendorQuery.trim().toLowerCase();
    const base = q ? expenses.filter((e) => (e.vendor_name ?? "").toLowerCase().includes(q)) : expenses;
    return [...base].sort((a, b) => (a.bill_date < b.bill_date ? -1 : a.bill_date > b.bill_date ? 1 : 0));
  }, [filterActive, vendorQuery, expenses]);
  // Rows that "count" toward the total = matching the category highlight (or all
  // when no category chosen). Dimmed rows are context only.
  const filterMatches = categoryFilter ? filterResults.filter((e) => (e.category ?? "") === categoryFilter) : filterResults;
  const filterTotal = filterMatches.reduce((s, e) => s + e.amount_total, 0);

  // Per-day income rows (with id + source) for the inline drill-down — fetched
  // on demand and cached by date, so the manual rows can be edited in place.
  // (The dashboard ships only channel-aggregated rows, which can't be edited.)
  const [incCache, setIncCache] = useState<Record<string, IncomeDayRow[]>>({});
  // Per-date loading/error (multiple days can be open — owner 2026-08-27).
  const [incLoading, setIncLoading] = useState<Set<string>>(new Set());
  const [incErrDates, setIncErrDates] = useState<Set<string>>(new Set());
  const addTo = (s: Set<string>, k: string) => { const n = new Set(s); n.add(k); return n; };
  const delFrom = (s: Set<string>, k: string) => { const n = new Set(s); n.delete(k); return n; };

  async function loadDayIncome(date: string, force = false) {
    if (!force && incCache[date]) return;
    setIncLoading((s) => addTo(s, date));
    setIncErrDates((s) => delFrom(s, date));
    try {
      const q = new URLSearchParams({ month: date.slice(0, 7), branch: String(branchId) });
      const res = await fetch(apiUrl(`/api/accounta/income?${q}`));
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setIncErrDates((s) => addTo(s, date)); return; }
      const rows = (j.income as IncomeDayRow[]).filter((r) => r.income_date === date);
      setIncCache((c) => ({ ...c, [date]: rows }));
    } catch { setIncErrDates((s) => addTo(s, date)); }
    finally { setIncLoading((s) => delFrom(s, date)); }
  }

  function toggleDay(date: string) {
    const isOpening = !openDates.has(date);
    setOpenDates((prev) => {
      const next = new Set(prev);
      if (next.has(date)) next.delete(date); else next.add(date);
      return next;
    });
    if (isOpening) loadDayIncome(date);
  }

  function go(nextPeriod: LedgerPeriod, nextAnchor: string) {
    const q = new URLSearchParams({ period: nextPeriod, anchor: nextAnchor });
    startTransition(() => router.push(`/admin/accounta/daybook?${q.toString()}`, { scroll: false }));
  }

  // Direct add (owner 2026-06-25; full-field via the shared edit modal 2026-07-02):
  // add รายรับ/รายจ่าย for ANY date right here — the daybook is now the primary
  // entry point (owner 2026-07-02), so it opens the SAME full form as editing
  // (วิธีจ่าย · หมวดลงทุน CapEx · ครบกำหนด). Always scoped to the ACTIVE branch.
  const bkkToday = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const [addExpense, setAddExpense] = useState<EditableExpense | null>(null);
  const [addIncome, setAddIncome] = useState<EditableIncome | null>(null);

  function openAdd(mode: "income" | "expense", date?: string) {
    const d = date ?? bkkToday;
    if (mode === "income") {
      setAddIncome({
        id: 0, branch_id: branchId, company_id: companyId, income_date: d,
        channel: incomeChannels[0]?.name ?? null, amount: 0, note: null, is_vat: 1, is_revenue: 1
      });
    } else {
      setAddExpense({
        id: 0, bill_date: d, vendor_name: null, invoice_no: null, doc_type: null, category: null,
        capex_bucket: null, description: null, amount_total: 0, has_tax_invoice: false,
        wht_rate: 0, awaiting_doc: false, is_fixed: false, due_mode: null,
        payment_status: "paid", payment_method: null, paid_date: d, due_date: null,
        branch_id: branchId, company_id: companyId
      });
    }
  }
  function afterAdd(d: string) {
    setAddExpense(null); setAddIncome(null);
    setOpenDates((s) => new Set(s).add(d));
    loadDayIncome(d, true);
    if (d >= dash.start && d <= dash.end) startTransition(() => router.refresh());
    else go("month", d); // jump to the month that now has the new entry
  }

  async function remove(e: LedgerExpenseRow) {
    const ok = await confirm({ title: "ยืนยันการลบ", body: `ลบรายจ่าย "${e.vendor_name ?? "รายการนี้"}" ฿${fmtMoney(e.amount_total)} ? กู้คืนไม่ได้`, confirmLabel: "ลบ", cancelLabel: "ยกเลิก", variant: "danger" });
    if (ok === null) return;
    setBusyId(e.id);
    try {
      const res = await fetch(apiUrl(`/api/accounta/expenses/${e.id}`), { method: "DELETE" });
      if (res.ok) startTransition(() => router.refresh());
    } finally { setBusyId(null); }
  }

  const margin = dash.salesRevenue > 0 ? Math.round((dash.net / dash.salesRevenue) * 100) : null;
  const payableTotal = payables.whtUnpaid + payables.ssoUnpaid + payables.branchUnpaidTotal;
  const payableCount = payables.branchUnpaidCount + (payables.whtUnpaid > 0 ? 1 : 0) + (payables.ssoUnpaid > 0 ? 1 : 0);
  const dayRowMap = new Map(dash.dailyRows.map((r) => [r.date, r]));
  // Daybook footer totals: financing (loans/other inflows) + running cash on hand
  // = sales + financing − expense (owner 2026-06-29).
  const financingTotal = dash.dailyRows.reduce((s, r) => s + r.financing, 0);
  // The daily rows are CASH by bill date; the cards above are by the period a cost was EARNED in (payroll / service
  // payouts / prepaid bills span periods). The footer must add up the rows, then reconcile to the cards (owner 2026-12-11).
  const cashExpenseTotal = Math.round(dash.dailyRows.reduce((a, r) => a + r.expense, 0) * 100) / 100;
  const cashNetTotal = Math.round((dash.salesRevenue - cashExpenseTotal) * 100) / 100;
  const runningCashTotal = dash.dailyRows.length ? dash.dailyRows[dash.dailyRows.length - 1].balance : 0;
  const periodAdjust = Math.round((cashExpenseTotal - dash.expense) * 100) / 100;   // paid in this range but belongs to another period (+) / the reverse (−)
  const incomeTop = [...dash.incomeByChannel].slice(0, 8);
  // Top spending — the biggest individual bills this period (owner 2026-06-29).
  // From the already-loaded `expenses`; tap a row to edit it in place.
  // Exclude credit notes / negative rows — they're reductions, not top spends.
  const topExpenses = [...expenses].filter((e) => e.amount_total > 0).sort((a, b) => b.amount_total - a.amount_total).slice(0, 10);
  // Aggregated per vendor: total spent + bill count this period, biggest first.
  const topVendors = (() => {
    const m = new Map<string, { vendor: string; amount: number; count: number }>();
    for (const e of expenses) {
      const v = (e.vendor_name || "").trim() || "ไม่ระบุผู้จำหน่าย";
      const g = m.get(v) ?? { vendor: v, amount: 0, count: 0 };
      g.amount += e.amount_total; g.count += 1;
      m.set(v, g);
    }
    return [...m.values()].sort((a, b) => b.amount - a.amount).slice(0, 10);
  })();
  const expenseTop = [...dash.categories].sort((a, b) => b.spent - a.spent).slice(0, 8)
    .map((c) => ({ label: c.code ? `${c.code} · ${c.name}` : c.name, amount: c.spent }));

  return (
    <div className="space-y-4">
      {ConfirmDialog}
      {editExpense && (
        <ExpenseEditModal
          expense={editExpense}
          categories={expenseCategories}
          vendors={expenseVendors}
          paymentMethods={paymentMethods}
          onClose={() => setEditExpense(null)}
          onSaved={() => { setEditExpense(null); startTransition(() => router.refresh()); }}
        />
      )}
      {editIncome && (
        <IncomeEditModal
          income={editIncome}
          channels={incomeChannels}
          onClose={() => setEditIncome(null)}
          onSaved={() => { const d = editIncome.income_date; setEditIncome(null); loadDayIncome(d, true); startTransition(() => router.refresh()); }}
        />
      )}
      {addExpense && (
        <ExpenseEditModal
          mode="create"
          expense={addExpense}
          categories={expenseCategories}
          vendors={expenseVendors}
          paymentMethods={paymentMethods}
          onClose={() => setAddExpense(null)}
          onSaved={(d) => afterAdd(d ?? bkkToday)}
        />
      )}
      {addIncome && (
        <IncomeEditModal
          mode="create"
          income={addIncome}
          channels={incomeChannels}
          onClose={() => setAddIncome(null)}
          onSaved={(d) => afterAdd(d ?? bkkToday)}
        />
      )}
      {/* Material-purchase quota — moved up (owner 2026-07-12) to sit directly
          under the ยอดขายเทียบเป้าเดือนนี้ card (rendered in page.tsx), above the
          period controls. When the branch has the feature off we now show a
          muted prompt instead of hiding it (owner 2026-08-13 — every branch
          should see the feature and how to turn it on). */}
      {!materialQuota && (
        <div className="relative overflow-hidden rounded-2xl border border-dashed border-slate-300 bg-slate-50/60 p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-200 text-slate-500">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-4 w-4" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="9" cy="21" r="1" /><circle cx="20" cy="21" r="1" /><path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6" />
              </svg>
            </span>
            <div className="min-w-0">
              <h2 className="font-bold text-slate-700">โควตาสั่งซื้อวัตถุดิบวันนี้</h2>
              <p className="mt-1 text-[13px] text-slate-500">
                โควตาสั่งซื้อวัตถุดิบยังปิดอยู่สำหรับสาขานี้ — เปิดใช้งานและตั้ง % งบวัตถุดิบ/วันสั่งของ เพื่อให้ระบบคำนวณโควตารายวันแบบเดียวกับสาขาอื่น
              </p>
              <a href="/admin/persona/settings" className="mt-2 inline-flex items-center gap-1 rounded-lg border border-brand/40 bg-brand/5 px-3 py-1.5 text-[13px] font-medium text-brand hover:bg-brand/10">
                เปิด/ตั้งค่าโควตาของสาขานี้ →
              </a>
            </div>
          </div>
        </div>
      )}
      {materialQuota && (() => {
        const q = materialQuota;
        const usedPct = q.monthBudget > 0 ? Math.min(100, Math.max(0, (q.spentThisMonth / q.monthBudget) * 100)) : 0;
        const over = q.spentThisMonth > q.monthBudget;
        // %COG ปัจจุบัน = ต้นทุนวัตถุดิบสะสมเดือนนี้ ÷ ยอดขายสะสมเดือนนี้. สีบอกสถานะ:
        // เขียว = อยู่ในเป้า (≤ goal), เหลือง = เกินเป้าแต่ยังไม่เกินเพดาน, แดง = เกินเพดาน.
        const cogNow = q.salesToDate > 0 ? (q.spentThisMonth / q.salesToDate) * 100 : null;
        const cogGoal = q.goalPct ?? q.budgetPct;
        const cogColor = cogNow == null ? "text-slate-400"
          : cogNow > q.budgetPct ? "text-rose-600"
          : cogNow > cogGoal ? "text-amber-600"
          : "text-emerald-700";
        return (
          <div className="relative overflow-hidden rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 to-white p-4 sm:p-5 shadow-sm">
            {/* decorative artwork — a soft oversized cart in the corner */}
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
              className="pointer-events-none absolute -right-5 -top-5 h-28 w-28 text-emerald-100">
              <circle cx="9" cy="21" r="1" /><circle cx="20" cy="21" r="1" />
              <path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>

            <div className="relative">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-600/10 text-emerald-700">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-4 w-4" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="9" cy="21" r="1" /><circle cx="20" cy="21" r="1" />
                      <path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6" />
                    </svg>
                  </span>
                  <h2 className="font-bold text-emerald-900">โควตาสั่งซื้อวัตถุดิบวันนี้</h2>
                </div>
                <span className="shrink-0 rounded-full border border-emerald-200 bg-white/70 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700">
                  {q.todayIsPurchaseDay ? `วัน${q.weekdayLabel} · วันสั่งหลัก` : "วันปกติ"}
                </span>
              </div>

              {/* Hero — today's allowance (a range when a goal %COG is set) */}
              <div className="mt-3 flex items-baseline gap-2 flex-wrap">
                {q.goalPct != null ? (
                  <span className="text-3xl sm:text-4xl font-extrabold tracking-tight text-emerald-700">{fmtMoney(q.quotaLow)} บาท<span className="text-slate-400 font-bold"> – </span>{fmtMoney(q.quotaHigh)} บาท</span>
                ) : (
                  <span className="text-4xl font-extrabold tracking-tight text-emerald-700">{fmtMoney(q.quotaToday)} บาท</span>
                )}
                <span className="text-xs text-slate-500">
                  สั่งซื้อได้วันนี้ ·{" "}
                  <span className={`text-sm font-bold ${cogColor}`}>
                    ต้นทุนสินค้าตอนนี้ {cogNow != null ? `${cogNow.toLocaleString("th-TH", { maximumFractionDigits: 1 })}%` : "—"}
                  </span>{" "}
                  (เป้า {q.goalPct != null ? `${q.goalPct}%–${q.budgetPct}%` : `≤${q.budgetPct}%`})
                </span>
              </div>

              {/* Coverage window (owner 2026-10-04): the allowance follows forecast sales —
                  a purchase day covers the next 7 days, any other day tops up for tomorrow. */}
              <div className="mt-2 space-y-0.5 text-[11px] text-slate-600">
                {q.method === "forecast" ? (
                  <>
                    {q.windowFrom && (
                      <div>
                        {q.todayIsPurchaseDay ? "ครอบคลุม" : "ซื้อเสริมสำหรับ"}{" "}
                        <b>{q.windowFrom === q.windowTo ? thShort(q.windowFrom) : `${thShort(q.windowFrom)} – ${thShort(q.windowTo as string)}`}</b>
                        {" "}· คาดขาย <b>{fmtMoney(q.windowForecast)} บาท</b>
                      </div>
                    )}
                    {q.todayIsPurchaseDay && q.nextDate && (
                      <div className="text-slate-500">
                        พรุ่งนี้ ({thShort(q.nextDate)}){q.nextClosed ? " ปิดทำการ" : ` คาดขาย ${fmtMoney(q.nextForecast ?? 0)} บาท → ใช้ได้ประมาณ ${fmtMoney(q.quotaNextHigh)} บาท`}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="text-slate-500">ยังไม่มีสถิติยอดขายย้อนหลังพอ จึงเฉลี่ยงบที่เหลือตามจำนวนวัน</div>
                )}
              </div>

              {/* Progress — spend vs monthly budget (the artwork that carries the numbers) */}
              <div className="mt-3">
                <div className="mb-1 flex items-center justify-between text-[11px]">
                  <span className="text-slate-500">ใช้ไปแล้ว <span className={over ? "font-semibold text-rose-600" : "font-semibold text-slate-700"}>{fmtMoney(q.spentThisMonth)} บาท</span></span>
                  <span className="text-slate-500">งบเดือนนี้ {fmtMoney(q.monthBudget)} บาท</span>
                </div>
                <div className="h-2.5 overflow-hidden rounded-full bg-emerald-100">
                  <div className={`h-full rounded-full ${over ? "bg-rose-400" : "bg-emerald-500"}`} style={{ width: `${usedPct}%` }} />
                </div>
                <div className="mt-1 text-right text-[11px] font-medium text-emerald-800">
                  เหลือทั้งเดือน {fmtMoney(q.remainingBudget)} บาท
                </div>
                <div className="text-right text-[11px] text-slate-500">
                  {q.method !== "forecast"
                    ? (q.targetSales > 0 ? `ฐานงบ: เป้า ${fmtMoney(q.targetSales)} บาท` : "")
                    : q.xBasis === "forecast"
                      ? (q.targetSales > 0
                          ? `ฐานงบ: ยอดคาดการณ์ ${fmtMoney(q.xUsed)} บาท (ต่ำกว่าเป้า ${fmtMoney(q.targetSales)} บาท)`
                          : `ฐานงบ: ยอดคาดการณ์ ${fmtMoney(q.xUsed)} บาท (ยังไม่ได้ตั้งเป้า)`)
                      : `ฐานงบ: เป้า ${fmtMoney(q.xUsed)} บาท (ยอดคาดการณ์ ${fmtMoney(q.forecastSales ?? 0)} บาท ถึงเป้า)`}
                </div>
                {q.targetSource === "persona" && (
                  <div className="text-right text-[11px] text-amber-700">
                    เป้านี้มาจากตั้งค่าสาขาเดิม · <a href="/admin/reporta/settings" className="underline">ตั้งเป้ารายเดือนที่ ANALYTICA</a>
                  </div>
                )}
                {breakEvenSales != null && q.forecastSales != null && q.forecastSales < breakEvenSales && (
                  <div className="mt-1 rounded-lg bg-rose-50 border border-rose-200 px-2.5 py-1.5 text-[11px] text-rose-700">
                    ⚠ ยอดคาดการณ์เดือนนี้ {fmtMoney(q.forecastSales)} บาท ต่ำกว่าจุดคุ้มทุน {fmtMoney(breakEvenSales)} บาท — ควรคุมการสั่งซื้อและต้นทุนคงที่
                  </div>
                )}
              </div>

              {/* Sales target — how much to sell/day from today to hold %COG on track */}
              <div className="mt-3 flex items-center gap-2 rounded-lg bg-white/70 border border-emerald-100 px-3 py-2">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-4 w-4 shrink-0 text-emerald-600" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 17l6-6 4 4 8-8" /><path d="M17 7h4v4" />
                </svg>
                <div className="text-[11px] leading-relaxed text-slate-600">
                  ตั้งแต่วันนี้ต้องขายให้ได้{" "}
                  {q.goalPct != null ? (
                    <><span className="font-semibold text-emerald-800">{fmtMoney(q.reqSalesCeil)} บาท–{fmtMoney(q.reqSalesGoal)} บาท</span>/วัน เพื่อคุมต้นทุนสินค้า {q.budgetPct}%→{q.goalPct}%</>
                  ) : (
                    <><span className="font-semibold text-emerald-800">{fmtMoney(q.reqSalesCeil)} บาท</span>/วัน เพื่อคุมต้นทุนสินค้า ≤{q.budgetPct}%</>
                  )}
                  <span className="text-slate-400"> · อิงอัตราซื้อวัตถุดิบจริง</span>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* บทวิเคราะห์สภาพการเงิน — ปุ่มใต้การ์ดโควตาสั่งซื้อ (owner 2026-07-15) */}
      {aiEnabled && <FinancialAnalysisCard period={period} anchor={anchor} />}

      {/* Add income / expense — pinned to the bottom action bar (owner
          2026-08) so they're always reachable while scrolling the daybook. */}
      <ActionBar left={<><span className="font-semibold text-slate-700">บัญชีรายวัน</span> · {branchName} · {PERIOD_LABEL[period]}</>}>
        <button type="button" onClick={() => openAdd("income")} className="rounded-full bg-emerald-600 text-white px-4 py-2 text-sm font-semibold hover:bg-emerald-700">+ เพิ่มรายรับ</button>
        <button type="button" onClick={() => openAdd("expense")} className="rounded-full bg-rose-600 text-white px-4 py-2 text-sm font-semibold hover:bg-rose-700">+ เพิ่มรายจ่าย</button>
      </ActionBar>

      {/* Hero metric cards. When the company is VAT-registered, each shows the
          after-VAT figure in parentheses (owner 2026-07-31): รายรับ − ภาษีขาย,
          รายจ่าย − ภาษีซื้อ, กำไร − ภพ.30 (ภาษีขาย−ซื้อ). */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="card py-3">
          <div className="text-[11px] text-slate-400">รายรับ (ยอดขาย)</div>
          <div className="text-2xl font-bold text-emerald-600">฿{fmtMoney(dash.salesRevenue)}</div>
          {dash.vatRegistered && (
            <div className="text-[11px] text-emerald-700/70">(หลังหัก VAT ฿{fmtMoney(dash.salesRevenue - dash.outputVat)})</div>
          )}
          {dash.financing > 0
            ? <div className="text-[11px] text-sky-600">+ เงินกู้/เงินเข้าอื่น ฿{fmtMoney(dash.financing)}</div>
            : <div className="text-[11px] text-slate-400">เงินเข้าจริง ฿{fmtMoney(dash.cashReceived)}</div>}
        </div>
        <div className="card py-3">
          <div className="text-[11px] text-slate-400">รายจ่าย</div>
          <div className="text-2xl font-bold text-rose-600">฿{fmtMoney(dash.expense)}</div>
          {dash.vatRegistered && (
            <div className="text-[11px] text-rose-700/70">(หลังหัก VAT ฿{fmtMoney(dash.expense - dash.inputVat)})</div>
          )}
          <div className="text-[11px] text-slate-400">ภาษีซื้อ ฿{fmtMoney(dash.inputVat)}</div>
        </div>
        <div className="card py-3">
          <div className="text-[11px] text-slate-400">กำไร / ขาดทุน</div>
          <div className={`text-2xl font-bold ${dash.net >= 0 ? "text-indigo-600" : "text-rose-600"}`}>
            {dash.net < 0 ? `(฿${fmtMoney(-dash.net)})` : `฿${fmtMoney(dash.net)}`}
          </div>
          {dash.vatRegistered && (() => {
            const afterVat = dash.net - dash.vatPayable;
            return (
              <div className={`text-[11px] ${afterVat >= 0 ? "text-indigo-700/70" : "text-rose-700/70"}`}>
                (หลังหัก VAT {afterVat < 0 ? `(฿${fmtMoney(-afterVat)})` : `฿${fmtMoney(afterVat)}`})
              </div>
            );
          })()}
          <div className="text-[11px] text-slate-400">{margin != null ? `อัตรากำไร ${margin}%` : "—"}</div>
          {(() => {
            // Costs that already happened but are not in the books yet (owner 2026-12-12): wages worked / payroll not posted, bills waiting for review, PRs not billed.
            // Same estimate as the 100% rule card, so both pages agree; the profit above counts booked costs only.
            const pend = dash.costRule?.pending;
            const extra = pend ? Math.round((pend.colTotal + pend.cogTotal) * 100) / 100 : 0;
            if (!pend || !(extra > 0)) return null;
            const after = Math.round((dash.net - extra) * 100) / 100;
            return (
              <div className="mt-2 rounded-lg bg-slate-50 p-2 text-[11px] space-y-1">
                <div className="flex justify-between gap-2 text-slate-500"><span>กำไรตามบัญชี (เฉพาะที่ลงบัญชีแล้ว)</span><span className="tabular-nums">{dash.net < 0 ? `(฿${fmtMoney(-dash.net)})` : `฿${fmtMoney(dash.net)}`}</span></div>
                <div className="flex justify-between gap-2 text-rose-700"><span>− ต้นทุนที่เกิดแล้ว ยังไม่ลงบัญชี (ประมาณ)</span><span className="tabular-nums">฿{fmtMoney(extra)}</span></div>
                {pend.colTotal > 0 && <div className="flex justify-between gap-2 pl-3 text-slate-400"><span>ค่าแรง</span><span className="tabular-nums">฿{fmtMoney(pend.colTotal)}</span></div>}
                {pend.cogTotal > 0 && <div className="flex justify-between gap-2 pl-3 text-slate-400"><span>ต้นทุนสินค้า/วัตถุดิบ</span><span className="tabular-nums">฿{fmtMoney(pend.cogTotal)}</span></div>}
                <div className={`flex justify-between gap-2 border-t border-slate-200 pt-1 font-bold ${after >= 0 ? "text-indigo-700" : "text-rose-600"}`}><span>= กำไรจริงโดยประมาณ (ต้นทุนครบ)</span><span className="tabular-nums">{after < 0 ? `(฿${fmtMoney(-after)})` : `฿${fmtMoney(after)}`}{dash.salesRevenue > 0 ? ` · ${Math.round((after / dash.salesRevenue) * 1000) / 10}%` : ""}</span></div>
                <div className="text-slate-400">ตัวเลขใหญ่ด้านบนนับเฉพาะบิลที่ลงบัญชีแล้ว · การ์ดกฎ 100% ใช้กำไรแบบ &quot;ต้นทุนครบ&quot; (บรรทัดสุดท้าย) พอลงบัญชีจริง ยอดค้างจะหายไปเอง</div>
              </div>
            );
          })()}
        </div>
      </div>

      {/* Insight cards — AR + payables (click through) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Link href="/admin/accounta/receivables" className="card flex items-center gap-3 py-3 hover:ring-1 hover:ring-amber-200 transition">
          <span className="w-1.5 h-10 rounded-full bg-amber-400 shrink-0" />
          <div className="flex-1">
            <div className="text-[11px] text-slate-400">ลูกหนี้ค้างชำระคงค้าง</div>
            <div className="text-lg font-bold text-amber-700">฿{fmtMoney(dash.outstandingTotal)}</div>
          </div>
          <span className="text-slate-300">›</span>
        </Link>
        <Link href="/admin/accounta/expenses" className="card flex items-center gap-3 py-3 hover:ring-1 hover:ring-rose-200 transition">
          <span className="w-1.5 h-10 rounded-full bg-rose-400 shrink-0" />
          <div className="flex-1">
            <div className="text-[11px] text-slate-400">บิล + ภาษีรอจ่าย</div>
            <div className="text-lg font-bold text-rose-700">฿{fmtMoney(payableTotal)} <span className="text-[11px] font-normal text-slate-400">· {payableCount} รายการ</span></div>
          </div>
          <span className="text-slate-300">›</span>
        </Link>
      </div>

      {/* Overview chart — period-aware: year → per month, month/week → per day */}
      {(() => {
        const comboPoints: ComboPoint[] = period === "year"
          ? monthly.map((m) => ({
              key: `m${m.month}`, label: String(m.month).padStart(2, "0"),
              revenue: m.revenue, financing: 0, expense: m.expense, profit: m.profit, tip: `${TH_MON_FULL[m.month]} พ.ศ. ${trendYear + 543}`
            }))
          : enumerateDays(dash.start, dash.end).map((d) => {
              const r = dayRowMap.get(d);
              return {
                key: d, label: String(Number(d.slice(8, 10))),
                revenue: r?.revenue ?? 0, financing: r?.financing ?? 0, expense: r?.expense ?? 0, profit: r?.net ?? 0, tip: fmtDayLabel(d)
              };
            });
        const chartTitle = period === "year"
          ? `ภาพรวมรายรับและรายจ่าย · ปี พ.ศ. ${trendYear + 543}`
          : `ภาพรวมรายรับและรายจ่ายรายวัน · ${dash.label}`;
        return (
          <div className="card space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="text-sm font-bold text-slate-800">{chartTitle}</div>
              <div className="flex items-center gap-3 text-[11px] text-slate-500">
                <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" />ยอดขาย</span>
                {dash.financing > 0 && <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: "#38bdf8" }} />เงินกู้/เงินเข้าอื่น</span>}
                <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: "#f5c97a" }} />รายจ่าย</span>
                <span className="flex items-center gap-1"><span className="w-3.5 h-[3px] rounded bg-indigo-500" />กำไร</span>
              </div>
            </div>
            {chartsReady ? <ComboChart points={comboPoints} /> : <div style={{ height: 136 }} />}
          </div>
        );
      })()}

      {/* Two donuts — income by channel + expense by category */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-start">
        <div className="card space-y-2">
          <div className="text-sm font-bold text-slate-800">รายรับแยกตามช่องทาง</div>
          {incomeTop.length === 0 ? (
            <p className="text-xs text-slate-400">ยังไม่มีข้อมูลรายรับในช่วงเวลานี้</p>
          ) : (
            <div className="flex items-center gap-4">
              {chartsReady ? <Donut items={incomeTop.map((c) => ({ label: c.channel, amount: c.amount }))} /> : <div style={{ width: 132, height: 132 }} className="shrink-0" />}
              <div className="flex-1 space-y-1 min-w-0">
                {incomeTop.map((c, i) => {
                  const pct = dash.revenue > 0 ? Math.round((c.amount / dash.revenue) * 100) : 0;
                  return (
                    <div key={c.channel} className="flex items-center gap-2 text-xs">
                      <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: DONUT_COLORS[i % DONUT_COLORS.length] }} />
                      <span className="text-slate-600 truncate flex-1">{c.channel}</span>
                      <span className="font-mono text-slate-800 shrink-0">฿{fmtMoney(c.amount)}</span>
                      <span className="font-mono text-slate-400 w-9 text-right shrink-0">{pct}%</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {dash.incomeByChannel.some((c) => c.channel === "(ไม่ระบุช่องทาง)") && (
            <p className="text-[11px] text-slate-400">หมายเหตุ: ยอดที่บันทึกก่อนเปิดใช้การแยกช่องทาง จะรวมอยู่ใน “(ไม่ระบุช่องทาง)”</p>
          )}
        </div>

        <div className="card space-y-2">
          <div className="text-sm font-bold text-slate-800">รายจ่ายแยกตามหมวด</div>
          {expenseTop.length === 0 ? (
            <p className="text-xs text-slate-400">ไม่พบรายการรายจ่ายในช่วงเวลานี้</p>
          ) : (
            <div className="flex items-center gap-4">
              {chartsReady ? <Donut items={expenseTop} /> : <div style={{ width: 132, height: 132 }} className="shrink-0" />}
              <div className="flex-1 space-y-1 min-w-0">
                {/* Secondary, muted %: this category as a share of the SALES of the SAME period shown (owner 2026-12-08: "% ไม่ตรง" — it used the
                    current month's sales-to-date for every period, so September's costs were divided by December's sales = 202%). */}
                {expenseTop.map((c, i) => {
                  const pct = dash.expense > 0 ? Math.round((c.amount / dash.expense) * 100) : 0;
                  const pctSales = dash.salesRevenue > 0 ? (c.amount / dash.salesRevenue) * 100 : null;
                  const pctLabel = "ต่อยอดขาย";
                  return (
                    <div key={c.label} className="flex items-center gap-2 text-xs">
                      <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: DONUT_COLORS[i % DONUT_COLORS.length] }} />
                      <span className="text-slate-600 truncate flex-1">{c.label}</span>
                      <span className="font-mono text-slate-800 shrink-0">฿{fmtMoney(c.amount)}</span>
                      <span className="w-14 text-right shrink-0 leading-tight">
                        <span className="block font-mono text-slate-400">{pct}%</span>
                        {pctSales != null && (
                          <span className="block font-mono text-[9px] text-slate-300">
                            {pctLabel} {pctSales < 10 ? pctSales.toFixed(1) : Math.round(pctSales)}%
                          </span>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Tax / payable cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="card py-3">
          <div className="text-[11px] text-slate-400">ภาษีขาย ภพ.30 (ช่วงนี้)</div>
          {dash.vatRegistered ? (
            <div className={`text-lg font-bold ${dash.vatPayable >= 0 ? "text-rose-600" : "text-emerald-600"}`}>
              {dash.vatPayable >= 0 ? `฿${fmtMoney(dash.vatPayable)}` : `เครดิต ฿${fmtMoney(-dash.vatPayable)}`}
            </div>
          ) : (
            <div className="text-sm font-bold text-slate-400">ไม่จด VAT</div>
          )}
          <div className="text-[10px] text-slate-400">ขาย ฿{fmtMoney(dash.outputVat)} − ซื้อ ฿{fmtMoney(dash.inputVat)}</div>
        </div>
        <div className="card py-3">
          <div className="text-[11px] text-slate-400">ภาษีหัก ณ ที่จ่าย</div>
          <div className={`text-lg font-bold ${payables.whtUnpaid > 0 ? "text-amber-700" : "text-slate-400"}`}>฿{fmtMoney(payables.whtUnpaid)}</div>
          <div className="text-[10px] text-slate-400">รอนำส่ง</div>
        </div>
        <div className="card py-3">
          <div className="text-[11px] text-slate-400">ประกันสังคม</div>
          <div className={`text-lg font-bold ${payables.ssoUnpaid > 0 ? "text-amber-700" : "text-slate-400"}`}>฿{fmtMoney(payables.ssoUnpaid)}</div>
          <div className="text-[10px] text-slate-400">รอนำส่ง</div>
        </div>
        <div className="card py-3">
          <div className="text-[11px] text-slate-400">บิลค้างจ่ายของสาขา</div>
          <div className={`text-lg font-bold ${payables.branchUnpaidTotal > 0 ? "text-rose-600" : "text-slate-400"}`}>฿{fmtMoney(payables.branchUnpaidTotal)}</div>
          <div className="text-[10px] text-slate-400">{payables.branchUnpaidCount} รายการ</div>
        </div>
      </div>

      {/* Cash / bank balances (manual snapshots) */}
      <div className="card space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="text-sm font-bold text-slate-800">เงินสด / บัญชีธนาคาร · เงินคงเหลือ</div>
          <Link href="/admin/accounta/cash-accounts" className="text-xs text-brand hover:underline">จัดการบัญชี →</Link>
        </div>
        {cashAccounts.length === 0 ? (
          <p className="text-xs text-slate-400">ยังไม่ได้ตั้งบัญชีเงินสด/ธนาคาร — <Link href="/admin/accounta/cash-accounts" className="text-brand hover:underline">เพิ่มบัญชีเพื่อเริ่มติดตามยอดเงิน</Link></p>
        ) : (
          <>
            <div className="space-y-1">
              {cashAccounts.map((a) => (
                <div key={a.id} className="flex items-center justify-between gap-2 text-sm">
                  <span className="text-slate-600 truncate">
                    {a.name}
                    <span className="text-[10px] text-slate-400 ml-1">{a.type === "bank" ? "ธนาคาร" : "เงินสด"}{a.company_wide ? " · ทั้งบริษัท" : ""}</span>
                    {a.balance_as_of && <span className="text-[10px] text-slate-300 ml-1">ณ {(() => { const [y, m, d] = a.balance_as_of!.split("-").map(Number); return `${d} ${TH_MON_FULL[m]} พ.ศ. ${y + 543}`; })()}</span>}
                  </span>
                  <span className="font-mono text-slate-800 shrink-0">฿{fmtMoney(a.balance)}</span>
                </div>
              ))}
            </div>
            <div className="border-t border-slate-100 pt-1.5 flex items-center justify-between">
              <span className="text-sm font-bold text-slate-700">เงินคงเหลือรวม</span>
              <span className="font-mono font-bold text-slate-900">฿{fmtMoney(cashTotal)}</span>
            </div>
            <p className="text-[10px] text-slate-400">ยอดเป็นการบันทึกเอง (snapshot) ไม่ได้ผูกกับบิลอัตโนมัติ</p>
          </>
        )}
      </div>

      {/* Sales analytics */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <div className="card text-center py-3 flex flex-col justify-center min-h-[92px]">
          <div className="text-[11px] text-slate-400">ยอดขายเฉลี่ยต่อวัน</div>
          <div className="text-lg font-bold text-slate-800">฿{fmtMoney(dash.avgPerDay)}</div>
          <div className="text-[10px] text-slate-400">{dash.daysWithRevenue} วันที่มียอดขาย</div>
        </div>
        <div className="card text-center py-3 flex flex-col justify-center min-h-[92px]">
          <div className="text-[11px] text-slate-400">เฉลี่ยวันธรรมดา</div>
          <div className="text-lg font-bold text-slate-800">฿{fmtMoney(dash.avgWeekday)}</div>
        </div>
        <div className="card text-center py-3 flex flex-col justify-center min-h-[92px]">
          <div className="text-[11px] text-slate-400">เฉลี่ยวันหยุดสุดสัปดาห์</div>
          <div className="text-lg font-bold text-slate-800">฿{fmtMoney(dash.avgWeekend)}</div>
        </div>
        <div className="card text-center py-3 flex flex-col justify-center min-h-[92px]">
          <div className="text-[11px] text-slate-400">ประมาณการยอดขายทั้งเดือน</div>
          <div className="text-lg font-bold text-brand">{dash.forecast != null ? `฿${fmtMoney(dash.forecast)}` : "—"}</div>
          {dash.forecast != null && <div className="text-[10px] text-slate-400">เฉลี่ย × จำนวนวันในเดือน</div>}
        </div>
        <div className="card text-center py-3 flex flex-col justify-center min-h-[92px]">
          <div className="text-[11px] text-slate-400">ยอดขายต่อบิล (เฉลี่ยเดือนนี้)</div>
          <div className="text-lg font-bold text-slate-800">{dash.salesPerBillMonth != null ? `฿${fmtMoney(dash.salesPerBillMonth)}` : "—"}</div>
          <div className="text-[10px] text-slate-400">ยอดขาย ÷ จำนวนบิล</div>
        </div>
        <div className="card text-center py-3 flex flex-col justify-center min-h-[92px]">
          <div className="text-[11px] text-slate-400">ยอดขายต่อบิล (เฉลี่ยปีนี้)</div>
          <div className="text-lg font-bold text-slate-800">{dash.salesPerBillYear != null ? `฿${fmtMoney(dash.salesPerBillYear)}` : "—"}</div>
          <div className="text-[10px] text-slate-400">ทั้งปีปัจจุบัน</div>
        </div>
      </div>

      {/* Outstanding by entity */}
      {dash.outstandingByEntity.length > 0 && (
        <div className="card space-y-2">
          <div className="flex items-center justify-between">
            <div className="text-sm font-bold text-slate-800">ลูกหนี้ค้างชำระ แยกตามเจ้า</div>
            <Link href="/admin/accounta/receivables" className="text-xs text-brand hover:underline">จัดการ / รับชำระ →</Link>
          </div>
          <div className="space-y-1">
            {dash.outstandingByEntity.map((e) => (
              <div key={e.channel} className="flex justify-between text-sm">
                <span className="text-slate-700">{e.channel} <span className="text-[11px] text-slate-400">({e.count})</span></span>
                <span className="font-mono text-amber-700">฿{fmtMoney(e.amount)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Excel-style daily comparison — revenue (shift-close) vs expense, running balance */}
      <div className="card space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="text-sm font-bold text-slate-800">บัญชีรายวัน · เปรียบเทียบรายรับ–รายจ่ายรายวัน</div>
          <div className="flex items-center gap-2">
            {openDates.size > 0 && !filterActive && (
              <button type="button" onClick={() => setOpenDates(new Set())}
                className="text-[11px] text-slate-500 hover:text-brand underline">พับทุกวัน</button>
            )}
            <span className="text-[11px] text-slate-400">กดที่วันเพื่อดูเอกสาร (เปิดค้างหลายวันได้)</span>
          </div>
        </div>

        {/* ค้นหา/กรองรายจ่าย ในเดือนที่ดูอยู่ (owner 2026-08-27) */}
        <div className="flex flex-wrap items-center gap-2">
          <input className="input !w-auto !py-1 text-sm" placeholder="ค้นหาผู้จำหน่าย (เช่น หมูพารวย)"
            value={vendorQuery} onChange={(e) => setVendorQuery(e.target.value)} style={{ minWidth: "16rem" }} />
          <select className="input !w-auto !py-1 text-sm" value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}>
            <option value="">— ทุกหมวด —</option>
            {expenseCategories.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
          </select>
          {filterActive && (
            <button type="button" onClick={() => { setVendorQuery(""); setCategoryFilter(""); }}
              className="text-xs text-slate-500 hover:text-rose-600 underline">ล้างตัวกรอง</button>
          )}
          {categoryFilter && <span className="text-[11px] text-slate-400">หมวดอื่นแสดงจางๆ เพื่อเช็คลงผิดหมวด</span>}
        </div>

        {filterActive ? (
          <div className="overflow-x-auto">
            {filterResults.length === 0 ? (
              <p className="text-xs text-slate-400 py-4 text-center">ไม่พบรายจ่ายที่ตรงกับตัวกรองในช่วงนี้</p>
            ) : (
              <table className="w-full text-sm tabular-nums">
                <thead>
                  <tr className="text-[11px] text-slate-400 border-b border-slate-200">
                    <th className="text-left py-1.5 px-2">วันที่</th>
                    <th className="text-left py-1.5 px-2">ผู้จำหน่าย / รายการ</th>
                    <th className="text-left py-1.5 px-2">หมวด</th>
                    <th className="text-right py-1.5 px-2">ยอด</th>
                    <th className="text-right py-1.5 px-2">VAT</th>
                    <th className="py-1.5 px-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {filterResults.map((e) => {
                    const dim = categoryFilter !== "" && (e.category ?? "") !== categoryFilter;
                    return (
                      <tr key={e.id} className={`border-b border-slate-50 ${dim ? "opacity-40" : ""}`}>
                        <td className="py-1.5 px-2 whitespace-nowrap text-slate-600">{fmtDayLabel(e.bill_date)}</td>
                        <td className="py-1.5 px-2">
                          <div className="text-slate-800">{e.vendor_name || "—"}</div>
                          {e.description && <div className="text-[11px] text-slate-400">{e.description}</div>}
                        </td>
                        <td className="py-1.5 px-2 text-xs text-slate-500">{e.category || "—"}</td>
                        <td className="py-1.5 px-2 text-right font-mono">฿{fmtMoney(e.amount_total)}</td>
                        <td className="py-1.5 px-2 text-right font-mono text-slate-400">{e.vat_amount !== 0 ? fmtMoney(e.vat_amount) : "—"}</td>
                        <td className="py-1.5 px-2 text-right whitespace-nowrap">
                          {e.doc_type !== "credit_note" && <MoveLink kind="expense" id={e.id} summary={`${e.vendor_name ?? "รายจ่าย"} ฿${fmtMoney(e.amount_total)}`} />}
                          {e.doc_type !== "credit_note" && (
                            <button type="button" onClick={() => setEditExpense(e)} className="text-[11px] text-brand hover:underline mr-2">แก้ไข</button>
                          )}
                          <button type="button" onClick={() => remove(e)} disabled={busyId === e.id} className="text-[11px] text-rose-500 hover:underline disabled:opacity-50">ลบออก</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-200 font-bold text-slate-800">
                    <td className="py-2 px-2" colSpan={3}>
                      รวม {filterMatches.length} รายการ{categoryFilter ? ` (หมวด ${categoryFilter})` : ""}
                    </td>
                    <td className="py-2 px-2 text-right font-mono">฿{fmtMoney(filterTotal)}</td>
                    <td colSpan={2}></td>
                  </tr>
                </tfoot>
              </table>
            )}
          </div>
        ) : dash.dailyRows.length === 0 ? (
          <p className="text-xs text-slate-400">ไม่พบความเคลื่อนไหวในช่วงเวลานี้</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead>
                <tr className="text-[11px] text-slate-400 border-b border-slate-200">
                  <th className="text-left py-1.5 px-2">วันที่</th>
                  <th className="text-right py-1.5 px-2">รายรับ (ขาย)</th>
                  <th className="text-right py-1.5 px-2">เงินกู้/เข้าอื่น</th>
                  <th className="text-right py-1.5 px-2">รายจ่าย (จ่ายจริง)</th>
                  <th className="text-right py-1.5 px-2">กำไร/ขาดทุนวันนี้</th>
                  <th className="text-right py-1.5 px-2">คงเหลือสะสม (เงินสด)</th>
                </tr>
              </thead>
              <tbody>
                {dash.dailyRows.map((r) => (
                  <Fragment key={r.date}>
                    <tr
                      onClick={() => toggleDay(r.date)}
                      className={`border-b border-slate-50 cursor-pointer hover:bg-slate-50 ${openDates.has(r.date) ? "bg-brand/5" : ""}`}>
                      <td className="py-1.5 px-2 whitespace-nowrap text-slate-600">
                        {openDates.has(r.date) ? "▾ " : "▸ "}{fmtDayLabel(r.date)}
                      </td>
                      <td className={`py-1.5 px-2 text-right font-mono ${r.revenue > 0 ? "text-emerald-600" : "text-slate-300"}`}>{fmtMoney(r.revenue)}</td>
                      <td className={`py-1.5 px-2 text-right font-mono ${r.financing > 0 ? "text-sky-600" : "text-slate-300"}`}>{fmtMoney(r.financing)}</td>
                      <td className={`py-1.5 px-2 text-right font-mono ${r.expense > 0 ? "text-rose-600" : "text-slate-300"}`}>{fmtMoney(r.expense)}</td>
                      <td className={`py-1.5 px-2 text-right font-mono ${r.net >= 0 ? "text-slate-700" : "text-rose-600"}`}>{r.net < 0 ? `(${fmtMoney(-r.net)})` : fmtMoney(r.net)}</td>
                      <td className={`py-1.5 px-2 text-right font-mono font-bold ${r.balance >= 0 ? "text-slate-700" : "text-rose-600"}`}>{fmtMoney(r.balance)}</td>
                    </tr>
                    {openDates.has(r.date) && (
                      <tr className="bg-brand/5">
                        <td colSpan={6} className="p-0 border-b border-brand/20">
                          <DayDetail
                            date={r.date}
                            rows={incCache[r.date]}
                            loading={incLoading.has(r.date)}
                            err={incErrDates.has(r.date) ? "โหลดรายรับไม่สำเร็จ" : null}
                            expenses={expenses.filter((e) => e.bill_date === r.date)}
                            channels={incomeChannels}
                            categories={expenseCategories}
                            branchId={branchId}
                            companyId={companyId}
                            billCount={r.billCount}
                            draftExpenses={draftExpenses}
                            expenseVendors={expenseVendors}
                            payCycleWeekday={payCycleWeekday}
                            onChanged={() => { loadDayIncome(r.date, true); startTransition(() => router.refresh()); }}
                            removeExpense={remove}
                            onEditExpense={setEditExpense}
                            onEditIncome={setEditIncome}
                            onAddExpense={() => openAdd("expense", r.date)}
                            onAddIncome={() => openAdd("income", r.date)}
                            busyExpenseId={busyId}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-slate-200 font-bold">
                  <td className="py-1.5 px-2 text-slate-700">รวมทั้งสิ้น</td>
                  <td className="py-1.5 px-2 text-right font-mono text-emerald-700">฿{fmtMoney(dash.revenue)}</td>
                  <td className="py-1.5 px-2 text-right font-mono text-sky-700">฿{fmtMoney(financingTotal)}</td>
                  <td className="py-1.5 px-2 text-right font-mono text-rose-700">฿{fmtMoney(cashExpenseTotal)}</td>
                  <td className={`py-1.5 px-2 text-right font-mono ${cashNetTotal >= 0 ? "text-slate-800" : "text-rose-600"}`}>{cashNetTotal < 0 ? `(฿${fmtMoney(-cashNetTotal)})` : `฿${fmtMoney(cashNetTotal)}`}</td>
                  <td className={`py-1.5 px-2 text-right font-mono ${runningCashTotal >= 0 ? "text-slate-800" : "text-rose-600"}`}>{runningCashTotal < 0 ? `(฿${fmtMoney(-runningCashTotal)})` : `฿${fmtMoney(runningCashTotal)}`}</td>
                </tr>
                {Math.abs(periodAdjust) >= 0.01 && (
                  <>
                    <tr className="text-[12px] text-slate-500">
                      <td className="py-1 px-2" colSpan={3}>
                        {periodAdjust > 0 ? "หัก" : "บวก"} ต้นทุนที่จ่ายในช่วงนี้แต่เป็นของงวดอื่น (เช่น เงินเดือน / ค่าบริการงวดก่อน) — ตารางนี้นับตามวันที่จ่ายจริง ส่วนการ์ดด้านบนนับตามงวดที่ต้นทุนเกิดขึ้น
                      </td>
                      <td className="py-1 px-2 text-right font-mono whitespace-nowrap">{periodAdjust > 0 ? "−" : "+"}฿{fmtMoney(Math.abs(periodAdjust))}</td>
                      <td />
                    </tr>
                    <tr className="font-bold text-[13px]">
                      <td className="py-1.5 px-2 text-slate-700" colSpan={3}>กำไร/ขาดทุนตามงวดที่เกิดขึ้น (ตรงกับการ์ดด้านบน)</td>
                      <td className={`py-1.5 px-2 text-right font-mono whitespace-nowrap ${dash.net >= 0 ? "text-slate-800" : "text-rose-600"}`}>{dash.net < 0 ? `(฿${fmtMoney(-dash.net)})` : `฿${fmtMoney(dash.net)}`}</td>
                      <td />
                    </tr>
                  </>
                )}
              </tfoot>
            </table>
            {dash.periodShifts.length > 0 && (
              <details className="mt-2 rounded-lg bg-slate-50 p-3 text-[12px]" open>
                <summary className="cursor-pointer font-semibold text-slate-700">บิลที่ทำให้ยอดสองชุดต่างกัน ({dash.periodShifts.length} รายการ)</summary>
                <p className="text-slate-500 mt-1">ตารางนี้นับเต็มจำนวนในวันที่จ่าย ส่วนการ์ดด้านบนนับเฉพาะส่วนที่ตรงกับงวดที่ต้นทุนเกิดขึ้น (เงินเดือน/ค่าบริการนับตามช่วงวันที่ของงวด)</p>
                <div className="overflow-x-auto mt-2">
                  <table className="w-full min-w-[560px]">
                    <thead><tr className="text-left text-slate-400"><th className="py-1 pr-2">จ่ายวันที่</th><th className="py-1 pr-2">รายการ</th><th className="py-1 pr-2">งวดที่เป็นของบิลนี้</th><th className="py-1 pr-2 text-right">จ่ายจริง</th><th className="py-1 text-right">นับในช่วงนี้</th></tr></thead>
                    <tbody>
                      {dash.periodShifts.map((b) => (
                        <tr key={b.id} className="border-t border-slate-200">
                          <td className="py-1 pr-2 whitespace-nowrap">{fmtDayLabel(b.billDate)}</td>
                          <td className="py-1 pr-2">{b.kind === "payroll" ? "เงินเดือน" : b.kind === "payout" ? "ค่าบริการ" : "บิล"} · {b.vendor || b.category || "—"}</td>
                          <td className="py-1 pr-2 whitespace-nowrap">{b.periodStart && b.periodEnd ? `${b.periodStart.split("-").reverse().join("/")} – ${b.periodEnd.split("-").reverse().join("/")}` : "ของเดือนอื่น"}</td>
                          <td className="py-1 pr-2 text-right font-mono whitespace-nowrap">฿{fmtMoney(b.amount)}</td>
                          <td className="py-1 text-right font-mono whitespace-nowrap">฿{fmtMoney(b.counted)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
          </div>
        )}
      </div>

      {/* VAT detail (full) */}
      <div className="card space-y-2">
        <div className="text-sm font-bold text-slate-800">ภาษีมูลค่าเพิ่ม (ยอดสะสมในช่วงเวลานี้)</div>
        {dash.vatRegistered ? (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-center">
            <div><div className="text-[11px] text-slate-400">ภาษีขาย</div><div className="text-lg font-bold text-slate-700">฿{fmtMoney(dash.outputVat)}</div></div>
            <div><div className="text-[11px] text-slate-400">ภาษีซื้อ</div><div className="text-lg font-bold text-slate-700">฿{fmtMoney(dash.inputVat)}</div></div>
            <div>
              <div className="text-[11px] text-slate-400">ภพ.30 (ขาย − ซื้อ)</div>
              <div className={`text-lg font-bold ${dash.vatPayable >= 0 ? "text-rose-600" : "text-emerald-600"}`}>
                {dash.vatPayable >= 0 ? `ต้องชำระ ฿${fmtMoney(dash.vatPayable)}` : `เครดิตยกไป ฿${fmtMoney(-dash.vatPayable)}`}
              </div>
            </div>
          </div>
        ) : (
          <div className="text-xs text-slate-500">
            บริษัทนี้ยังไม่ได้จดทะเบียนภาษีมูลค่าเพิ่ม — แสดงเฉพาะ <b>ภาษีซื้อสะสม ฿{fmtMoney(dash.inputVat)}</b> (ไม่มีภาษีขายและ ภพ.30)
            <div className="text-[11px] text-slate-400 mt-0.5">หากสาขานี้ออกใบกำกับภาษีขาย สามารถเปิดสถานะ “จดทะเบียนภาษีมูลค่าเพิ่ม” ได้ที่เมนูบริษัทในเครือ</div>
          </div>
        )}
      </div>

      {/* Category vs target (detail table) */}
      <div className="card space-y-2">
        <div className="text-sm font-bold text-slate-800">รายจ่ายจำแนกตามหมวด · สัดส่วน % เทียบยอดขาย</div>
        {dash.categories.length === 0 ? (
          <p className="text-xs text-slate-400">ไม่พบรายการรายจ่ายในช่วงเวลานี้</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-[11px] text-slate-400 border-b border-slate-100">
                  <th className="text-left py-1.5 px-2">หมวด</th>
                  <th className="text-right py-1.5 px-2">ยอด</th>
                  <th className="text-right py-1.5 px-2">% ของยอดขาย</th>
                  <th className="text-right py-1.5 px-2">เป้า</th>
                  <th className="text-right py-1.5 px-2">สถานะ</th>
                </tr>
              </thead>
              <tbody>
                {dash.categories.map((c) => (
                  <tr key={c.name} className="border-b border-slate-50">
                    <td className="py-1.5 px-2 text-slate-700">{c.code ? `${c.code} · ${c.name}` : c.name}</td>
                    <td className="py-1.5 px-2 text-right font-mono">฿{fmtMoney(c.spent)}</td>
                    <td className="py-1.5 px-2 text-right font-mono">{c.pct != null ? `${c.pct.toFixed(1)}%` : "—"}</td>
                    <td className="py-1.5 px-2 text-right text-[11px] text-slate-400">
                      {c.targetMin != null || c.targetMax != null ? `${c.targetMin ?? 0}–${c.targetMax ?? "∞"}%` : "—"}
                    </td>
                    <td className={`py-1.5 px-2 text-right text-[11px] font-bold ${CAT_STATUS[c.status].c}`}>{CAT_STATUS[c.status].t}</td>
                  </tr>
                ))}
                {dash.uncategorized > 0 && (
                  <tr className="border-b border-slate-50 text-slate-400 italic">
                    <td className="py-1.5 px-2">(ไม่ระบุหมวด)</td>
                    <td className="py-1.5 px-2 text-right font-mono">฿{fmtMoney(dash.uncategorized)}</td>
                    <td colSpan={3} />
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Expense analysis — by vendor and by payment method */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="card space-y-2">
          <div className="text-sm font-bold text-slate-800">รายจ่ายแยกตามผู้จำหน่าย</div>
          {dash.byVendor.length === 0 ? (
            <p className="text-xs text-slate-400">ไม่พบรายการรายจ่ายในช่วงเวลานี้</p>
          ) : (
            <div className="space-y-1">
              {dash.byVendor.slice(0, 12).map((v) => (
                <div key={v.vendor} className="flex justify-between text-sm">
                  <span className="text-slate-600 truncate pr-2">{v.vendor}</span>
                  <span className="font-mono text-slate-800 shrink-0">฿{fmtMoney(v.amount)}</span>
                </div>
              ))}
              {dash.byVendor.length > 12 && <p className="text-[11px] text-slate-400">และอีก {dash.byVendor.length - 12} ราย</p>}
            </div>
          )}
        </div>
        <div className="card space-y-2">
          <div className="text-sm font-bold text-slate-800">รายจ่ายแยกตามวิธีจ่าย</div>
          {dash.byPaymentMethod.length === 0 ? (
            <p className="text-xs text-slate-400">ไม่พบรายการรายจ่ายในช่วงเวลานี้</p>
          ) : (
            <div className="space-y-1.5">
              {dash.byPaymentMethod.map((m) => {
                const pct = dash.expense > 0 ? (m.amount / dash.expense) * 100 : 0;
                return (
                  <div key={m.method} className="flex items-center gap-2 text-sm">
                    <span className="text-slate-600 w-32 sm:w-40 shrink-0 truncate">{m.method}</span>
                    <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
                      <div className="h-full bg-rose-300" style={{ width: `${Math.min(100, pct)}%` }} />
                    </div>
                    <span className="font-mono text-slate-800 w-24 text-right shrink-0">฿{fmtMoney(m.amount)}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Top spending — per vendor (summed) or biggest individual bills */}
      <div className="card space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="text-sm font-bold text-slate-800">รายจ่ายสูงสุด · Top spending</div>
          <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-[11px]">
            <button type="button" onClick={() => setTopMode("vendor")}
              className={`px-2.5 py-1 rounded-md ${topMode === "vendor" ? "bg-white shadow-sm font-semibold text-slate-700" : "text-slate-500"}`}>รวมตามผู้จำหน่าย</button>
            <button type="button" onClick={() => setTopMode("bill")}
              className={`px-2.5 py-1 rounded-md ${topMode === "bill" ? "bg-white shadow-sm font-semibold text-slate-700" : "text-slate-500"}`}>รายใบ</button>
          </div>
        </div>
        {topExpenses.length === 0 ? (
          <p className="text-xs text-slate-400">ไม่พบรายการรายจ่ายในช่วงเวลานี้</p>
        ) : topMode === "vendor" ? (
          <div className="space-y-1">
            {topVendors.map((v, i) => {
              const pct = topVendors[0].amount > 0 ? (v.amount / topVendors[0].amount) * 100 : 0;
              return (
                <div key={v.vendor} className="w-full flex items-center gap-2 px-1.5 py-1">
                  <span className="w-5 text-xs font-bold text-slate-400 text-right shrink-0">{i + 1}</span>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm text-slate-700 truncate">{v.vendor}</div>
                    <div className="text-[11px] text-slate-400">{v.count.toLocaleString("en-US")} บิล</div>
                    <div className="mt-0.5 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                      <div className="h-full bg-rose-300" style={{ width: `${Math.min(100, pct)}%` }} />
                    </div>
                  </div>
                  <span className="font-mono text-sm text-rose-700 shrink-0 text-right">฿{fmtMoney(v.amount)}</span>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="space-y-1">
            {topExpenses.map((e, i) => {
              const pct = topExpenses[0].amount_total > 0 ? (e.amount_total / topExpenses[0].amount_total) * 100 : 0;
              return (
                <button type="button" key={e.id} onClick={() => setEditExpense(e)}
                  className="w-full flex items-center gap-2 text-left rounded-md px-1.5 py-1 hover:bg-slate-50">
                  <span className="w-5 text-xs font-bold text-slate-400 text-right shrink-0">{i + 1}</span>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm text-slate-700 truncate">{e.vendor_name || e.description || e.category || "ไม่ระบุ"}</div>
                    <div className="text-[11px] text-slate-400 truncate">
                      {fmtDayLabel(e.bill_date)}{e.category ? ` · ${e.category}` : ""}{e.payment_status === "unpaid" ? " · ค้างชำระ" : ""}{e.capex_bucket ? " · " : ""}
                      {e.capex_bucket ? <span className="text-violet-600">FEASIBILITY</span> : null}
                      {e.awaiting_doc ? <span className="text-amber-700"> · รอเอกสาร</span> : null}
                    </div>
                    <div className="mt-0.5 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                      <div className="h-full bg-rose-300" style={{ width: `${Math.min(100, pct)}%` }} />
                    </div>
                  </div>
                  <span className="font-mono text-sm text-rose-700 shrink-0 text-right">฿{fmtMoney(e.amount_total)}</span>
                </button>
              );
            })}
          </div>
        )}
        <p className="text-[11px] text-slate-400">{topMode === "vendor" ? "รวมยอดทั้งช่วงต่อผู้จำหน่าย" : "บิลใหญ่สุดรายใบ · กดเพื่อแก้ไข"}</p>
      </div>

    </div>
  );
}
