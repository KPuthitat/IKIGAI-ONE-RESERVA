"use client";

import { Fragment, useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import { humanizeApiError } from "@/lib/error-messages";
import type { BranchComparison, CompareGroup, CompareMetric } from "@/lib/branch-compare";
import type { CompareNote } from "@/lib/branch-compare-notes";

const thb = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 0 });

function fmt(m: CompareMetric, v: number | null, text?: string | null): string {
  if (m.unit === "text") return text ?? "ยังไม่มีข้อมูล";
  if (v == null) return "ยังไม่มีข้อมูล";
  if (m.unit === "baht") return `฿${thb(v)}`;
  if (m.unit === "pct") return `${v}%`;
  if (m.unit === "count") return thb(v);
  return String(v);
}

function gapText(m: CompareMetric): string {
  if (m.unit === "text" || m.diff == null) return "—";
  if (m.diff === 0) return "เท่ากัน";
  const sign = m.diff > 0 ? "+" : "−";
  if (m.unit === "pct") return `${sign}${Math.abs(m.diff)} จุด`;
  const val = m.unit === "baht" ? `฿${thb(Math.abs(m.diff))}` : String(Math.abs(m.diff));
  return m.diffPct != null ? `${sign}${val} (${sign}${Math.abs(m.diffPct)}%)` : `${sign}${val}`;
}

export default function CompareClient({
  branches, a, b, kind, periodKey, initial, initialNotes
}: {
  branches: Array<{ id: number; name: string }>; a: number; b: number; kind: "month" | "week"; periodKey: string;
  initial: BranchComparison; initialNotes: CompareNote[];
}) {
  const router = useRouter();
  const cmp = initial;
  const uiKey = (k: string) => (k === "_overall" ? "overall" : k);
  const [notes, setNotes] = useState<Record<string, string>>(() => Object.fromEntries(initialNotes.map((n) => [uiKey(n.paramKey), n.note])));
  const [meta, setMeta] = useState<Record<string, string>>(() => Object.fromEntries(initialNotes.map((n) => [uiKey(n.paramKey), `${n.updatedByName ?? ""} · ${n.updatedAt}`])));
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [openDetail, setOpenDetail] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pin, setPin] = useState("");
  const [showSend, setShowSend] = useState(false);

  function go(next: { a?: number; b?: number; kind?: "month" | "week"; key?: string }) {
    const na = next.a ?? a, nb = next.b ?? b, nk = next.kind ?? kind;
    const nkey = next.key ?? (next.kind && next.kind !== kind ? (next.kind === "month" ? periodKey.slice(0, 7) : periodKey.length === 7 ? `${periodKey}-01` : periodKey) : periodKey);
    router.push(`/admin/reporta/compare?a=${na}&b=${nb}&p=${nk}&${nk === "month" ? `m=${nkey.slice(0, 7)}` : `d=${nkey.length === 7 ? `${nkey}-01` : nkey}`}`);
  }

  const query = { a, b, p: kind, ...(kind === "month" ? { m: periodKey } : { d: periodKey }) };

  async function saveNote(param: string) {
    setBusy(`note:${param}`); setMsg(null);
    try {
      const res = await fetch(apiUrl("/api/admin/reporta/compare"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "note", ...query, param, note: notes[param] ?? "" }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setMsg({ ok: false, text: humanizeApiError(j, "บันทึกไม่สำเร็จ") }); return; }
      const saved = (j.notes as CompareNote[]).find((n) => n.paramKey === (param === "overall" ? "_overall" : param));
      setMeta((m) => ({ ...m, [param]: saved ? `${saved.updatedByName ?? ""} · ${saved.updatedAt}` : "" }));
      setMsg({ ok: true, text: saved ? "บันทึกบทเรียนแล้ว" : "ลบบทเรียนแล้ว" });
    } catch { setMsg({ ok: false, text: "เชื่อมต่อไม่สำเร็จ" }); }
    finally { setBusy(null); }
  }

  async function send() {
    setBusy("send"); setMsg(null);
    try {
      const res = await fetch(apiUrl("/api/admin/reporta/compare"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "send", ...query, pin }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setMsg({ ok: false, text: humanizeApiError(j, "ส่งไม่สำเร็จ") }); return; }
      setMsg({ ok: true, text: `ส่งสรุปเข้ากลุ่ม LINE HOD แล้ว (${j.sent} กลุ่ม)` }); setShowSend(false); setPin("");
    } catch { setMsg({ ok: false, text: "เชื่อมต่อไม่สำเร็จ" }); }
    finally { setBusy(null); }
  }

  const noteBox = (param: string, label: string) => (
    <div className="mt-2 space-y-1">
      <label className="text-xs font-medium text-slate-600">บทเรียน / ข้อสังเกต — {label}</label>
      <textarea className="input" rows={2} maxLength={2000} placeholder="จดสิ่งที่ได้เรียนรู้ เช่น สาขา A ทำอะไรที่ทำให้ตัวเลขนี้ดีกว่า"
        value={notes[param] ?? ""} onChange={(e) => setNotes((n) => ({ ...n, [param]: e.target.value }))} />
      <div className="flex items-center gap-2">
        <button className="btn btn-secondary text-xs" disabled={busy === `note:${param}`} onClick={() => saveNote(param)}>บันทึกบทเรียน</button>
        {meta[param] ? <span className="text-[11px] text-slate-400">แก้ล่าสุด {meta[param]}</span> : null}
      </div>
    </div>
  );

  const renderRow = (m: CompareMetric) => {
    const aWin = m.winner === "a", bWin = m.winner === "b";
    const isOpen = !!open[m.key];
    return (
      <Fragment key={m.key}>
        <tr className="border-t border-slate-100 cursor-pointer hover:bg-slate-50" onClick={() => setOpen((o) => ({ ...o, [m.key]: !o[m.key] }))}>
          <td className="py-2 pr-2 text-slate-700">{m.label}{notes[m.key] ? <span title="มีบทเรียนจดไว้" className="ml-1 text-amber-500">✎</span> : null}</td>
          <td className={`py-2 px-2 text-right tabular-nums ${aWin ? "font-bold text-emerald-700 bg-emerald-50" : ""}`}>{fmt(m, m.a, m.aText)}{aWin ? " ✓" : ""}</td>
          <td className={`py-2 px-2 text-right tabular-nums ${bWin ? "font-bold text-emerald-700 bg-emerald-50" : ""}`}>{fmt(m, m.b, m.bText)}{bWin ? " ✓" : ""}</td>
          <td className="py-2 pl-2 text-right text-xs text-slate-500 whitespace-nowrap">{gapText(m)}</td>
        </tr>
        {isOpen && (
          <tr className="bg-slate-50/60">
            <td colSpan={4} className="px-2 pb-3">
              {m.hint && <div className="text-[11px] text-slate-500 pt-1">{m.hint}</div>}
              {m.higherIsBetter == null && <div className="text-[11px] text-slate-400">พารามิเตอร์นี้ไม่มีฝั่งที่ "ดีกว่า" ตายตัว — ใช้ชวนคุยว่าต่างกันเพราะอะไร</div>}
              {noteBox(m.key, m.label)}
            </td>
          </tr>
        )}
      </Fragment>
    );
  };

  const renderGroup = (g: CompareGroup) => (
    <div key={g.key} className="card space-y-2">
      <div>
        <h2 className="font-semibold text-slate-800">{g.title}</h2>
        <p className="text-xs text-slate-500">{g.blurb}</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs text-slate-500">
              <th className="text-left font-medium py-1 pr-2">พารามิเตอร์</th>
              <th className="text-right font-medium py-1 px-2">{cmp.a.name}</th>
              <th className="text-right font-medium py-1 px-2">{cmp.b.name}</th>
              <th className="text-right font-medium py-1 pl-2">ส่วนต่าง (ซ้าย − ขวา)</th>
            </tr>
          </thead>
          <tbody>{g.metrics.map((m) => renderRow(m))}</tbody>
        </table>
      </div>
      {g.details.length > 0 && (
        <div>
          <button className="text-sm text-brand underline" onClick={() => setOpenDetail((o) => ({ ...o, [g.key]: !o[g.key] }))}>
            {openDetail[g.key] ? "ซ่อนรายละเอียด" : "ดูรายละเอียดซ้าย–ขวา"}
          </button>
          {openDetail[g.key] && g.details.map((d) => (
            <div key={d.title} className="mt-2">
              <div className="text-xs font-semibold text-slate-600">{d.title}</div>
              {d.rows.length === 0 ? <div className="text-xs text-slate-400">ยังไม่มีข้อมูล</div> : (
                <table className="w-full text-xs mt-1">
                  <tbody>
                    {d.rows.map((r) => (
                      <tr key={r.label} className="border-t border-slate-100">
                        <td className="py-1 pr-2 text-slate-600">{r.label}</td>
                        <td className="py-1 px-2 text-right tabular-nums">{r.a}</td>
                        <td className="py-1 pl-2 text-right tabular-nums">{r.b}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const periodInput = kind === "month"
    ? <input type="month" className="input !w-auto" value={periodKey.slice(0, 7)} onChange={(e) => e.target.value && go({ key: e.target.value })} />
    : <input type="date" className="input !w-auto" value={periodKey} onChange={(e) => e.target.value && go({ key: e.target.value })} title="เลือกวันใดก็ได้ในสัปดาห์นั้น" />;

  return (
    <div className="space-y-4">
      <div className="card space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="label !text-xs">สาขาซ้าย</label>
            <select className="input !w-auto" value={a} onChange={(e) => go({ a: Number(e.target.value) })}>
              {branches.map((x) => <option key={x.id} value={x.id} disabled={x.id === b}>{x.name}</option>)}
            </select>
          </div>
          <button className="btn btn-secondary text-sm" title="สลับซ้าย-ขวา" onClick={() => go({ a: b, b: a })}>⇄</button>
          <div>
            <label className="label !text-xs">สาขาขวา</label>
            <select className="input !w-auto" value={b} onChange={(e) => go({ b: Number(e.target.value) })}>
              {branches.map((x) => <option key={x.id} value={x.id} disabled={x.id === a}>{x.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label !text-xs">ช่วงเวลา</label>
            <div className="flex items-center gap-2">
              <select className="input !w-auto" value={kind} onChange={(e) => go({ kind: e.target.value === "week" ? "week" : "month" })}>
                <option value="month">รายเดือน</option><option value="week">รายสัปดาห์</option>
              </select>
              {periodInput}
            </div>
          </div>
        </div>
        <div className="text-xs text-slate-500">เทียบช่วง <b>{cmp.range.label}</b> ให้ทั้งสองสาขา · {cmp.range.prevLabel}ใช้ช่วงเดียวกันของช่วงก่อนหน้า{kind === "month" ? " (เดือนที่ยังไม่จบเทียบเฉพาะวันที่ผ่านมาแล้ว)" : ""}</div>
        {(!cmp.a.hasData || !cmp.b.hasData) && (
          <div className="text-sm text-amber-800 bg-amber-50 rounded-lg px-3 py-2">
            {!cmp.a.hasData && !cmp.b.hasData ? "ทั้งสองสาขายังไม่มีข้อมูลยอดขายในช่วงนี้" : `${!cmp.a.hasData ? cmp.a.name : cmp.b.name} ยังไม่มีข้อมูลยอดขายในช่วงนี้ — ช่องของสาขานั้นจะแสดง "ยังไม่มีข้อมูล" (ไม่ใช่ 0)`}
          </div>
        )}
      </div>

      {msg && <div className={`text-sm rounded-lg px-3 py-2 ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{msg.text}</div>}

      <div className="card space-y-2">
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <h2 className="font-semibold text-slate-800">ความต่างที่ควรคุยกัน</h2>
          <button className="btn btn-secondary text-sm" onClick={() => setShowSend((s) => !s)}>ส่งสรุปเข้ากลุ่ม LINE HOD</button>
        </div>
        {showSend && (
          <div className="flex items-center gap-2 flex-wrap">
            <input type="password" inputMode="numeric" maxLength={4} className="input !w-40" placeholder="PIN 4 หลักของคุณ" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))} />
            <button className="btn btn-primary text-sm" disabled={busy === "send" || pin.length !== 4} onClick={send}>ยืนยันส่ง</button>
          </div>
        )}
        <ul className="text-sm space-y-1">
          {cmp.summary.map((s) => <li key={s} className="text-slate-700">• {s}</li>)}
        </ul>
        {cmp.highlights.length > 0 && (
          <ol className="text-sm space-y-1 list-decimal pl-5 border-t border-slate-100 pt-2">
            {cmp.highlights.map((h) => (
              <li key={h.key} className="text-slate-700">{h.text}</li>
            ))}
          </ol>
        )}
        {noteBox("overall", "ภาพรวมการเทียบครั้งนี้")}
      </div>

      {cmp.groups.map((g) => renderGroup(g))}
    </div>
  );
}
