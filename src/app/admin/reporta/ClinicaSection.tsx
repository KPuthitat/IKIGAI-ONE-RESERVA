"use client";

import { useState } from "react";
import OwlMascot from "@/app/components/OwlMascot";
import { thaiDate } from "@/lib/revshare";   // shared "15 มิถุนายน 2569" formatter (client-safe, pure)
import { hourSpan, hoursLabel, type HoursWindow } from "@/lib/hours";
// Type-only import (erased from the client bundle, so the server-only db code in
// clinica-analytics is never pulled in) — the single source of truth for the
// shape, re-exported for the rest of the client tree.
import type { ClinicaMonth } from "@/lib/clinica-analytics";
import ClinicaOtherBills from "./clinica/ClinicaOtherBills";
import ClinicaSettlements from "./clinica/ClinicaSettlements";
import ClinicaConfirmedSettlements from "./clinica/ClinicaConfirmedSettlements";
import ClinicaAccountaCard from "./clinica/ClinicaAccountaCard";
export type { ClinicaMonth };

// The คลินิก section of ANALYTICA (owner 2026-09-26). Headline is ยอดบิลรวม,
// split into เงินเข้าจริง (เงินสด/พร้อมเพย์) vs รอเบิกประกัน (AR + aging), plus payer
// mix, revenue categories, top ยา/แล็บ, diagnoses, doctors and peak hours. Every
// money figure carries its count (ครั้ง) in parentheses.

const baht = (n: number) => `${Math.round(n).toLocaleString("th-TH")} บาท`;
/** Money with its count in parentheses — the house style (owner 2026-09-26). */
const bahtC = (n: number, c: number) => `${baht(n)} (${c.toLocaleString("th-TH")} ครั้ง)`;
const intTh = (n: number) => n.toLocaleString("th-TH");

/** Per-day file chip, same look as the restaurant's FileChip (owner 2026-09-27:
 *  ให้เหมือนกัน) — green ✓ when the file is present that day, amber ขาด when not. */
function FileChip({ label, present }: { label: string; present?: boolean }) {
  return present
    ? <span className="inline-flex items-center rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 text-[10px] font-medium">✓{label}</span>
    : <span className="inline-flex items-center rounded-full bg-amber-50 text-amber-700 border border-amber-300 px-2 py-0.5 text-[10px] font-medium">ขาด{label}</span>;
}

// Same ▲▼ symbols + one-decimal format as the restaurant PctChip (owner
// 2026-09-27: "ดูพวกลูกศรด้วย … ให้เหมือนกัน อย่าแหวก"). Exported so the clinic
// weekly card shares one copy (no drift between the two clinic cards).
export function Pct({ pct }: { pct: number | null }) {
  if (pct == null) return <span className="text-slate-300">—</span>;
  const up = pct >= 0;
  return <span className={up ? "text-emerald-600" : "text-rose-600"}>{up ? "▲" : "▼"} {Math.abs(pct).toFixed(1)}%</span>;
}
function Bar({ value, max, tone = "bg-brand" }: { value: number; max: number; tone?: string }) {
  return (
    <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden">
      <div className={`h-full ${tone}`} style={{ width: `${max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0}%` }} />
    </div>
  );
}

type TopPattern = {
  visitsYear: number; cadence: string; avgGapDays: number | null; lastVisitLabel: string; daysSinceLast: number; overdue: boolean;
  months: number[]; phase: { label: string; count: number } | null; phaseCounts: { early: number; mid: number; late: number };
  weekday: { label: string; count: number } | null; nearHoliday: { count: number; names: string[] };
};
type TopSpender = { rank: number; hn: string; net: number; paid: number; due: number; bills: number; firstDate: string; lastDate: string; pattern: TopPattern | null };
type TopSpenderGroup = { group: string; net: number; paid: number; due: number; bills: number; patients: number; top: TopSpender[] };
type ClinicaTopSpenders = { scope: "all" | "year"; from: string | null; to: string | null; patients: number; bills: number; net: number; groups: TopSpenderGroup[] };

/** One patient block — the same layout as the corporate-customer card
 *  (owner 2026-10-04: "อยากได้ทรงนี้"): rank + HN and the money on top, four
 *  labelled facts, then the 12-month visit strip. */
function TopSpenderBlock({ t }: { t: TopSpender }) {
  const p = t.pattern;
  const n = p?.visitsYear ?? 0;
  const phaseClear = !!p && !!p.phase && n >= 2 && p.phase.count * 2 >= n;
  const dayClear = !!p && !!p.weekday && n >= 2 && p.weekday.count * 2 >= n;
  const peak = Math.max(1, ...(p?.months ?? [0]));
  return (
    <div className={`rounded-xl border px-4 py-3 ${p?.overdue ? "border-amber-200 bg-amber-50/40" : "border-slate-100 bg-white"}`}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-slate-100 text-[11px] font-bold text-slate-600">{t.rank}</span>
            <span className="font-semibold text-slate-800 font-mono tracking-wide">{t.hn}</span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap mt-1">
            {t.due > 0.5 && <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-50 text-rose-600">ค้างเบิก {baht(t.due)}</span>}
            {p?.overdue && <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">เงียบนานกว่ารอบปกติ — ควรติดต่อ</span>}
          </div>
        </div>
        <div className="text-right shrink-0">
          <div className="text-lg font-bold text-slate-800 tabular-nums leading-tight">{baht(t.net)}</div>
          <div className="text-[11px] text-slate-500">สะสม {intTh(t.bills)} บิล{t.bills > 0 ? ` · เฉลี่ยบิลละ ${baht(t.net / t.bills)}` : ""}</div>
        </div>
      </div>
      {p && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-2 mt-3 text-sm">
            <div>
              <div className="text-[10px] uppercase tracking-wide text-slate-400">ความถี่</div>
              <div className="text-slate-800">{p.cadence}</div>
              {p.avgGapDays != null && <div className="text-[11px] text-slate-500">ห่างกันครั้งละ ~{intTh(p.avgGapDays)} วัน</div>}
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wide text-slate-400">มักมาเมื่อไหร่</div>
              {n === 0 ? <div className="text-slate-300">—</div> : (
                <>
                  <div className="text-slate-800">{phaseClear ? `${p.phase!.label} (${p.phase!.count} จาก ${n} ครั้ง)` : n === 1 ? `${p.phase?.label ?? "—"} (มาครั้งเดียว)` : "ช่วงเวลาไม่แน่นอน"}</div>
                  {n >= 2 && <div className="text-[11px] text-slate-500">ต้นเดือน {p.phaseCounts.early} · กลางเดือน {p.phaseCounts.mid} · ปลายเดือน {p.phaseCounts.late} ครั้ง</div>}
                  <div className={`text-[11px] mt-0.5 ${dayClear ? "text-slate-800" : "text-slate-500"}`}>
                    {p.weekday ? (dayClear ? `ส่วนใหญ่วัน${p.weekday.label} (${p.weekday.count} จาก ${n} ครั้ง)` : n === 1 ? `วัน${p.weekday.label}` : `ไม่มีวันประจำ บ่อยสุดวัน${p.weekday.label} (${p.weekday.count} จาก ${n} ครั้ง)`) : ""}
                  </div>
                </>
              )}
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wide text-slate-400">ใกล้วันหยุด</div>
              {p.nearHoliday.count > 0 ? (
                <>
                  <div className="text-amber-800">{intTh(p.nearHoliday.count)} ครั้ง</div>
                  <div className="text-[11px] text-slate-500">{p.nearHoliday.names.slice(0, 2).join(", ")}</div>
                </>
              ) : <div className="text-slate-400">ไม่มี</div>}
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wide text-slate-400">มาล่าสุด</div>
              <div className="text-slate-800">{p.lastVisitLabel}</div>
              <div className={`text-[11px] ${p.overdue ? "text-amber-700 font-medium" : "text-slate-500"}`}>{p.daysSinceLast > 0 ? `${intTh(p.daysSinceLast)} วันก่อน` : "วันนี้"}</div>
            </div>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <span className="text-[10px] uppercase tracking-wide text-slate-400 shrink-0">รายเดือน</span>
            <div className="flex gap-1 flex-1 max-w-sm">
              {p.months.map((v, i) => (
                <div key={i} className="flex-1 min-w-0 text-center" title={`เดือนที่ ${i + 1}: ${v} ครั้ง`}>
                  <div className={`h-5 rounded flex items-center justify-center text-[10px] tabular-nums ${v > 0 ? (v / peak >= 0.67 ? "bg-emerald-500 text-white" : "bg-emerald-200 text-emerald-900") : "bg-slate-100 text-slate-300"}`}>{v > 0 ? v : ""}</div>
                  <div className="text-[9px] text-slate-400 mt-0.5">{i + 1}</div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** "ใคร 10 อันดับแรกของแต่ละสิทธิ์" — cumulative spend per patient (HN) within
 *  each payer group (เงินสด, each insurer / corporate). Hidden by default and
 *  fetched only when opened (owner 2026-10-03: ซ่อนไว้ กดเปิดดูได้), so HN-level
 *  figures never ride along in the month payload. For granting privileges. */
function TopSpendersPanel() {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<"all" | "year">("all");
  const [data, setData] = useState<ClinicaTopSpenders | null>(null);
  const [busy, setBusy] = useState(false);
  // How many ranks to show per group — 3 / 5 / 10 (owner 2026-10-04: ไม่ให้เยอะเกินไป).
  // Remembered per browser; the data always holds the top 10.
  const [topN, setTopN] = useState<3 | 5 | 10>(() => {
    try { const v = Number(window.localStorage.getItem("clinicaTopN")); return v === 5 || v === 10 ? v : 3; } catch { return 3; }
  });
  const pickN = (n: 3 | 5 | 10) => { setTopN(n); try { window.localStorage.setItem("clinicaTopN", String(n)); } catch { /* ignore */ } };

  async function load(s: "all" | "year") {
    setBusy(true);
    try {
      const r = await fetch(`/api/admin/reporta/view?clinicaTop=1&scope=${s}`, { cache: "no-store" }).then((x) => x.json());
      if (r?.ok) setData(r.clinicaTop);
    } catch { /* keep the previous view */ } finally { setBusy(false); }
  }
  const toggle = () => { const next = !open; setOpen(next); if (next && (!data || data.scope !== scope)) load(scope); };
  const pick = (s: "all" | "year") => { setScope(s); load(s); };

  return (
    <div className="card space-y-2">
      <button type="button" onClick={toggle} className="w-full flex items-center justify-between gap-2 text-left">
        <div>
          <h3 className="font-bold text-slate-800 text-sm">ผู้ใช้จ่ายสูงสุดตามสิทธิ์</h3>
          <p className="text-[11px] text-slate-500 mt-0.5">ยอดสะสมต่อคนไข้ (HN) แยกตามกลุ่มผู้จ่าย: เงินสด ประกันกลุ่มแต่ละบริษัท พร้อมความถี่และช่วงที่มา — สำหรับพิจารณามอบสิทธิพิเศษ · ซ่อนไว้ กดเพื่อเปิดดู</p>
        </div>
        <span className="text-slate-400 text-xs shrink-0">{open ? "▲ ซ่อน" : "▼ เปิดดู"}</span>
      </button>
      {open && (
        <div className="space-y-4 pt-1 border-t border-slate-100">
          <div className="flex items-center gap-1.5 text-xs flex-wrap">
            {(["all", "year"] as const).map((s) => (
              <button key={s} type="button" onClick={() => pick(s)}
                className={`px-2.5 py-1 rounded-full border ${scope === s ? "bg-brand text-white border-brand" : "bg-white text-slate-600 border-slate-200"}`}>
                {s === "all" ? "สะสมทั้งหมดที่นำเข้า" : "เฉพาะปีนี้"}
              </button>
            ))}
            <span className="text-slate-300 mx-1">|</span>
            <span className="text-slate-500">แสดง</span>
            {([3, 5, 10] as const).map((n) => (
              <button key={n} type="button" onClick={() => pickN(n)}
                className={`px-2.5 py-1 rounded-full border ${topN === n ? "bg-brand text-white border-brand" : "bg-white text-slate-600 border-slate-200"}`}>
                {n} อันดับ
              </button>
            ))}
            {data && data.from && data.to && <span className="text-slate-400 ml-1">ข้อมูล {thaiDate(data.from)} – {thaiDate(data.to)} · {intTh(data.patients)} คนไข้ · {intTh(data.bills)} บิล · {baht(data.net)}</span>}
          </div>
          {busy ? (
            <p className="text-sm text-slate-400 text-center py-3">กำลังโหลด…</p>
          ) : !data || data.groups.length === 0 ? (
            <p className="text-sm text-slate-400 text-center py-3">ยังไม่มีบิลในช่วงนี้</p>
          ) : (
            data.groups.map((g) => {
              const rows = g.top.slice(0, topN);
              return (
                <div key={g.group} className="space-y-2">
                  <div className="flex items-baseline justify-between gap-2 flex-wrap">
                    <div className="font-bold text-slate-800">{g.group}</div>
                    <div className="text-[11px] text-slate-500">{bahtC(g.net, g.bills)} · {intTh(g.patients)} คนไข้{g.due > 0.5 ? ` · ค้างเบิก ${baht(g.due)}` : ""}</div>
                  </div>
                  {rows.map((t) => <TopSpenderBlock key={t.hn} t={t} />)}
                </div>
              );
            })
          )}
          <p className="text-[10px] text-slate-400">ระบุด้วยรหัสคนไข้ (HN) จากไฟล์ Invoice เท่านั้น ไม่มีชื่อ · ไฟล์ไม่ระบุวิธีชำระ กลุ่ม “เงินสด” จึงรวมเงินสดและพร้อมเพย์ · ไม่แสดงคนไข้ที่ไม่มาเกิน 12 เดือน · ยอดสะสม = รวมสุทธิของบิลทั้งหมดในช่วงที่เลือก · ความถี่และช่วงที่มาคิดจากบิลของปีปัจจุบัน (หรือปีที่เลือก) · บิลวันเดียวกันนับเป็น 1 ครั้ง · “เงียบนานกว่าปกติ” = ไม่มาเกิน 1.5 เท่าของระยะห่างปกติ</p>
        </div>
      )}
    </div>
  );
}

export default function ClinicaSection({ c, onChanged, onSendReport, sentAt, canSend, disabledReason, hours, onSendDay }: {
  c: ClinicaMonth;
  onChanged?: () => void;   // reload the month after a hand-keyed bill changes
  onSendReport?: () => void;
  sentAt?: string | null;
  canSend?: boolean;
  disabledReason?: string;
  hours?: HoursWindow | null;
  onSendDay?: (date: string) => void;   // send one day's clinic summary to the HOD group
}) {
  const [showAllDays, setShowAllDays] = useState(false);
  const maxCat = Math.max(1, ...c.categories.map((x) => x.net));
  const maxItem = Math.max(1, ...c.topItems.map((x) => x.net));
  const maxDx = Math.max(1, ...c.topDiagnoses.map((x) => x.count));
  const maxPayer = Math.max(1, ...c.payers.map((x) => x.net));
  const maxDaily = Math.max(1, ...c.daily.map((x) => x.net));
  const totalPatientsMix = c.newPatients + c.returningPatients;
  const maxDemoAge = Math.max(1, ...c.demographics.ageBands.map((x) => x.count));
  const arPct = c.billNet > 0 ? Math.round((c.due / c.billNet) * 100) : 0;
  // Hour axis: pinned to the branch's operating hours when set (owner 2026-09-27:
  // "ตรึงเป็นเวลาเปิด"), but always extended to cover any hour that has a bill so
  // nothing is hidden. Break hours are flagged so they can render muted.
  const hourBars: Array<{ hour: number; count: number; brk: boolean }> = (() => {
    if (!c.hours.length) return [];
    const byHour = new Map(c.hours.map((h) => [h.hour, h.count]));
    const span = hourSpan(hours, c.hours[0].hour, c.hours[c.hours.length - 1].hour);
    if (!span) return [];
    return span.hours.map((h) => ({ hour: h, count: byHour.get(h) ?? 0, brk: span.isBreak(h) }));
  })();
  const maxHour = Math.max(1, ...hourBars.map((h) => h.count));
  // Zero-fill missing days between the first and last billed day so a sparse
  // month reads honestly (same rule as the hour axis).
  const dailyBars = (() => {
    if (!c.daily.length) return c.daily;
    const nextDay = (d: string) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
    const byDate = new Map(c.daily.map((d) => [d.date, d]));
    const out: typeof c.daily = [];
    for (let cur = c.daily[0].date, last = c.daily[c.daily.length - 1].date; cur <= last; cur = nextDay(cur)) {
      out.push(byDate.get(cur) ?? { date: cur, net: 0, count: 0 });
    }
    return out;
  })();

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h2 className="text-lg font-bold text-slate-800">คลินิก · วิเคราะห์เชิงลึก</h2>
        {onSendReport && (
          <div className="flex items-center gap-2 flex-wrap">
            {sentAt && <span className="text-xs text-emerald-600">✓ ส่งสรุปเดือนแล้ว</span>}
            {!canSend && disabledReason && <span className="text-xs text-amber-600">{disabledReason}</span>}
            <button onClick={onSendReport} disabled={!canSend} title={!canSend ? disabledReason : undefined}
              className="btn-success text-sm px-4 py-2 disabled:opacity-50">
              {sentAt ? "ส่งรายงานผู้บริหารอีกครั้ง" : "ส่งรายงานผู้บริหาร"}
            </button>
          </div>
        )}
      </div>

      {/* บทสรุป & คำแนะนำจากน้องฮูก — mirrors the restaurant report's summary card
          (owner 2026-09-26). Sits on top so the read starts with the takeaway. */}
      {c.advice.length > 0 && (
        <div className="card">
          <div className="flex items-start gap-3">
            <OwlMascot size={40} mood="thinking" className="shrink-0" ariaLabel="น้องฮูก" />
            <div className="min-w-0">
              <h3 className="font-bold text-slate-800 text-sm">สรุป &amp; คำแนะนำจากน้องฮูก</h3>
              <ul className="space-y-1 mt-1">
                {c.advice.map((line, i) => (
                  <li key={i} className="flex gap-2 text-sm text-slate-700">
                    <span className="text-brand">•</span><span>{line}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* Headline */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="card col-span-2 md:col-span-1">
          <div className="text-xs text-slate-500">ยอดบิลรวมเดือนนี้</div>
          <div className="text-xl font-bold text-slate-800 tabular-nums">{baht(c.billNet)}</div>
          <div className="text-[11px] text-slate-400">{c.billCount.toLocaleString("th-TH")} ครั้ง</div>
          <div className="text-[11px] mt-0.5">เทียบเดือนก่อน <Pct pct={c.billNetMomPct} />{c.prevBillNet != null && <span className="text-slate-400"> ({baht(c.prevBillNet)})</span>}</div>
          <div className="text-[11px]">เทียบปีก่อน <Pct pct={c.billNetYoyPct} />{c.lastYearBillNet != null && <span className="text-slate-400"> ({baht(c.lastYearBillNet)})</span>}</div>
        </div>
        <div className="card">
          <div className="text-xs text-slate-500">เงินเข้าจริง (เงินสด/พร้อมเพย์)</div>
          <div className="text-lg font-bold text-emerald-700 tabular-nums">{baht(c.paid)}</div>
        </div>
        <div className="card">
          <div className="text-xs text-slate-500">รอเบิก (บิลเดือนนี้)</div>
          <div className="text-lg font-bold text-rose-600 tabular-nums">{baht(c.due)}</div>
          <div className="text-[10px] text-slate-400">{arPct}% ของยอดบิลเดือนนี้</div>
        </div>
        <div className="card">
          <div className="text-xs text-slate-500">คนไข้ (บิล)</div>
          <div className="text-lg font-bold text-slate-800 tabular-nums">{c.patientCount.toLocaleString("th-TH")} คน</div>
          <div className="text-[10px] text-slate-400">เฉลี่ย/บิล {c.avgPerBill != null ? baht(c.avgPerBill) : "—"}</div>
        </div>
      </div>

      {/* Monthly target + month-end projection (owner 2026-09-26) — set the target
          on the ตั้งค่ากลุ่ม LINE page. */}
      {c.target && (
        <div className="card space-y-1">
          <div className="flex items-baseline justify-between gap-2 text-sm">
            <span className="text-slate-500">เป้ายอดบิลเดือนนี้ · {baht(c.target.target)}</span>
            <span className={`font-bold ${c.target.pct >= 100 ? "text-emerald-600" : "text-slate-700"}`}>{c.target.pct.toFixed(0)}% ของเป้า</span>
          </div>
          <div className="h-2.5 rounded-full bg-slate-200 overflow-hidden">
            <div className={`h-full ${c.target.pct >= 100 ? "bg-emerald-500" : "bg-emerald-400"}`} style={{ width: `${Math.min(100, c.target.pct)}%` }} />
          </div>
          <div className="text-[11px] text-slate-500">
            {c.target.isCurrent
              ? <>คาดสิ้นเดือน <b className={c.target.onTrack ? "text-emerald-600" : "text-amber-600"}>{baht(c.target.projected)}</b> ({c.target.projectedPct.toFixed(0)}% ของเป้า) · {c.target.onTrack ? "มีแนวโน้มถึงเป้า ✓" : "ต่ำกว่าเป้า ต้องเร่ง"}</>
              : <>ทำได้จริง <b className={c.target.pct >= 100 ? "text-emerald-600" : "text-amber-600"}>{baht(c.billNet)}</b> ({c.target.pct.toFixed(0)}% ของเป้า) · {c.target.pct >= 100 ? "ถึงเป้า ✓" : "ไม่ถึงเป้า"}</>}
          </div>
        </div>
      )}

      {/* รายวันทั้งเดือน — file-completeness list mirroring the restaurant's
          (owner 2026-09-27: "ดูตัวอย่าง … เลียนแบบให้หมด"). Each operating day shows
          its bills/patients + ✓Invoice/✓OPD chips; "missing" is read from the data,
          so a day that already has bills never reads as missing Invoice. */}
      {c.monthDays.length > 0 && (() => {
        // The receipt chip only applies from the first day a Receipt Report covers,
        // so months imported before receipts existed are not flagged.
        const wantRec = (d: { date: string }) => c.receiptsFrom != null && d.date >= c.receiptsFrom;
        const needRec = c.monthDays.some(wantRec);
        const inc = c.monthDays.filter((d) => !(d.hasInvoice && d.hasOpd && (!wantRec(d) || d.hasReceipt)));
        const missInv = c.monthDays.filter((d) => !d.hasInvoice).length;
        const missOpd = c.monthDays.filter((d) => !d.hasOpd).length;
        const missRec = c.monthDays.filter((d) => wantRec(d) && !d.hasReceipt).length;
        return (
          <div className="card space-y-2">
            {inc.length === 0 ? (
              <div className="text-xs text-emerald-600">✓ ทุกวันที่มีข้อมูลในเดือนนี้ ลงไฟล์ครบแล้ว ({needRec ? "Invoice + ใบเสร็จ + OPD" : "Invoice + OPD"})</div>
            ) : (
              <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800">
                มี <b>{inc.length}</b> วันที่ลงไฟล์ไม่ครบ —
                {missInv > 0 && <> ขาด Invoice {missInv} วัน</>}
                {missInv > 0 && missOpd > 0 && <> · </>}
                {missOpd > 0 && <> ขาด OPD {missOpd} วัน</>}
                {missRec > 0 && (missInv > 0 || missOpd > 0) && <> · </>}
                {missRec > 0 && <> ขาดใบเสร็จ {missRec} วัน</>}
              </div>
            )}
            <button type="button" onClick={() => setShowAllDays((v) => !v)}
              className="w-full flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50">
              <span>รายวันทั้งเดือน ({intTh(c.monthDays.length)} วัน)</span>
              <span className="text-slate-400">{showAllDays ? "ซ่อน ▲" : "ดูรายวัน ▼"}</span>
            </button>
            {showAllDays && (
              <div className="divide-y divide-slate-100">
                {c.monthDays.map((d) => (
                  <div key={d.date} className="flex items-center justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-800">{thaiDate(d.date)}</div>
                      <div className="text-xs text-slate-500">{d.hasInvoice ? `${intTh(d.bills)} บิล · ${intTh(d.patients)} คน` : "ยังไม่มีบิล"}</div>
                      <div className="flex flex-wrap gap-1 mt-1">
                        <FileChip label="Invoice" present={d.hasInvoice} />
                        {wantRec(d) && <FileChip label="ใบเสร็จ" present={d.hasReceipt} />}
                        <FileChip label="OPD" present={d.hasOpd} />
                      </div>
                    </div>
                    <div className="flex items-center gap-2 whitespace-nowrap">
                      <div className="text-sm font-bold text-slate-900">{d.hasInvoice ? baht(d.net) : "—"}</div>
                      {onSendDay && d.hasInvoice && (
                        <button type="button" onClick={() => onSendDay(d.date)}
                          className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100"
                          title="ส่งสรุปคลินิกวันนี้เข้ากลุ่มบริหาร">ส่ง</button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {/* Patient growth (new vs returning) + demographics (owner 2026-09-26) */}
      {(totalPatientsMix > 0 || c.demographics.male + c.demographics.female + c.demographics.other > 0) && (
        <div className="card grid md:grid-cols-2 gap-4">
          {totalPatientsMix > 0 && (
            <div className="space-y-1.5">
              <h3 className="font-bold text-slate-800 text-sm">คนไข้ใหม่ vs กลับมาซ้ำ</h3>
              {([["คนไข้ใหม่", c.newPatients, "bg-emerald-400"], ["กลับมาซ้ำ", c.returningPatients, "bg-sky-400"]] as Array<[string, number, string]>).map(([lb, v, tone]) => (
                <div key={lb} className="text-[11px]">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-slate-600">{lb}</span>
                    <span className="text-slate-700 tabular-nums">{v.toLocaleString("th-TH")} คน ({Math.round((v / totalPatientsMix) * 100)}%)</span>
                  </div>
                  <Bar value={v} max={totalPatientsMix} tone={tone} />
                </div>
              ))}
              <p className="text-[10px] text-slate-400">คนไข้ใหม่ = บิลแรกสุด (ทุกงวด) อยู่ในเดือนนี้</p>
            </div>
          )}
          <div className="space-y-1.5">
            <h3 className="font-bold text-slate-800 text-sm">ประชากรคนไข้ (จาก OPD)</h3>
            <div className="flex gap-3 text-[11px] text-slate-700">
              <span>ชาย <b className="tabular-nums">{c.demographics.male.toLocaleString("th-TH")}</b></span>
              <span>หญิง <b className="tabular-nums">{c.demographics.female.toLocaleString("th-TH")}</b></span>
              {c.demographics.other > 0 && <span>อื่นๆ <b className="tabular-nums">{c.demographics.other.toLocaleString("th-TH")}</b></span>}
            </div>
            {c.demographics.withAge > 0 ? (
              <div className="space-y-1 pt-0.5">
                {c.demographics.ageBands.map((a) => (
                  <div key={a.label} className="text-[11px]">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-slate-600">{a.label} ปี</span>
                      <span className="text-slate-700 tabular-nums">{a.count.toLocaleString("th-TH")} คน</span>
                    </div>
                    <Bar value={a.count} max={maxDemoAge} tone="bg-indigo-300" />
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[10px] text-slate-400">ยังไม่มีวันเกิดในไฟล์ OPD สำหรับคิดช่วงอายุ</p>
            )}
          </div>
        </div>
      )}

      {/* Daily billing trend (owner 2026-09-26) */}
      {c.daily.length > 0 && (
        <div className="card space-y-1.5">
          <h3 className="font-bold text-slate-800 text-sm">ยอดบิลรายวัน</h3>
          <div className="flex items-end gap-0.5 h-24">
            {dailyBars.map((d) => (
              <div key={d.date} className="flex-1 flex flex-col items-center justify-end" title={`${d.date} · ${baht(d.net)} · ${d.count} บิล`}>
                <div className="w-full bg-teal-400 rounded-t" style={{ height: `${Math.max(3, Math.round((d.net / maxDaily) * 80))}px` }} />
                <span className="text-[8px] text-slate-400">{d.date.slice(8, 10)}</span>
              </div>
            ))}
          </div>
          <p className="text-[10px] text-slate-400">แต่ละแท่ง = ยอดบิลรวมของวันนั้น (แตะเพื่อดูยอด/จำนวนบิล)</p>
        </div>
      )}

      <ClinicaAccountaCard stamp={`${c.arTotal}:${c.billCount}:${c.pendingSettlements}`} />

      {/* Late payments of receivables, waiting for the real date + channel */}
      <ClinicaSettlements pending={c.pendingSettlements} stamp={`${c.arTotal}:${c.billCount}:${c.due}`} />
      <ClinicaConfirmedSettlements stamp={`${c.arTotal}:${c.billCount}:${c.due}`} />
      <ClinicaOtherBills ym={`${c.year}-${String(c.month).padStart(2, "0")}`} onChanged={() => onChanged?.()} />

      {/* Cash-in by channel, from the Receipt Report */}
      {c.channelMix.length > 0 && (() => {
        const taken = c.channelMix.filter((m) => m.kind !== "receivable");
        const toAr = c.channelMix.filter((m) => m.kind === "receivable");
        const maxMix = Math.max(1, ...c.channelMix.map((m) => m.amount));
        return (
          <div className="card space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="font-bold text-slate-800 text-sm">ช่องทางรับเงิน (ตามใบเสร็จเดือนนี้)</h3>
              <span className="text-sm font-bold text-emerald-600">{baht(taken.reduce((s, m) => s + m.amount, 0))}</span>
            </div>
            <div className="space-y-1.5">
              {c.channelMix.map((m) => (
                <div key={m.channel}>
                  <div className="flex items-baseline justify-between gap-2 text-[11px]">
                    <span className="text-slate-600 truncate">{m.kind === "receivable" ? `ค้างรับ · ${m.label}` : m.label}</span>
                    <span className={`tabular-nums whitespace-nowrap ${m.kind === "receivable" ? "text-rose-600" : "text-slate-700"}`}>{bahtC(m.amount, m.count)}</span>
                  </div>
                  <Bar value={m.amount} max={maxMix} tone={m.kind === "receivable" ? "bg-rose-300" : m.kind === "cash" ? "bg-emerald-400" : "bg-sky-400"} />
                </div>
              ))}
            </div>
            {toAr.length > 0 && <p className="text-[10px] text-slate-400">ค้างรับ = ส่วนที่ประกัน/บริษัทจ่ายทีหลัง ยังไม่ใช่เงินเข้า</p>}
          </div>
        );
      })()}

      {/* AR aging + payer owing */}
      {c.arTotal > 0 && (
        <div className="card space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-slate-800 text-sm">ค้างชำระคงค้าง · รอเบิกประกัน (ทุกงวด · ณ วันนี้)</h3>
            <span className="text-sm font-bold text-rose-600">{baht(c.arTotal)}</span>
          </div>
          <div className="grid grid-cols-4 gap-2 text-center">
            {[["0–30 วัน", c.arAging.d0_30], ["31–60", c.arAging.d31_60], ["61–90", c.arAging.d61_90], ["90+ วัน", c.arAging.d90p]].map(([lb, v], i) => (
              <div key={i} className="rounded-lg border border-slate-200 p-2">
                <div className="text-[10px] text-slate-400">{lb as string}</div>
                <div className={`text-sm font-bold tabular-nums ${i >= 2 && (v as number) > 0 ? "text-rose-600" : "text-slate-700"}`}>{baht(v as number)}</div>
              </div>
            ))}
          </div>
          <div className="space-y-1.5 pt-1">
            {c.arByPayer.slice(0, 6).map((p) => {
              // Per-payer aging: which buckets this payer's outstanding sits in, so
              // the owner can tell who is overdue how long (owner 2026-09-26).
              // Bills with no/invalid bill_date can't be aged, so they sit in
              // p.due but in no bucket. Surface the remainder as "ไม่ระบุวันที่" so
              // the breakdown reconciles with the owed figure (owner 2026-09-26).
              const bucketSum = p.aging.d0_30 + p.aging.d31_60 + p.aging.d61_90 + p.aging.d90p;
              const undated = Math.round((p.due - bucketSum) * 100) / 100;
              const buckets: Array<[string, number, boolean]> = [
                ["0–30 วัน", p.aging.d0_30, false], ["31–60 วัน", p.aging.d31_60, false],
                ["61–90 วัน", p.aging.d61_90, true], ["90+ วัน", p.aging.d90p, true],
                ...(undated > 0.5 ? [["ไม่ระบุวันที่", undated, false] as [string, number, boolean]] : []),
              ];
              const shown = buckets.filter(([, v]) => v > 0.5);
              return (
                <div key={p.group}>
                  <div className="flex items-baseline justify-between gap-2 text-[11px]">
                    <span className="text-slate-600 truncate">{p.group}</span>
                    <span className="text-rose-600 tabular-nums whitespace-nowrap">{bahtC(p.due, p.count)}</span>
                  </div>
                  {shown.length > 0 && (
                    <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] mt-0.5">
                      {shown.map(([lb, v, old]) => (
                        <span key={lb} className={old ? "text-rose-500" : "text-slate-400"}>{lb}: {baht(v)}</span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <p className="text-[10px] text-slate-400">อายุหนี้นับจากวันที่ในบิลถึงวันนี้ · เกิน 60 วันแสดงเป็นสีแดง</p>
        </div>
      )}

      {/* Payer mix */}
      {c.payers.length > 0 && (
        <div className="card space-y-1.5">
          <h3 className="font-bold text-slate-800 text-sm">สัดส่วนตามกลุ่มผู้จ่าย</h3>
          {c.payers.slice(0, 8).map((p) => (
            <div key={p.group} className="text-[11px]">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-slate-600 truncate">{p.group}</span>
                <span className="text-slate-700 tabular-nums whitespace-nowrap">{bahtC(p.net, p.count)}{p.due > 0.5 && <span className="text-rose-500"> · ค้าง {baht(p.due)}</span>}</span>
              </div>
              <Bar value={p.net} max={maxPayer} tone={p.due > 0.5 ? "bg-rose-300" : "bg-emerald-400"} />
            </div>
          ))}
        </div>
      )}

      {/* Top spenders per payer group (owner 2026-10-03) — hidden until opened. */}
      <TopSpendersPanel />

      {/* Revenue by category */}
      {c.categories.length > 0 && (
        <div className="card space-y-1.5">
          <h3 className="font-bold text-slate-800 text-sm">โครงสร้างรายได้</h3>
          {c.categories.map((cat) => (
            <div key={cat.key} className="text-[11px]">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-slate-600">{cat.label}</span>
                <span className="text-slate-700 tabular-nums whitespace-nowrap">{bahtC(cat.net, cat.count)}</span>
              </div>
              <Bar value={cat.net} max={maxCat} />
            </div>
          ))}
        </div>
      )}

      <div className="grid md:grid-cols-2 gap-4">
        {/* Top items (drugs/labs/services) */}
        {c.topItems.length > 0 && (
          <div className="card space-y-1.5">
            <h3 className="font-bold text-slate-800 text-sm">รายการทำเงินสูงสุด</h3>
            {c.topItems.slice(0, 8).map((it) => (
              <div key={it.name} className="text-[11px]">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-slate-600 truncate">{it.name}</span>
                  <span className="text-slate-700 tabular-nums whitespace-nowrap">{baht(it.net)} ({it.qty.toLocaleString("th-TH")} ครั้ง)</span>
                </div>
                <Bar value={it.net} max={maxItem} tone="bg-violet-400" />
              </div>
            ))}
          </div>
        )}

        {/* Diagnoses */}
        {c.topDiagnoses.length > 0 && (
          <div className="card space-y-1.5">
            <h3 className="font-bold text-slate-800 text-sm">วินิจฉัยที่พบบ่อย</h3>
            {c.topDiagnoses.slice(0, 8).map((d) => (
              <div key={d.name} className="text-[11px]">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-slate-600 truncate">{d.name}</span>
                  <span className="text-slate-700 tabular-nums whitespace-nowrap">{d.count.toLocaleString("th-TH")} ครั้ง</span>
                </div>
                <Bar value={d.count} max={maxDx} tone="bg-sky-400" />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Doctors + hours */}
      <div className="grid md:grid-cols-2 gap-4">
        {c.doctors.length > 0 && (
          <div className="card space-y-1">
            <h3 className="font-bold text-slate-800 text-sm">ผู้ป่วยต่อแพทย์ (visit)</h3>
            {c.doctors.map((d) => (
              <div key={d.name} className="flex items-baseline justify-between gap-2 text-[11px]">
                <span className="text-slate-600 truncate">{d.name}</span>
                <span className="text-slate-700 tabular-nums">{d.count.toLocaleString("th-TH")} ครั้ง</span>
              </div>
            ))}
            <div className="text-[10px] text-slate-400 pt-0.5">รวม {c.visitCount.toLocaleString("th-TH")} visit · {c.visitPatientCount.toLocaleString("th-TH")} คนไข้</div>
          </div>
        )}
        {c.hours.length > 0 && (
          <div className="card space-y-1.5">
            <h3 className="font-bold text-slate-800 text-sm">ช่วงเวลาที่คนไข้เข้ามาก (ตามบิล)</h3>
            <div className="flex items-end gap-1 h-20">
              {hourBars.map((h) => (
                <div key={h.hour} className="flex-1 flex flex-col items-center justify-end gap-0.5">
                  <div className={`w-full rounded-t ${h.brk ? "bg-slate-200" : "bg-amber-400"}`} style={{ height: `${Math.max(4, Math.round((h.count / maxHour) * 64))}px` }} title={h.brk ? `พัก · ${h.count} ครั้ง` : `${h.count} ครั้ง`} />
                  <span className="text-[9px] text-slate-400">{String(h.hour).padStart(2, "0")}</span>
                </div>
              ))}
            </div>
            {hoursLabel(hours) && <p className="text-[10px] text-slate-400">เวลาทำการ {hoursLabel(hours)} · แกนตรึงตามเวลาทำการ</p>}
          </div>
        )}
      </div>
    </div>
  );
}
