"use client";

import { Fragment, useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import { humanizeApiError } from "@/lib/error-messages";
import type { BranchComparison, CompareGroup, CompareMetric } from "@/lib/branch-compare";
import type { CompareNote } from "@/lib/branch-compare-notes";
import LineLogo from "@/app/components/LineLogo";

const thb = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 0 });

function fmt(m: CompareMetric, v: number | null, text?: string | null): string {
  if (m.unit === "text") return text ?? "ยังไม่มีข้อมูล";
  if (v == null) return "ยังไม่มีข้อมูล";
  if (m.unit === "baht") return `฿${thb(v)}`;
  if (m.unit === "pct") return `${v}%`;
  if (m.unit === "count") return thb(v);
  return String(v);
}

// Each branch keeps ONE colour everywhere on the page (selectors, column heads, bars, highlights) so left / right is never a guess.
const COLOR_A = "#2563eb", COLOR_B = "#d97706";

/** The gap as words: which side is higher and by how much. ◀ = left higher, ▶ = right higher. */
function gapText(m: CompareMetric): { arrow: string; text: string } {
  if (m.unit === "text" || m.diff == null) return { arrow: "", text: "—" };
  if (m.diff === 0) return { arrow: "", text: "เท่ากัน" };
  const arrow = m.diff > 0 ? "◀" : "▶";
  if (m.unit === "pct") return { arrow, text: `${Math.abs(m.diff)} จุด` };
  const val = m.unit === "baht" ? `฿${thb(Math.abs(m.diff))}` : String(Math.abs(m.diff));
  return { arrow, text: m.diffPct != null ? `${val} (${Math.abs(m.diffPct)}%)` : val };
}

/** Two thin bars (left branch over right branch) on one scale, so the size of the gap is visible without reading the numbers. */
function Bars({ m }: { m: CompareMetric }) {
  if (m.unit === "text" || m.a == null || m.b == null || m.a < 0 || m.b < 0) return null;
  const max = Math.max(m.a, m.b);
  if (max <= 0) return null;
  const w = (v: number) => `${Math.max(2, (v / max) * 100)}%`;
  return (
    <div className="w-32 space-y-1" aria-hidden>
      <div className="h-1.5 rounded-full bg-slate-100"><div className="h-full rounded-full" style={{ width: w(m.a), background: COLOR_A }} /></div>
      <div className="h-1.5 rounded-full bg-slate-100"><div className="h-full rounded-full" style={{ width: w(m.b), background: COLOR_B }} /></div>
    </div>
  );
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
  const [preview, setPreview] = useState<{ title: string; lines: string[]; button: string; destinations: Array<{ label: string; hasGroup: boolean }> } | null>(null);
  async function openSend() {
    if (showSend) { setShowSend(false); return; }
    setShowSend(true); setPreview(null); setMsg(null);
    try {
      const res = await fetch(apiUrl("/api/admin/reporta/compare"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "preview", ...query }) });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.ok) setPreview(j); else setMsg({ ok: false, text: humanizeApiError(j, "โหลดตัวอย่างข้อความไม่สำเร็จ") });
    } catch { setMsg({ ok: false, text: "เชื่อมต่อไม่สำเร็จ" }); }
  }
  const [showAllHl, setShowAllHl] = useState(false);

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
    const gap = gapText(m);
    return (
      <Fragment key={m.key}>
        <tr className="border-t border-slate-100 cursor-pointer hover:bg-slate-50/80" onClick={() => setOpen((o) => ({ ...o, [m.key]: !o[m.key] }))}>
          <td className="py-3 pr-3 text-slate-800 font-medium">{m.label}{notes[m.key] ? <span title="มีบทเรียนจดไว้" className="ml-1 text-amber-500">✎</span> : null}</td>
          <td className="py-3 px-2 text-right tabular-nums"><span className={`inline-block rounded-lg px-2.5 py-1 ${aWin ? "bg-emerald-50 text-emerald-700 font-bold ring-1 ring-emerald-200" : "text-slate-700"}`}>{fmt(m, m.a, m.aText)}{aWin ? " ✓" : ""}</span></td>
          <td className="py-3 px-2 text-right tabular-nums"><span className={`inline-block rounded-lg px-2.5 py-1 ${bWin ? "bg-emerald-50 text-emerald-700 font-bold ring-1 ring-emerald-200" : "text-slate-700"}`}>{fmt(m, m.b, m.bText)}{bWin ? " ✓" : ""}</span></td>
          <td className="py-3 px-2 hidden sm:table-cell"><Bars m={m} /></td>
          <td className="py-3 pl-2 text-right text-xs text-slate-500 whitespace-nowrap tabular-nums">{gap.arrow && <span className="mr-1 text-slate-400">{gap.arrow}</span>}{gap.text}</td>
        </tr>
        {isOpen && (
          <tr className="bg-slate-50/70">
            <td colSpan={5} className="px-3 pb-3">
              {m.hint && <div className="text-xs text-slate-500 pt-2">{m.hint}</div>}
              {m.higherIsBetter == null && <div className="text-xs text-slate-400 pt-1">พารามิเตอร์นี้ไม่มีฝั่งที่ "ดีกว่า" ตายตัว — ใช้ชวนคุยว่าต่างกันเพราะอะไร</div>}
              {noteBox(m.key, m.label)}
            </td>
          </tr>
        )}
      </Fragment>
    );
  };

  const renderGroup = (g: CompareGroup) => (
    <div key={g.key} className="card space-y-3 !border-l-4 !border-l-brand/60">
      <div>
        <h2 className="text-base font-bold text-slate-800">{g.title}</h2>
        <p className="text-xs text-slate-500">{g.blurb}</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs">
              <th className="text-left font-medium py-1 pr-3 text-slate-400">พารามิเตอร์</th>
              <th className="text-right font-semibold py-1 px-2"><span className="inline-flex items-center gap-1.5 text-slate-700"><span className="w-2.5 h-2.5 rounded-full" style={{ background: COLOR_A }} />{cmp.a.name}</span></th>
              <th className="text-right font-semibold py-1 px-2"><span className="inline-flex items-center gap-1.5 text-slate-700"><span className="w-2.5 h-2.5 rounded-full" style={{ background: COLOR_B }} />{cmp.b.name}</span></th>
              <th className="hidden sm:table-cell py-1 px-2 text-left font-medium text-slate-400">เทียบกัน</th>
              <th className="text-right font-medium py-1 pl-2 text-slate-400">ต่างกัน (◀ ซ้ายสูงกว่า · ▶ ขวาสูงกว่า)</th>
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
            <div key={d.title} className="mt-3">
              <div className="text-xs font-semibold text-slate-600">{d.title}</div>
              {d.rows.length === 0 ? <div className="text-xs text-slate-400">ยังไม่มีข้อมูล</div> : (
                <table className="w-full text-sm mt-1">
                  <thead><tr className="text-[11px] text-slate-400"><th className="text-left font-medium py-1" /><th className="text-right font-medium py-1 px-2"><span style={{ color: COLOR_A }}>●</span> {cmp.a.name}</th><th className="text-right font-medium py-1 pl-2"><span style={{ color: COLOR_B }}>●</span> {cmp.b.name}</th></tr></thead>
                  <tbody>
                    {d.rows.map((r) => (
                      <tr key={r.label} className="border-t border-slate-100">
                        <td className="py-1.5 pr-2 text-slate-700">{r.label}</td>
                        <td className="py-1.5 px-2 text-right tabular-nums">{r.a}</td>
                        <td className="py-1.5 pl-2 text-right tabular-nums">{r.b}</td>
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
            <label className="label !text-xs"><span style={{ color: COLOR_A }}>●</span> สาขาซ้าย</label>
            <select className="input !w-auto" value={a} onChange={(e) => go({ a: Number(e.target.value) })}>
              {branches.map((x) => <option key={x.id} value={x.id} disabled={x.id === b}>{x.name}</option>)}
            </select>
          </div>
          <button className="btn btn-secondary text-sm" title="สลับซ้าย-ขวา" onClick={() => go({ a: b, b: a })}>⇄</button>
          <div>
            <label className="label !text-xs"><span style={{ color: COLOR_B }}>●</span> สาขาขวา</label>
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

      <div className="card space-y-4">
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div>
            <h2 className="text-base font-bold text-slate-800">Points to discuss ความต่างที่ควรคุยกัน</h2>
            <p className="text-xs text-slate-500">ระบบเลือกเฉพาะเรื่องที่ต่างกันมากพอ เรียงจากต่างมากไปน้อย</p>
          </div>
          <button className="btn btn-secondary text-sm" onClick={openSend}><span className="inline-flex items-center gap-2"><LineLogo size={18} />ส่งสรุปเข้ากลุ่ม LINE HOD</span></button>
        </div>
        {showSend && preview && (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-3 space-y-2" aria-label="ตัวอย่างข้อความที่จะส่ง">
            <div className="text-xs font-semibold text-emerald-800">ตัวอย่างข้อความที่จะส่งเข้า LINE</div>
            <div className="rounded-xl bg-white p-3 text-sm text-slate-800 ring-1 ring-slate-200 space-y-1">
              <div className="font-bold">{preview.title}</div>
              {preview.lines.map((l, i) => <div key={i} className="text-slate-700">{l}</div>)}
              <div className="pt-1"><span className="inline-block rounded-full bg-emerald-600 px-3 py-1 text-xs font-semibold text-white">{preview.button}</span></div>
            </div>
            <div className="text-xs text-slate-600">
              ส่งถึงกลุ่มหัวหน้างานของ: {preview.destinations.map((d, i) => (
                <span key={i} className={d.hasGroup ? "font-semibold text-slate-800" : "font-semibold text-rose-700"}>{i ? " · " : ""}{d.label}{d.hasGroup ? "" : " (ยังไม่ได้ตั้งกลุ่ม ข้ามไป)"}</span>
              ))}
            </div>
          </div>
        )}
        {showSend && (
          <div className="flex items-center gap-2 flex-wrap">
            <input type="password" inputMode="numeric" maxLength={4} className="input !w-40" placeholder="PIN 4 หลักของคุณ" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))} />
            <button className="btn btn-primary text-sm" disabled={busy === "send" || pin.length !== 4} onClick={send}>ยืนยันส่ง</button>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          {([[cmp.a.name, COLOR_A], [cmp.b.name, COLOR_B]] as const).map(([name, color]) => {
            const mine = cmp.highlights.filter((h) => h.winnerName === name);
            return (
              <div key={name} className="rounded-xl border border-slate-200 p-3" style={{ borderTopWidth: 3, borderTopColor: color }}>
                <div className="text-sm font-bold text-slate-800">{name} <span className="font-normal text-slate-500">เด่นกว่าเรื่อง</span></div>
                {mine.length === 0 ? <div className="text-xs text-slate-400 mt-1">ไม่มีเรื่องที่เด่นกว่าชัดเจน</div> : (
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {mine.map((h) => <span key={h.key} className="text-xs rounded-full px-2.5 py-1 bg-slate-50 text-slate-700 ring-1 ring-slate-200">{h.label}</span>)}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {cmp.highlights.some((h) => h.winnerName == null) && (
          <div className="text-xs text-slate-600"><b>ต่างกันมากแต่ไม่มีฝั่งที่ “ดีกว่า” ตายตัว (ชวนคุยว่าเพราะอะไร):</b> {cmp.highlights.filter((h) => h.winnerName == null).map((h) => h.label).join(" · ")}</div>
        )}

        {cmp.highlights.length > 0 && (
          <div>
            <ol className="space-y-2">
              {(showAllHl ? cmp.highlights : cmp.highlights.slice(0, 5)).map((h, i) => {
                const color = h.winnerName === cmp.a.name ? COLOR_A : h.winnerName === cmp.b.name ? COLOR_B : "#94a3b8";
                return (
                  <li key={h.key} className="flex gap-3 rounded-lg bg-slate-50/70 px-3 py-2">
                    <span className="w-6 h-6 shrink-0 rounded-full text-[11px] font-bold text-white flex items-center justify-center" style={{ background: color }}>{i + 1}</span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-800">{h.label}{h.winnerName ? <span className="ml-2 text-xs font-medium" style={{ color }}>{h.winnerName} ดีกว่า</span> : null}</div>
                      <div className="text-xs text-slate-500 leading-relaxed">{h.text}</div>
                    </div>
                  </li>
                );
              })}
            </ol>
            {cmp.highlights.length > 5 && <button className="mt-2 text-sm text-brand underline" onClick={() => setShowAllHl((v) => !v)}>{showAllHl ? "แสดงน้อยลง" : `ดูทั้งหมด ${cmp.highlights.length} เรื่อง`}</button>}
          </div>
        )}
        {noteBox("overall", "ภาพรวมการเทียบครั้งนี้")}
      </div>

      {cmp.groups.map((g) => renderGroup(g))}
    </div>
  );
}
