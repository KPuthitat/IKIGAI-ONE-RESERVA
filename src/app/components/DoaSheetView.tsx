"use client";

import { useState } from "react";
import { drawDoaPng } from "@/lib/doa-png";
import type { DoaSheet } from "@/lib/doa-sheet";

/** Who may approve what — the tidy reading view (screen, print, PNG). Used on the owner's page and on the always-current public link. */
export function DoaBands({ sheet }: { sheet: DoaSheet }) {
  if (sheet.problem) return <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{sheet.problem}</p>;
  const TAG_CLS = ["text-slate-500", "text-amber-700", "text-rose-700"];
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 text-sm">
      <div className="hidden grid-cols-[11rem_repeat(3,minmax(0,1fr))] gap-4 bg-slate-50 px-4 py-2.5 text-xs font-semibold text-slate-500 lg:grid">
        <div>ช่วงยอดเงิน</div>{sheet.bands[0]?.cells.map((c, i) => <div key={c.tag} className={TAG_CLS[i]}>{c.tag}</div>)}
      </div>
      <ul className="divide-y divide-slate-100">
        {sheet.bands.map((r) => (
          <li key={r.label} className="grid gap-x-4 gap-y-3 px-4 py-3 lg:grid-cols-[11rem_repeat(3,minmax(0,1fr))]">
            <div className="text-base font-bold text-slate-800">{r.label}</div>
            {r.cells.map((c, i) => (
              <div key={c.tag} className="space-y-1">
                <div className={`text-[11px] font-semibold lg:hidden ${TAG_CLS[i]}`}>{c.tag}</div>
                {c.solo.length > 0 && <div className="flex flex-wrap items-center gap-1.5"><span className="text-xs text-slate-400">คนเดียว</span>{c.solo.map((s) => <span key={s} className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">{s}</span>)}</div>}
                {c.combos.map((x) => <div key={x} className="rounded-lg bg-violet-50 px-2.5 py-1 text-xs font-medium text-violet-900">{x}</div>)}
                {!c.solo.length && !c.combos.length && <span className="text-slate-300">—</span>}
              </div>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DoaBranches({ sheet }: { sheet: DoaSheet }) {
  const cols: Array<[string, keyof Pick<DoaSheet["branches"][number], "am" | "bm" | "hod" | "sup">]> = [["AM", "am"], ["BM", "bm"], ["HOD", "hod"], ["Supervisor", "sup"]];
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      {sheet.branches.map((b) => (
        <section key={b.name} className="rounded-2xl border border-slate-200 p-4">
          <h3 className="mb-2 font-bold text-slate-800">{b.name}</h3>
          <dl className="space-y-2">
            {cols.map(([label, key]) => (
              <div key={key} className="grid grid-cols-[5.5rem_1fr] items-start gap-2 text-sm">
                <dt className="pt-0.5 text-xs font-semibold text-slate-500">{label}</dt>
                <dd className="flex flex-wrap gap-1.5">{b[key].length ? b[key].map((n) => <span key={n} className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs text-slate-700">{n}</span>) : <span className="text-slate-300">—</span>}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

export function DoaActions({ sheet }: { sheet: DoaSheet }) {
  const [busy, setBusy] = useState(false);
  async function png() {
    setBusy(true);
    try {
      const blob = await drawDoaPng(sheet);
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `doa-${sheet.updatedAt}.png`; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } finally { setBusy(false); }
  }
  return (
    <div className="flex flex-wrap gap-2 print:hidden">
      <button type="button" className="btn-secondary min-h-[44px] px-5 text-sm" disabled={busy} onClick={png}>{busy ? "กำลังสร้างภาพ…" : "ดาวน์โหลดภาพ PNG"}</button>
      <button type="button" className="btn-secondary min-h-[44px] px-5 text-sm" onClick={() => window.print()}>สั่งพิมพ์</button>
    </div>
  );
}

/** The whole sheet; `#doa-sheet` is the only thing printed. */
export default function DoaSheetView({ sheet, actions = true }: { sheet: DoaSheet; actions?: boolean }) {
  return (
    <div className="space-y-4">
      <style>{`@media print { body * { visibility: hidden; } #doa-sheet, #doa-sheet * { visibility: visible; } #doa-sheet { position: absolute; left: 0; top: 0; width: 100%; } @page { size: A4 landscape; margin: 10mm; } }`}</style>
      {actions && <DoaActions sheet={sheet} />}
      <div id="doa-sheet" className="space-y-5 rounded-2xl bg-white p-1">
        <header>
          <h2 className="text-xl font-bold text-slate-800">{sheet.title}</h2>
          <p className="text-xs text-slate-500">ข้อมูล ณ วันที่ {sheet.updatedAt}{sheet.saved ? "" : " · ยังไม่ได้บันทึกเกณฑ์ (แสดงค่าตั้งต้น)"}</p>
          <p className="mt-1 text-sm text-slate-700">ผู้ดำรงตำแหน่งผู้บริหารสูงสุด (CEO): <b>{sheet.ceo.join(", ") || "ยังไม่ได้ตั้ง"}</b></p>
          <p className="text-sm text-slate-700">ผู้บริหารระดับ C (C-level): <b>{sheet.clevel.join(", ") || "ยังไม่ได้ตั้ง"}</b></p>
        </header>
        <DoaBands sheet={sheet} />
        <h3 className="text-lg font-bold text-slate-800">ตำแหน่งผู้อนุมัติรายสาขา</h3>
        <DoaBranches sheet={sheet} />
        <p className="text-[11px] leading-relaxed text-slate-500">{sheet.legend}</p>
      </div>
    </div>
  );
}
