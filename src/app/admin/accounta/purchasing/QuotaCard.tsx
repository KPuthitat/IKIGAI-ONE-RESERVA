"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import { humanizeApiError } from "@/lib/error-messages";

// Monthly material-purchase quota (owner 2026-12-05): forecast = average daily sales since the 1st × selling days;
// quota = forecast × (COG% + reserve%); PRs keyed are deducted at once. Shows what is left to manage and lets the
// team tick the days the shop is closed this month.

export type QuotaView = {
  month: string; today: string; daysInMonth: number;
  salesToDate: number; avgDaily: number | null; elapsedSellingDays: number; sellingDaysTotal: number;
  forecast: number; basis: "forecast" | "target";
  cogPct: number; reservePct: number; baseBudget: number; reserveAmount: number; monthBudget: number;
  prCommitted: number; prCount: number; billsSpent: number; spent: number; remaining: number;
  closedDates: string[]; closedWeekdays: number[];
};

const baht = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 0 });

export default function QuotaCard({ q }: { q: QuotaView }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [closed, setClosed] = useState<string[]>(q.closedDates);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const over = q.remaining < 0;
  const usedPct = q.monthBudget > 0 ? Math.min(100, Math.round((q.spent / q.monthBudget) * 100)) : 0;

  const days = Array.from({ length: q.daysInMonth }, (_, i) => `${q.month}-${String(i + 1).padStart(2, "0")}`);
  const weeklyClosed = (iso: string) => q.closedWeekdays.includes(new Date(`${iso}T00:00:00Z`).getUTCDay());
  const toggle = (iso: string) => setClosed((c) => (c.includes(iso) ? c.filter((x) => x !== iso) : [...c, iso].sort()));
  const dirty = closed.join() !== q.closedDates.join();

  async function save() {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(apiUrl("/api/admin/accounta/closed-dates"), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ month: q.month, dates: closed })
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setMsg({ ok: false, text: humanizeApiError(j, "บันทึกไม่สำเร็จ") }); return; }
      setMsg({ ok: true, text: "บันทึกแล้ว — โควตาคำนวณใหม่" });
      router.refresh();
    } catch { setMsg({ ok: false, text: "เชื่อมต่อไม่สำเร็จ ลองใหม่อีกครั้ง" }); }
    finally { setBusy(false); }
  }

  return (
    <div className={`card space-y-3 ${over ? "!border-rose-300" : ""}`}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Raw-material purchase quota</div>
          <h2 className="text-lg font-bold text-slate-800">โควตาสั่งซื้อวัตถุดิบเดือนนี้</h2>
          <p className="text-xs text-slate-500 mt-0.5">PR ที่คีย์เข้าระบบหักจากโควตาทันที · คำนวณจากยอดขายเฉลี่ยรายวันตั้งแต่ต้นเดือน × จำนวนวันขาย</p>
        </div>
        <div className="text-right">
          <div className="text-xs text-slate-500">คงเหลือให้บริหารจัดการ</div>
          <div className={`text-3xl font-bold tabular-nums ${over ? "text-rose-600" : "text-emerald-700"}`}>{baht(q.remaining)} <span className="text-sm font-medium">บาท</span></div>
        </div>
      </div>

      <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden">
        <div className={`h-full ${over ? "bg-rose-500" : usedPct >= 80 ? "bg-amber-500" : "bg-emerald-500"}`} style={{ width: `${usedPct}%` }} />
      </div>
      <div className="text-[11px] text-slate-500">ใช้ไปแล้ว {baht(q.spent)} จากโควตา {baht(q.monthBudget)} บาท ({usedPct}%)</div>
      {over && <div className="text-sm text-rose-700 bg-rose-50 rounded-lg px-3 py-2">เกินโควตา {baht(-q.remaining)} บาท — PR ที่คีย์เพิ่มต้องใส่เหตุผลและแจ้งผู้อนุมัติ</div>}

      <div className="grid sm:grid-cols-2 gap-3 text-sm">
        <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-1.5">
          <div className="font-semibold text-slate-800">ที่มาของโควตา</div>
          {q.basis === "forecast" && q.avgDaily != null ? (
            <>
              <div className="flex items-baseline justify-between gap-3"><span className="text-slate-600">ขายเฉลี่ย {baht(q.avgDaily)} บาท/วัน × {q.sellingDaysTotal} วันขาย = ยอดคาดการณ์</span><b className="tabular-nums">{baht(q.forecast)}</b></div>
              <div className="text-[11px] text-slate-400">ยอดขายสะสม {baht(q.salesToDate)} บาท ใน {q.elapsedSellingDays} วันขายที่ผ่านมา</div>
            </>
          ) : (
            <div>ยังไม่มียอดขายในเดือนนี้ — ใช้เป้ายอดขาย <b>{baht(q.forecast)}</b> ไปก่อน</div>
          )}
          <div className="flex items-baseline justify-between gap-3"><span className="text-slate-600">× COG {q.cogPct}%</span><b className="tabular-nums">{baht(q.baseBudget)}</b></div>
          {q.reservePct > 0 && <div className="flex items-baseline justify-between gap-3"><span className="text-slate-600">+ เงินสำรอง {q.reservePct}% ของยอดคาดการณ์</span><b className="tabular-nums">{baht(q.reserveAmount)}</b></div>}
          <div className="flex items-baseline justify-between gap-3 border-t border-slate-200 pt-2 font-semibold text-slate-800"><span>โควตาทั้งเดือน</span><span className="tabular-nums">{baht(q.monthBudget)} บาท</span></div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-1.5">
          <div className="font-semibold text-slate-800">ใช้ไปแล้ว</div>
          <div className="flex items-baseline justify-between gap-3"><span className="text-slate-600">PR ที่คีย์เดือนนี้ ({q.prCount} ใบ)</span><b className="tabular-nums">{baht(q.prCommitted)}</b></div>
          <div className="flex items-baseline justify-between gap-3"><span className="text-slate-600">บิลวัตถุดิบที่ยืนยันแล้ว (ที่ไม่อยู่ใน PR)</span><b className="tabular-nums">{baht(q.billsSpent)}</b></div>
          <div className="flex items-baseline justify-between gap-3 border-t border-slate-200 pt-2 font-semibold text-slate-800"><span>รวม</span><span className="tabular-nums">{baht(q.spent)} บาท</span></div>
        </div>
      </div>

      <div>
        <button type="button" onClick={() => setOpen((o) => !o)} className="btn-secondary text-sm">
          {open ? "ซ่อน" : "ตั้งวันหยุดของเดือนนี้"} ({q.closedDates.length} วัน · {q.sellingDaysTotal} วันขาย)
        </button>
        {open && (
          <div className="mt-2 space-y-2">
            <p className="text-xs text-slate-500">ติ๊กวันที่ร้านปิดในเดือนนี้ — ไม่นับเป็นวันขาย (วันหยุดประจำสัปดาห์ที่ตั้งไว้ในสาขาถูกหักให้อยู่แล้ว)</p>
            <div className="grid grid-cols-7 gap-1 text-center">
              {days.map((iso) => {
                const wk = weeklyClosed(iso);
                const on = closed.includes(iso);
                return (
                  <button key={iso} type="button" disabled={wk} onClick={() => toggle(iso)}
                    title={wk ? "วันหยุดประจำสัปดาห์" : undefined}
                    className={`rounded-md border py-1 text-xs tabular-nums ${wk ? "bg-slate-100 text-slate-400 border-slate-200" : on ? "bg-rose-100 border-rose-400 text-rose-700 font-semibold" : "bg-white border-slate-200 text-slate-700"}`}>
                    {Number(iso.slice(8, 10))}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-2">
              <button type="button" className="btn btn-primary text-sm" disabled={busy || !dirty} onClick={save}>{busy ? "กำลังบันทึก…" : "บันทึกวันหยุด"}</button>
              {msg && <span className={`text-sm ${msg.ok ? "text-emerald-700" : "text-rose-600"}`}>{msg.text}</span>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
