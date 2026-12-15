"use client";

import { useCallback, useEffect, useState } from "react";
import { apiUrl } from "@/lib/url";
import type { PlanTable } from "@/lib/budget-plan";

const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const PROFIT = "__profit";
const baht = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 0 });
type Data = { branchName: string; today: string; table: PlanTable; targets: { default: number | null; months: Record<string, number> }; businessType: string | null; businessTypes: Array<{ type: string; label: string; hint: string }> };
const SRC_TH = { actual: "ยอดขายจริง", forecast: "พยากรณ์จากยอดสะสม", target: "เป้าหมายยอดขาย", none: "ยังไม่มีฐาน" } as const;

async function post(body: unknown): Promise<{ ok: boolean; message?: string }> {
  try { const r = await fetch(apiUrl("/api/admin/accounta/budget-plan"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); const j = await r.json().catch(() => ({})); return { ok: r.ok && j.ok !== false, message: j.message }; }
  catch { return { ok: false, message: "เชื่อมต่อไม่สำเร็จ" }; }
}

/** One number box: edits locally, saves when you leave it (empty = remove the override). */
function NumCell({ value, placeholder, suffix, onSave, wide = false, label }: { value: number | null; placeholder?: string; suffix?: string; onSave: (v: number | null) => Promise<void>; wide?: boolean; label: string }) {
  const [draft, setDraft] = useState(value == null ? "" : String(value));
  useEffect(() => setDraft(value == null ? "" : String(value)), [value]);
  const commit = async () => {
    const t = draft.replace(/,/g, "").trim();
    const n = t === "" ? null : Number(t);
    if (n != null && !Number.isFinite(n)) { setDraft(value == null ? "" : String(value)); return; }
    if (n === value) return;
    await onSave(n);
  };
  return (
    <span className="inline-flex items-center gap-0.5">
      <input aria-label={label} inputMode="decimal" className={`input !min-h-0 !py-1 text-right text-sm tabular-nums ${wide ? "w-32" : "w-16"} ${value != null ? "!border-brand/50 !bg-brand/5 font-semibold" : "!text-slate-400"}`} value={draft} placeholder={placeholder} onChange={(e) => setDraft(e.target.value.replace(/[^\d.,]/g, ""))} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
      {suffix && <span className="text-xs text-slate-500">{suffix}</span>}
    </span>
  );
}

export default function BudgetPlanClient() {
  const [year, setYear] = useState(new Date().getFullYear());
  const [d, setD] = useState<Data | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pickType, setPickType] = useState<string | null>(null);
  const load = useCallback(async (y: number) => {
    try { const r = await fetch(apiUrl(`/api/admin/accounta/budget-plan?year=${y}`), { cache: "no-store" }); const j = await r.json(); if (r.ok && j.ok) setD(j as Data); else setMsg({ ok: false, text: j.message ?? j.error ?? "โหลดไม่สำเร็จ" }); }
    catch { setMsg({ ok: false, text: "เชื่อมต่อไม่สำเร็จ" }); }
  }, []);
  useEffect(() => { setD(null); void load(year); }, [year, load]);
  async function save(body: unknown, okText = "บันทึกแล้ว") { setMsg(null); const r = await post(body); setMsg({ ok: r.ok, text: r.ok ? okText : r.message ?? "บันทึกไม่สำเร็จ" }); await load(year); }

  if (!d) return <div className="card text-sm text-slate-500">{msg?.text ?? "กำลังโหลด…"}</div>;
  const { table, targets } = d;
  const keys = [PROFIT, ...table.lines.map((l) => l.key)];
  const labelOf = (k: string) => (k === PROFIT ? "เป้าหมายกำไร" : table.lines.find((l) => l.key === k)?.label ?? k);
  const ym = (i: number) => `${year}-${String(i + 1).padStart(2, "0")}`;
  const cur = d.today.slice(0, 7);
  const prev = table.months.find((m, i) => i < 12 && m.ym === (() => { const [y, mo] = cur.split("-").map(Number); const p = new Date(Date.UTC(y, mo - 2, 1)); return `${p.getUTCFullYear()}-${String(p.getUTCMonth() + 1).padStart(2, "0")}`; })());
  const over = prev ? table.lines.filter((l) => (l.kind === "cog" || l.kind === "col")).map((l) => ({ l, c: prev.cells[l.key] })).filter((x) => x.c.budget != null && x.c.actual > (x.c.budget as number)) : [];

  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1 rounded-xl bg-slate-50 p-1">
          <button type="button" aria-label="ปีก่อนหน้า" className="chip" onClick={() => setYear(year - 1)}>◀</button>
          <div className="w-24 text-center font-bold text-slate-800">ปี {year + 543}</div>
          <button type="button" aria-label="ปีถัดไป" className="chip" onClick={() => setYear(year + 1)}>▶</button>
        </div>
        <div className="text-sm text-slate-600">สาขา <b>{d.branchName}</b> (เปลี่ยนสาขาที่แถบด้านบน)</div>
        {msg && <span role="status" className={`pill ml-auto !px-3 !py-1.5 !text-sm ${msg.ok ? "pill-emerald" : "pill-rose"}`}>{msg.text}</span>}
      </div>

      {over.length > 0 && (
        <div role="note" className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          ข้อมูลเตือนจากเดือนที่แล้ว (ไม่ได้หักจากงบเดือนนี้อัตโนมัติ): {over.map((x) => `${x.l.label}เกินงบ ${baht(x.c.actual - (x.c.budget as number))} บาท`).join(" · ")}
        </div>
      )}

      <section className="card space-y-3" aria-label="เป้าหมายยอดขาย">
        <div>
          <h2 className="font-bold text-slate-800">1) เป้าหมายยอดขาย (Sales target)</h2>
          <p className="text-xs text-slate-500">ตั้งที่นี่ที่เดียว ANALYTICA และโควตาวัตถุดิบอ่านจากชุดเดียวกัน · ช่องเดือนว่าง = ใช้ค่าตั้งต้น</p>
        </div>
        <label className="flex flex-wrap items-center gap-2 text-sm"><span className="font-medium text-slate-700">ค่าตั้งต้นต่อเดือน</span>
          <NumCell label="เป้าหมายยอดขายค่าตั้งต้นต่อเดือน" wide value={targets.default} suffix="บาท" onSave={(v) => save({ action: "set_sales", scope: "default", target: v })} /></label>
        <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {MONTHS.map((m, i) => (
            <label key={m} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"><span className="text-slate-600">{m}</span>
              <NumCell label={`เป้าหมายยอดขายเดือน${m}`} wide value={targets.months[ym(i)] ?? null} placeholder={targets.default != null ? baht(targets.default) : "—"} onSave={(v) => save({ action: "set_sales", scope: ym(i), target: v })} /></label>
          ))}
        </div>
      </section>

      <section className="card space-y-3" aria-label="ประเภทธุรกิจและชุดตั้งต้น">
        <div>
          <h2 className="font-bold text-slate-800">ประเภทธุรกิจและชุดตั้งต้น</h2>
          <p className="text-xs text-slate-500">เลือกประเภทธุรกิจของสาขา แล้วกด “ใช้ชุดตั้งต้น” ระบบใส่ % ทั้งปีให้ (ต้นทุนรวม 80% + เป้าหมายกำไร 20% = 100%) เป็นจุดเริ่มต้นหยาบๆ ปรับรายหมวดหรือรายเดือนต่อได้ เดือนที่เคยกรอกเองไว้จะไม่ถูกแตะ รวมของทุกเดือนต้องไม่เกิน 100%</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select className="input !w-auto min-h-[44px]" value={pickType ?? d.businessType ?? ""} onChange={(e) => setPickType(e.target.value || null)} aria-label="ประเภทธุรกิจ">
            <option value="">— เลือกประเภทธุรกิจ —</option>
            {d.businessTypes.map((b) => <option key={b.type} value={b.type}>{b.label}</option>)}
          </select>
          <button type="button" className="btn-sm !min-h-[44px] !px-5 !text-sm disabled:opacity-50" disabled={!(pickType ?? d.businessType)}
            onClick={async () => { const t = (pickType ?? d.businessType) as string; if (!window.confirm(`ใส่ชุดตั้งต้น "${d.businessTypes.find((b) => b.type === t)?.label}" ลงปี ${year + 543}? ค่า % ทั้งปีที่ตั้งไว้จะถูกแทนที่`)) return; await save({ action: "apply_preset", year, type: t }, "ใส่ชุดตั้งต้นแล้ว"); setPickType(null); }}>ใช้ชุดตั้งต้นปี {year + 543}</button>
        </div>
        {(pickType ?? d.businessType) && <p className="text-[11px] text-slate-500">{d.businessTypes.find((b) => b.type === (pickType ?? d.businessType))?.hint}</p>}
      </section>

      <section className="card space-y-3" aria-label="เกลี่ยงบเป็นเปอร์เซ็นต์">
        <div>
          <h2 className="font-bold text-slate-800">2) เป้าหมายกำไรและการเกลี่ยงบ (% ของยอดขาย)</h2>
          <p className="text-xs text-slate-500">ตั้ง % ในคอลัมน์ “ทั้งปี” เป็นค่าตั้งต้น แล้วกรอกเฉพาะเดือนที่ต้องการต่างออกไป (ช่องจาง = ใช้ค่าตั้งต้น) · ผลรวมต้องเท่ากับ 100% ถ้ายังไม่ครบจะบอกว่ายังไม่ได้จัดสรรเท่าไร · ยังไม่ได้ตั้งเอง ระบบใช้เป้าหมาย % สูงสุดจากกฎ 100% และเป้าหมายกำไรตั้งต้น 20%</p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500"><span className="inline-flex items-center gap-1"><span className="inline-block h-3 w-5 rounded border border-slate-200 bg-white" />สีจาง = ใช้ค่า &quot;ทั้งปี&quot;</span><span className="inline-flex items-center gap-1"><span className="inline-block h-3 w-5 rounded border border-brand/50 bg-brand/5" />เน้น = กรอกเฉพาะเดือนนั้น</span><span className="inline-flex items-center gap-1"><span className="inline-block h-3 w-5 rounded bg-brand/10" />คอลัมน์เดือนนี้</span></div>
        <p className="text-xs text-slate-400 md:hidden">เลื่อนตารางไปทางซ้ายหรือขวาเพื่อดูทุกเดือน</p>
        <div className="overflow-x-auto rounded-2xl border border-slate-100">
          <table className="w-full min-w-[1100px] border-separate border-spacing-0 text-sm">
            <thead><tr className="text-xs text-slate-500">
              <th className="sticky left-0 z-10 min-w-[116px] md:min-w-[190px] border-r border-slate-100 bg-white p-2 text-left">หมวด</th>
              <th className="bg-slate-50 p-2 text-center">ทั้งปี</th>
              {MONTHS.map((m, i) => <th key={m} className={`p-2 text-center font-medium ${ym(i) === cur ? "rounded-t-xl bg-brand/10 font-bold text-brand" : ""}`}>{m}{ym(i) === cur ? <div className="text-[10px] font-normal">เดือนนี้</div> : null}</th>)}
            </tr></thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k} className={`${k === PROFIT ? "bg-emerald-50/50" : "hover:bg-slate-50/70"}`}>
                  <td className="sticky left-0 z-10 min-w-[116px] md:min-w-[190px] md:whitespace-nowrap border-r border-t border-slate-100 bg-white p-2 pr-4 font-medium text-slate-800">{labelOf(k)}</td>
                  <td className="border-t border-slate-100 bg-slate-50 p-1 text-center">
                    <NumCell label={`${labelOf(k)} ทั้งปี`} value={table.pcts.defaults[k] ?? null} placeholder={(() => { const c = table.months[0].cells[k] ?? table.months[0].profit; return c.pct != null ? String(c.pct) : "—"; })()} suffix="%" onSave={(v) => save({ action: "set_pct", scope: String(year), key: k, pct: v })} />
                  </td>
                  {table.months.map((m, i) => {
                    const c = k === PROFIT ? m.profit : m.cells[k];
                    return <td key={m.ym} className="border-t border-slate-100 p-1 text-center"><NumCell label={`${labelOf(k)} ${MONTHS[i]}`} value={table.pcts.months[m.ym]?.[k] ?? null} placeholder={c.pct != null ? String(c.pct) : "—"} onSave={(v) => save({ action: "set_pct", scope: m.ym, key: k, pct: v })} /></td>;
                  })}
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="sticky left-0 z-10 border-r border-t-2 border-slate-300 border-r-slate-100 bg-slate-50 p-2">รวม</td>
                <td className="border-t-2 border-slate-300 bg-slate-50" />
                {table.months.map((m) => <td key={m.ym} className={`border-t-2 border-slate-300 p-2 text-center tabular-nums ${Math.abs(m.unallocatedPct) < 0.005 ? "text-emerald-700" : "text-rose-600"}`}>{m.totalPct}%
                  <div className="text-[10px] font-normal">{Math.abs(m.unallocatedPct) < 0.005 ? "ครบ 100%" : m.unallocatedPct > 0 ? `ยังไม่ได้จัดสรร ${m.unallocatedPct}%` : `เกิน ${-m.unallocatedPct}%`}</div></td>)}
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="card space-y-3" aria-label="งบเป็นบาท">
        <div>
          <h2 className="font-bold text-slate-800">3) งบเป็นบาท (คำนวณอัตโนมัติ) เทียบยอดใช้จริง</h2>
          <p className="text-xs text-slate-500">งบ = % × ฐานยอดขายของเดือน · ตัวเลขเล็กคือยอดใช้จริงที่ลงบัญชีแล้ว สีแดง = เกินงบ · งบค่าใช้จ่ายดำเนินงาน (OPEX) ในหน้าใบขอซื้อและโควตาวัตถุดิบใช้ตัวเลขชุดนี้</p>
        </div>
        <p className="text-xs text-slate-400 md:hidden">เลื่อนตารางไปทางซ้ายหรือขวาเพื่อดูทุกเดือน</p>
        <div className="overflow-x-auto rounded-2xl border border-slate-100">
          <table className="w-full min-w-[1100px] border-separate border-spacing-0 text-sm">
            <thead><tr className="text-xs text-slate-500"><th className="sticky left-0 z-10 min-w-[116px] md:min-w-[190px] border-r border-slate-100 bg-white p-2 text-left">รายการ</th>{MONTHS.map((m, i) => <th key={m} className={`p-2 text-right font-medium ${ym(i) === cur ? "rounded-t-xl bg-brand/10 font-bold text-brand" : ""}`}>{m}{ym(i) === cur ? <div className="text-[10px] font-normal">เดือนนี้</div> : null}</th>)}</tr></thead>
            <tbody>
              <tr className="bg-slate-50">
                <td className="sticky left-0 z-10 min-w-[116px] md:min-w-[190px] md:whitespace-nowrap border-r border-slate-100 bg-slate-50 p-2 font-semibold text-slate-800">ฐานยอดขาย (100%)</td>
                {table.months.map((m) => <td key={m.ym} className="p-2 text-right tabular-nums"><b>{baht(m.basis.basis)}</b><div className="text-[10px] text-slate-500">{SRC_TH[m.basis.source]}</div></td>)}
              </tr>
              {keys.map((k) => (
                <tr key={k} className="hover:bg-slate-50/70">
                  <td className="sticky left-0 z-10 min-w-[116px] md:min-w-[190px] md:whitespace-nowrap border-r border-t border-slate-100 bg-white p-2 pr-4 text-slate-800">{labelOf(k)}</td>
                  {table.months.map((m) => {
                    const c = k === PROFIT ? m.profit : m.cells[k];
                    const past = m.ym <= cur && k !== PROFIT;
                    const bad = past && c.budget != null && c.actual > c.budget;
                    return <td key={m.ym} className={`border-t border-slate-100 p-2 text-right tabular-nums ${bad ? "bg-rose-50" : m.ym === cur ? "bg-brand/5" : ""}`}><span className="text-sm font-medium text-slate-800">{c.budget != null ? baht(c.budget) : "—"}</span>{past && c.actual > 0 && <div className={`text-[11px] ${bad ? "font-semibold text-rose-600" : "text-slate-500"}`}>ใช้ {baht(c.actual)}{c.budget ? ` (${Math.round((c.actual / c.budget) * 100)}%)` : ""}</div>}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
