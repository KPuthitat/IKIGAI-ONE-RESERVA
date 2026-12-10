"use client";

import { useEffect, useState } from "react";
import { apiUrl } from "@/lib/url";
import type { OtBudget } from "@/lib/ot-budget";
import type { OtDayQuota } from "@/lib/ot-quota";

// OT against the labour budget (owner 2026-12-09): this month's labour budget (COL% × sales base), what the roster already costs, what OT has been
// asked, what is left and how many more people may ask. Estimates — the assumptions are listed under the card.
const baht = (n: number) => Math.round(n).toLocaleString("th-TH");
const SRC = { actual: "ยอดขายจริง", forecast: "พยากรณ์จากยอดสะสม", target: "เป้ายอดขาย", none: "ยังไม่มีฐาน" } as const;
const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];

export default function OtBudgetPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const [b, setB] = useState<OtBudget | null>(null);
  const [dq, setDq] = useState<OtDayQuota | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    (async () => {
      try { const r = await fetch(apiUrl("/api/admin/persona/ot-budget"), { cache: "no-store" }); const j = await r.json(); if (r.ok && j.ok) { setB(j.budget as OtBudget); setDq((j.dayQuota as OtDayQuota | null) ?? null); setErr(null); } else setErr(j.message ?? j.error ?? "โหลดงบ OT ไม่สำเร็จ"); }
      catch { setErr("เชื่อมต่อไม่สำเร็จ"); }
    })();
  }, [refreshKey]);
  if (err) return <div className="card text-sm text-rose-700">{err}</div>;
  if (!b) return <div className="card text-sm text-slate-500">กำลังคำนวณงบ OT…</div>;
  const [y, m] = b.ym.split("-").map(Number);
  const noBudget = b.colBudget == null;
  const used = b.colBudget ? Math.min(100, Math.round(((b.base.total + b.ot.total) / b.colBudget) * 100)) : 0;
  const over = b.headroom != null && b.headroom < 0;
  return (
    <section className="card space-y-3" aria-label="งบ OT">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-bold text-slate-800">งบ OT จากงบค่าแรง (COL) · {MONTHS[m - 1]} {y + 543}</h2>
          <p className="text-xs text-slate-500">ยอดขายของเดือน × % ค่าแรง (COL) ที่ตั้งไว้ ลบค่าแรงตามตารางงานที่ต้องจ่ายก่อน ที่เหลือคืองบสำหรับ OT</p>
        </div>
        <a className="btn-secondary min-h-[40px] inline-flex items-center px-3 text-sm" href={apiUrl("/admin/accounta/budget-plan")}>ปรับ % ที่แผนงบประมาณ</a>
      </div>

      {noBudget ? (
        <div className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">ยังคำนวณงบไม่ได้ — {b.colPct == null ? "ยังไม่ได้ตั้ง % ค่าแรง (COL) ที่แผนงบประมาณ" : "ยังไม่มียอดขายหรือเป้ายอดขายของเดือนนี้เป็นฐาน"}</div>
      ) : (
        <>
          <div className="grid gap-2 sm:grid-cols-4">
            <Stat label="งบค่าแรงของเดือน" value={`${baht(b.colBudget as number)} บาท`} sub={`${b.colPct}% × ${baht(b.basis.basis)} (${SRC[b.basis.source]})`} />
            <Stat label="ค่าแรงตามตารางงาน (ประมาณ)" value={`${baht(b.base.total)} บาท`} sub={`ใช้ไปแล้ว ${baht(b.base.spentToDate)} · รายเดือน ${baht(b.base.ft)} · รายชั่วโมง ${baht(b.base.pt)}`} />
            <Stat label="OT ที่ขอแล้ว" value={`${baht(b.ot.total)} บาท`} sub={`${b.ot.requests} คำขอ · อนุมัติ ${baht(b.ot.approved)} · รออนุมัติ ${baht(b.ot.pending)}`} />
            <Stat label="งบ OT คงเหลือ" value={`${baht(b.headroom as number)} บาท`} tone={over ? "bad" : "ok"} sub={over ? "เกินงบแล้ว" : `ขอ OT เพิ่มได้อีกประมาณ ${b.moreRequests ?? 0} คำขอ`} />
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={used} aria-valuemin={0} aria-valuemax={100} aria-label="สัดส่วนงบค่าแรงที่ใช้และกันไว้">
            <div className={`h-full rounded-full ${over ? "bg-rose-500" : used >= 85 ? "bg-amber-500" : "bg-emerald-500"}`} style={{ width: `${Math.min(100, used)}%` }} />
          </div>
          {dq?.quota != null && (
            <div className={`rounded-xl px-3 py-2 text-sm ${(dq.left ?? 0) < 0 ? "bg-fuchsia-50 text-fuchsia-800" : "bg-slate-50 text-slate-700"}`}>
              <b>โควตา OT ของวันนี้ {baht(dq.quota)} บาท</b> <span className="opacity-80">· ขอไปแล้ว {baht(dq.used)} · เหลือ {baht(dq.left ?? 0)} บาท — เกินโควตาของวันหรืองบ OT ทั้งเดือน ต้องให้ผู้บริหารอนุมัติ</span>
            </div>
          )}
          {b.today.people != null && (
            <div className={`rounded-xl px-3 py-2 text-sm ${over || b.today.people === 0 ? "bg-rose-50 text-rose-800" : "bg-emerald-50 text-emerald-900"}`}>
              <b>วันนี้ขอ OT ได้อีกประมาณ {b.today.people} คน</b> <span className="opacity-80">(ส่วนของวันนี้ {baht(b.today.share ?? 0)} บาท แบ่งตามยอดขายพยากรณ์ของวันที่เหลือ ÷ ค่า OT เฉลี่ยต่อคำขอ {baht(b.ot.avgCost)} บาท · วันนี้ขอไปแล้ว {b.today.asked} คำขอ)</span>
            </div>
          )}
        </>
      )}
      <ul className="list-disc space-y-0.5 pl-5 text-[11px] text-slate-500">{b.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
    </section>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub: string; tone?: "ok" | "bad" }) {
  return (
    <div className={`rounded-xl border p-3 ${tone === "bad" ? "border-rose-300 bg-rose-50" : "border-slate-200 bg-white"}`}>
      <div className="text-[11px] font-semibold text-slate-500">{label}</div>
      <div className={`text-lg font-bold tabular-nums ${tone === "bad" ? "text-rose-700" : "text-slate-800"}`}>{value}</div>
      <div className="text-[10px] leading-snug text-slate-500">{sub}</div>
    </div>
  );
}
