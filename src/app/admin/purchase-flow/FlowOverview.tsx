"use client";

import { STAGES, type StageKey } from "@/lib/purchase-guide";
import type { StageSummary } from "@/lib/purchase-flow";
import { apiUrl } from "@/lib/url";

// The purchasing process as ONE picture (owner 2026-12-09): the seven steps in order, each with how many purchases are waiting there
// and how many passed / were turned down this year. Pick a step to read how to do it (written for someone who has never done it)
// and to list only the purchases waiting at that step.
const TONE = { ok: "bg-emerald-50 text-emerald-800 border-emerald-200", bad: "bg-rose-50 text-rose-800 border-rose-200", mute: "bg-slate-50 text-slate-600 border-slate-200" } as const;

export default function FlowOverview({ stages, selected, onSelect }: { stages: StageSummary[]; selected: StageKey | null; onSelect: (k: StageKey | null) => void }) {
  const by = new Map(stages.map((s) => [s.key, s]));
  const sel = selected ? STAGES.find((s) => s.key === selected) ?? null : null;
  return (
    <section className="card space-y-4" aria-label="ภาพรวมกระบวนการจัดซื้อ">
      <div>
        <h2 className="text-lg font-bold text-slate-800">กระบวนการจัดซื้อ 7 ขั้นตอน</h2>
        <p className="text-xs text-slate-500">ตัวเลขใหญ่ = รายการที่ค้างอยู่ในขั้นนั้นตอนนี้ · ตัวเลขเล็ก = ผ่านหรือถูกปฏิเสธในปีนี้ · กดที่ขั้นเพื่ออ่านวิธีทำและดูเฉพาะรายการที่ค้างในขั้นนั้น</p>
      </div>
      <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {STAGES.map((st, i) => {
          const s = by.get(st.key);
          const on = selected === st.key;
          return (
            <li key={st.key} className="relative">
              <button type="button" aria-pressed={on} onClick={() => onSelect(on ? null : st.key)}
                className={`flex h-full w-full flex-col gap-2 rounded-xl border p-3 text-left transition ${on ? "border-brand bg-brand/5 ring-2 ring-brand/30" : "border-slate-200 bg-white hover:border-brand"}`}>
                <div className="flex items-start gap-2">
                  <span className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${on ? "nk-gradient text-white" : "bg-slate-100 text-slate-600"}`}>{st.no}</span>
                  <span className="min-w-0">
                    <span className="block text-sm font-bold leading-tight text-slate-800 break-words">{st.en}</span>
                    <span className="block text-xs text-slate-500">{st.th}</span>
                  </span>
                </div>
                <div className="flex items-baseline gap-1.5">
                  <span className={`text-3xl font-bold tabular-nums ${(s?.pending ?? 0) > 0 ? "text-amber-600" : "text-slate-300"}`}>{s?.pending ?? 0}</span>
                  <span className="text-xs text-slate-500">ค้างอยู่</span>
                </div>
                <div className="mt-auto flex flex-wrap gap-1">
                  {(s?.groups ?? []).map((g) => <span key={g.label} className={`rounded-full border px-2 py-0.5 text-[11px] ${TONE[g.tone]}`}>{g.label} {g.n}</span>)}
                </div>
              </button>
              {i < STAGES.length - 1 && <span aria-hidden className="absolute -right-2 top-1/2 z-10 hidden -translate-y-1/2 text-slate-300 lg:block">{(i + 1) % 4 === 0 ? "" : "▶"}</span>}
            </li>
          );
        })}
      </ol>

      {sel && (
        <div className="space-y-3 rounded-xl border border-brand/30 bg-brand/5 p-4" role="region" aria-label={`วิธีทำขั้น ${sel.th}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-base font-bold text-slate-800">ขั้นที่ {sel.no} · {sel.en} {sel.th}</div>
            <button type="button" className="text-xs text-slate-500 underline" onClick={() => onSelect(null)}>ปิดคำอธิบาย / ดูทุกขั้น</button>
          </div>
          <p className="text-sm text-slate-700">{sel.what}</p>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div className="rounded-lg bg-white p-3"><dt className="text-xs font-semibold text-slate-500">ใครทำ</dt><dd className="text-slate-800">{sel.who}</dd></div>
            <div className="rounded-lg bg-white p-3"><dt className="text-xs font-semibold text-slate-500">ทำเมื่อไร</dt><dd className="text-slate-800">{sel.when}</dd></div>
          </dl>
          <div className="rounded-lg bg-white p-3">
            <div className="text-xs font-semibold text-slate-500">ทำอย่างไร (ทีละขั้น)</div>
            <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm text-slate-800">{sel.how.map((h, i) => <li key={i}>{h}</li>)}</ol>
          </div>
          <div className="rounded-lg bg-white p-3 text-sm"><span className="text-xs font-semibold text-slate-500">หลังจากนั้น · </span><span className="text-slate-800">{sel.next}</span></div>
          {sel.tip && <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">ข้อควรรู้: {sel.tip}</div>}
          <a className="btn-secondary inline-flex min-h-[44px] items-center px-4 text-sm" href={apiUrl(sel.menu.href)}>{sel.menu.label}</a>
        </div>
      )}
    </section>
  );
}
