"use client";

import { useEffect, useMemo, useState } from "react";
import { apiUrl } from "@/lib/url";
import { fmtMoney } from "@/lib/format";

type Live = { billCount: number; draftCount: number; draftNett: number; voidCount: number; billNett: number; capturedAt: string; note: string | null } | null;
const DRAFT = "บิลรอชำระ (ยังไม่ปิดบิล)";
/** "2026-12-12 14:05:33" (UTC, as SQLite stores it) → "21.05" in Bangkok time. */
const hhmm = (utc: string) => { const d = new Date(utc.replace(" ", "T") + "Z"); const b = new Date(d.getTime() + 7 * 3600_000); return `${String(b.getUTCHours()).padStart(2, "0")}.${String(b.getUTCMinutes()).padStart(2, "0")}`; };
const parse = (t: string) => { const n = Number(t.replace(/,/g, "")); return Number.isFinite(n) ? n : 0; };

// ยอดขายปัจจุบัน (owner 2026-12-12): the POS report's bill nett by payment channel + the draft bills, keyed while the shift is open (by hand, or by Claude cowork in
// this browser — every field has a stable name). The staff's shift close replaces it with the final numbers. Counts as sales at once, so forecasts move during the day.
export default function LiveSalesCard({ branchId, date, channels, liveRows, onChanged }: {
  branchId: number; date: string; channels: string[]; liveRows: Array<{ channel: string | null; amount: number }>; onChanged: () => void;
}) {
  const [open, setOpen] = useState(liveRows.length > 0);
  const [live, setLive] = useState<Live>(null);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [bills, setBills] = useState(""); const [draftN, setDraftN] = useState(""); const [voids, setVoids] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const names = useMemo(() => [...new Set([...channels, ...liveRows.map((r) => (r.channel ?? "").trim()).filter((c) => c && c !== DRAFT)])], [channels, liveRows]);
  useEffect(() => {
    const v: Record<string, string> = {};
    for (const r of liveRows) if (r.channel && r.channel !== DRAFT) v[r.channel] = String(r.amount);
    setVals(v);
    setDraftN(String(liveRows.find((r) => r.channel === DRAFT)?.amount ?? ""));
  }, [liveRows]);
  useEffect(() => {
    let alive = true;
    void fetch(apiUrl(`/api/accounta/live-sales?branch_id=${branchId}&date=${date}`), { cache: "no-store" }).then((r) => r.json()).then((j) => {
      if (!alive || !j?.ok) return; setLive(j.live ?? null);
      if (j.live) { setBills(String(j.live.billCount || "")); setDraftN((p) => p); setVoids(String(j.live.voidCount || "")); }
    }).catch(() => {});
    return () => { alive = false; };
  }, [branchId, date, liveRows]);

  const billNett = names.reduce((s, n) => s + parse(vals[n] ?? ""), 0);
  const draft = parse(draftN);
  const total = Math.round((billNett + draft) * 100) / 100;

  async function save() {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(apiUrl("/api/accounta/live-sales"), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          branch_id: branchId, date, channels: names.map((n) => ({ channel: n, amount: parse(vals[n] ?? "") })).filter((c) => c.amount > 0),
          draft_nett: draft, bill_count: Math.round(parse(bills)), void_count: Math.round(parse(voids)), draft_count: 0
        })
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) { setMsg({ ok: false, text: j.message ?? "บันทึกไม่สำเร็จ" }); return; }
      setMsg({ ok: true, text: `บันทึกแล้ว · ยอดขายรวม ฿${fmtMoney(j.total)}` }); onChanged();
    } catch { setMsg({ ok: false, text: "เชื่อมต่อไม่ได้" }); } finally { setBusy(false); }
  }
  async function clear() {
    if (!window.confirm("ล้างยอดขายปัจจุบันของวันนี้?")) return;
    setBusy(true);
    await fetch(apiUrl(`/api/accounta/live-sales?branch_id=${branchId}&date=${date}`), { method: "DELETE" });
    setBusy(false); setVals({}); setDraftN(""); setMsg({ ok: true, text: "ล้างแล้ว" }); onChanged();
  }

  return (
    <section className="rounded-xl border-2 border-sky-200 bg-sky-50/40" aria-label="ยอดขายปัจจุบัน" data-live-sales>
      <button type="button" className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span>
          <span className="text-sm font-bold text-slate-800">ยอดขายปัจจุบัน (ระหว่างวัน · ยังไม่ปิดกะ)</span>
          <span className="block text-[11px] text-slate-500">{liveRows.length > 0 ? `ยอดขายปัจจุบัน ฿${fmtMoney(liveRows.reduce((s, r) => s + r.amount, 0))}${live ? ` อัพเดต ${hhmm(live.capturedAt)} น.` : ""} — ปิดกะแล้วระบบใช้ยอดปิดกะแทน` : "รอกรอก — คีย์ยอดจากรายงาน FeedMe (ยอดบิลสุทธิแยกช่องทางชำระ + บิลรอชำระ) ทุกชั่วโมง"}</span>
        </span>
        <span className="text-slate-400">{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div className="space-y-3 border-t border-sky-100 px-3 py-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {names.map((n) => (
              <label key={n} className="block text-[11px] text-slate-600">{n}
                <input name={`live_${n}`} aria-label={`ยอดขายปัจจุบัน ${n}`} inputMode="decimal" className="input mt-0.5 w-full text-right font-mono" placeholder="0.00" value={vals[n] ?? ""} onChange={(e) => setVals({ ...vals, [n]: e.target.value })} />
              </label>
            ))}
            <label className="block text-[11px] text-amber-800">บิลรอชำระ (Draft bill nett) — ลูกค้ายังไม่จ่าย แต่นับเป็นยอดขาย
              <input name="live_draft_nett" aria-label="ยอดขายปัจจุบัน บิลรอชำระ (Draft bill nett)" inputMode="decimal" className="input mt-0.5 w-full text-right font-mono" placeholder="0.00" value={draftN} onChange={(e) => setDraftN(e.target.value)} />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <label className="block text-[11px] text-slate-500">จำนวนบิล (Bill count)<input name="live_bill_count" aria-label="จำนวนบิล" inputMode="numeric" className="input mt-0.5 w-full text-right" value={bills} onChange={(e) => setBills(e.target.value)} /></label>
            <label className="block text-[11px] text-slate-500">บิลยกเลิก (Void)<input name="live_void_count" aria-label="จำนวนบิลยกเลิก" inputMode="numeric" className="input mt-0.5 w-full text-right" value={voids} onChange={(e) => setVoids(e.target.value)} /></label>
            <div className="col-span-2 flex items-end justify-end text-sm"><span className="text-slate-500">ยอดบิลสุทธิ ฿{fmtMoney(billNett)} + บิลรอชำระ ฿{fmtMoney(draft)} = <b className="text-slate-900">ยอดขายจริง ฿{fmtMoney(total)}</b></span></div>
          </div>
          {msg && <div role="status" className={`rounded-lg px-3 py-1.5 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{msg.text}</div>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary min-h-[44px] px-5 text-sm" disabled={busy || total <= 0} onClick={() => void save()}>{busy ? "กำลังบันทึก…" : "บันทึกยอดขายปัจจุบัน"}</button>
            {liveRows.length > 0 && <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" disabled={busy} onClick={() => void clear()}>ล้างยอดขายปัจจุบัน</button>}
          </div>
        </div>
      )}
    </section>
  );
}
