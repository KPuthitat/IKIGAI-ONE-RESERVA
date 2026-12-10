"use client";

import { useCallback, useEffect, useState } from "react";
import { apiUrl } from "@/lib/url";
import type { BudgetBox, BudgetBoxes } from "@/lib/budget-boxes";

const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const baht = (n: number) => Math.round(n).toLocaleString("th-TH");
const SRC_TH = { actual: "ยอดขายจริง", forecast: "พยากรณ์จากยอดสะสม ÷ วันขาย × วันขายทั้งเดือน", target: "เป้ายอดขาย", none: "ยังไม่มีฐาน" } as const;
export type Resp = { ym: string; today: string; branchName: string; mayClose: boolean; mayReopen: boolean; data: BudgetBoxes };
const shift = (ym: string, n: number) => { const [y, m] = ym.split("-").map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`; };
const monthEnd = (ym: string) => { const [y, m] = ym.split("-").map(Number); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`; };

const TONE = {
  ok: { ring: "border-emerald-200", bar: "bg-emerald-500", text: "text-emerald-700", chip: "bg-emerald-50 text-emerald-800" },
  warn: { ring: "border-amber-300", bar: "bg-amber-500", text: "text-amber-700", chip: "bg-amber-50 text-amber-800" },
  over: { ring: "border-rose-300", bar: "bg-rose-500", text: "text-rose-700", chip: "bg-rose-50 text-rose-800" }
} as const;

function Box({ b }: { b: BudgetBox }) {
  const t = TONE[b.tone];
  const width = Math.min(100, b.usedPct);
  return (
    <div className={`rounded-2xl border-2 bg-white p-4 ${t.ring}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 text-sm font-semibold text-slate-800 break-words">{b.label}</div>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${t.chip}`}>{b.pct}% ของยอดขาย</span>
      </div>
      <div className="mt-2">
        <div className="text-[11px] text-slate-500">{b.left < 0 ? "ใช้เกินงบ" : "คงเหลือ"}</div>
        <div className={`text-2xl font-bold tabular-nums ${t.text}`}>฿{baht(Math.abs(b.left))}</div>
      </div>
      <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={Math.min(100, b.usedPct)} aria-valuemin={0} aria-valuemax={100} aria-label={`${b.label} ใช้ไป ${b.usedPct}%`}>
        <div className={`h-full rounded-full ${t.bar}`} style={{ width: `${width}%` }} />
      </div>
      <dl className="mt-2 grid grid-cols-3 gap-1 text-center text-[11px] text-slate-500">
        <div><dt>งบ</dt><dd className="text-sm font-semibold tabular-nums text-slate-800">{baht(b.budget)}</dd></div>
        <div><dt>ใช้ไปแล้ว</dt><dd className="text-sm font-semibold tabular-nums text-slate-800">{baht(b.used)}</dd></div>
        <div><dt>ผูกพัน (ใบขอซื้อ)</dt><dd className="text-sm font-semibold tabular-nums text-amber-700">{b.held > 0 ? baht(b.held) : "—"}</dd></div>
      </dl>
    </div>
  );
}

export default function BudgetBoxesClient() {
  const [ym, setYm] = useState<string | null>(null);
  const [r, setR] = useState<Resp | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (m: string | null) => {
    try {
      const res = await fetch(apiUrl(`/api/admin/accounta/budget-boxes${m ? `?ym=${m}` : ""}`), { cache: "no-store" });
      const j = await res.json();
      if (res.ok && j.ok) { setR(j as Resp); setYm(j.ym); setMsg(null); } else setMsg({ ok: false, text: j.message ?? j.error ?? "โหลดไม่สำเร็จ" });
    } catch { setMsg({ ok: false, text: "เชื่อมต่อไม่สำเร็จ" }); }
  }, []);
  useEffect(() => { void load(null); }, [load]);
  async function post(body: Record<string, unknown>) {
    setBusy(true);
    try {
      const res = await fetch(apiUrl("/api/admin/accounta/budget-boxes"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: res.status, j: await res.json().catch(() => ({})) };
    } catch { return { status: 0, j: { message: "เชื่อมต่อไม่สำเร็จ" } }; } finally { setBusy(false); }
  }
  async function closeIt(acknowledge = false) {
    if (!ym) return;
    const { status, j } = await post({ action: "close", ym, acknowledge });
    if (status === 409 && Array.isArray(j.warnings)) {
      if (window.confirm(`ข้อควรระวังก่อนปิดเดือน:\n\n• ${(j.warnings as string[]).join("\n• ")}\n\nปิดเดือนทั้งที่เป็นแบบนี้?`)) await closeIt(true);
      return;
    }
    if (status >= 200 && status < 300 && j.ok) { setMsg({ ok: true, text: "ปิดเดือนแล้ว ตัวเลขถูกล็อก" }); await load(ym); } else setMsg({ ok: false, text: j.message ?? "ปิดเดือนไม่สำเร็จ" });
  }
  async function reopenIt() {
    if (!ym || !window.confirm("เปิดเดือนนี้อีกครั้ง? ตัวเลขที่ล็อกไว้จะกลับเป็นตัวเลขสดตามบัญชี")) return;
    const { j, status } = await post({ action: "reopen", ym });
    if (status >= 200 && status < 300 && j.ok) { setMsg({ ok: true, text: "เปิดเดือนอีกครั้งแล้ว" }); await load(ym); } else setMsg({ ok: false, text: j.message ?? "ไม่สำเร็จ" });
  }

  if (!r || !ym) return <div className="card text-sm text-slate-500">{msg?.text ?? "กำลังโหลด…"}</div>;
  return <BudgetBoxesView r={r} ym={ym} msg={msg} busy={busy} onShift={(n) => void load(shift(ym, n))} onClose={() => void closeIt(false)} onReopen={() => void reopenIt()} />;
}

/** The page body for one month's data — pure props, so it can also be previewed with sample data. */
export function BudgetBoxesView({ r, ym, msg, busy, onShift, onClose, onReopen }: { r: Resp; ym: string; msg: { ok: boolean; text: string } | null; busy: boolean; onShift: (n: number) => void; onClose: () => void; onReopen: () => void }) {
  const d = r.data, p = d.profit;
  const [y, m] = ym.split("-").map(Number);
  const canClose = r.mayClose && d.state === "live" && r.today >= monthEnd(ym);
  const good = p.vsTarget >= 0;
  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1 rounded-xl bg-slate-50 p-1">
          <button type="button" aria-label="เดือนก่อนหน้า" className="chip" onClick={() => onShift(-1)}>◀</button>
          <div className="w-44 text-center font-bold text-slate-800">{MONTHS[m - 1]} {y + 543}</div>
          <button type="button" aria-label="เดือนถัดไป" className="chip" onClick={() => onShift(1)}>▶</button>
        </div>
        <div className="text-sm text-slate-600">สาขา <b>{r.branchName}</b> <span className="text-xs text-slate-400">(เปลี่ยนสาขาที่แถบด้านบน)</span></div>
        <span className={`rounded-full px-3 py-1 text-xs font-semibold ${d.state === "closed" ? "bg-slate-800 text-white" : "bg-amber-100 text-amber-800"}`}>{d.state === "closed" ? "ปิดเดือนแล้ว" : "ตัวเลขคาดการณ์ (ยังไม่ปิดเดือน)"}</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {msg && <span role="status" className={`text-sm ${msg.ok ? "text-emerald-700" : "text-rose-600"}`}>{msg.text}</span>}
          {canClose && <button type="button" className="btn-primary min-h-[44px] px-4 text-sm" disabled={busy} onClick={onClose}>ปิดเดือนนี้</button>}
          {d.state === "closed" && r.mayReopen && <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" disabled={busy} onClick={onReopen}>เปิดเดือนอีกครั้ง</button>}
        </div>
      </div>

      {d.state === "closed" && <div role="note" className="rounded-xl border border-slate-300 bg-slate-50 px-4 py-2 text-sm text-slate-700">ปิดเดือนเมื่อ {new Date(d.closedAt ?? "").toLocaleString("th-TH")}{d.closedByName ? ` โดย ${d.closedByName}` : ""} — ตัวเลขด้านล่างเป็นตัวเลข ณ วันปิด บิลที่ลงบัญชีทีหลังไม่เปลี่ยนค่าในหน้านี้</div>}
      {d.warnings.length > 0 && d.state === "live" && (
        <ul role="alert" className="space-y-1 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">{d.warnings.map((w) => <li key={w}>⚠ {w}</li>)}</ul>
      )}

      {/* the profit box */}
      <section className={`rounded-2xl border-2 p-4 sm:p-5 ${good ? "border-emerald-300 bg-emerald-50/60" : "border-rose-300 bg-rose-50/60"}`} aria-label="กล่องกำไร">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-slate-600">กล่องกำไร · {d.state === "closed" ? "กำไรของเดือน" : p.mode === "final" ? "กำไรของเดือน (ยังไม่ปิดเดือน)" : "กำไรคาดการณ์ (สมมติใช้งบที่เหลือตามแผน)"}</div>
            <div className={`text-4xl font-bold tabular-nums ${good ? "text-emerald-700" : "text-rose-700"}`}>฿{baht(p.projected)}</div>
            <div className="text-sm text-slate-600">{p.projectedPct != null ? `${p.projectedPct}% ของยอดขาย` : "—"} · เป้า {p.targetPct}% = ฿{baht(p.target)} · {good ? "สูงกว่าเป้า" : "ต่ำกว่าเป้า"} ฿{baht(Math.abs(p.vsTarget))}</div>
          </div>
          <div className="text-right text-xs text-slate-500">ฐานยอดขาย <b className="text-sm text-slate-800">฿{baht(d.basis.basis)}</b><div>{SRC_TH[d.basis.source]}</div></div>
        </div>
        <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-4">
          <div className="rounded-xl bg-white/80 p-2.5"><dt className="text-[11px] text-slate-500">เป้ากำไร ({p.targetPct}%)</dt><dd className="font-bold tabular-nums text-slate-800">฿{baht(p.target)}</dd></div>
          {p.mode === "final"
            ? <div className="rounded-xl bg-white/80 p-2.5"><dt className="text-[11px] text-slate-500">+ ประหยัดได้ (งบที่ไม่ได้ใช้)</dt><dd className="font-bold tabular-nums text-emerald-700">฿{baht(p.saved)}</dd></div>
            : <div className="rounded-xl bg-white/80 p-2.5"><dt className="text-[11px] text-slate-500">งบที่ยังไม่ได้ใช้ ณ วันนี้</dt><dd className="font-bold tabular-nums text-slate-700">฿{baht(p.unspentSoFar)}</dd><div className="text-[10px] leading-tight text-slate-400">เข้ากล่องกำไรก็ต่อเมื่อสิ้นเดือนแล้วยังไม่ได้ใช้</div></div>}
          <div className="rounded-xl bg-white/80 p-2.5"><dt className="text-[11px] text-slate-500">− ใช้เกินงบ</dt><dd className="font-bold tabular-nums text-rose-700">฿{baht(p.overspent)}</dd></div>
          <div className="rounded-xl bg-white/80 p-2.5"><dt className="text-[11px] text-slate-500">+ % ที่ยังไม่ได้จัดสรร</dt><dd className="font-bold tabular-nums text-slate-800">฿{baht(p.unallocated)}</dd></div>
        </dl>
        <p className="mt-2 text-[11px] text-slate-500">กล่องนี้แสดงว่ากำไรมาจากไหน ไม่ใช่การย้ายเงิน กำไรจริง = ยอดขาย − รายจ่ายจริง · ใบขอซื้อที่ผูกพันยังไม่ถือเป็นรายจ่าย จึงยังไม่หักจากกล่องกำไร</p>
      </section>

      {/* a box per cost line */}
      {d.boxes.length === 0
        ? <div className="card text-sm text-slate-500">ยังไม่มีกล่องงบ — ตั้ง % ของแต่ละหมวดที่หน้า <a className="text-brand underline" href={apiUrl("/admin/accounta/budget-plan")}>แผนงบประมาณตามกฎ 100%</a> (หรือกด “ใช้ชุดตั้งต้น”)</div>
        : <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{d.boxes.map((b) => <Box key={b.key} b={b} />)}</div>}
    </div>
  );
}
