"use client";

import { useCallback, useEffect, useState } from "react";
import { apiUrl } from "@/lib/url";

// Specific days the branch is closed (owner 2026-12-09). One source for: the customer booking form (no bookings on these days),
// the sales forecast and the purchase quota. Public holidays are shown for reference only — a service business often sells on them.
const WEEKDAYS_TH = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
const MONTHS_TH = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
type Info = { dates: string[]; weekly: number[]; bookings: Record<string, number>; holidays: Record<string, string>; notes: Record<string, string[]> };
const todayBkk = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const shift = (ym: string, n: number) => { const [y, m] = ym.split("-").map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`; };

export default function ClosedDatesCard() {
  const [month, setMonth] = useState(todayBkk().slice(0, 7));
  const [info, setInfo] = useState<Info | null>(null);
  const [closed, setClosed] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async (ym: string) => {
    setInfo(null);
    try {
      const r = await fetch(apiUrl(`/api/admin/reserva/closures?month=${ym}`), { cache: "no-store" });
      const j = await r.json();
      if (r.ok && j.ok) { setInfo(j as Info); setClosed((j as Info).dates); } else setMsg({ ok: false, text: j.error ?? "โหลดไม่สำเร็จ" });
    } catch { setMsg({ ok: false, text: "เชื่อมต่อไม่สำเร็จ" }); }
  }, []);
  useEffect(() => { setMsg(null); void load(month); }, [month, load]);

  const [y, m] = month.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const days = Array.from({ length: daysInMonth }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
  const today = todayBkk();
  const dirty = info != null && closed.join() !== info.dates.join();
  const toggle = (iso: string) => setClosed((c) => (c.includes(iso) ? c.filter((x) => x !== iso) : [...c, iso].sort()));
  const withBookings = info ? closed.filter((d) => (info.bookings[d] ?? 0) > 0 && !info.dates.includes(d)) : [];

  async function save() {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(apiUrl("/api/admin/reserva/closures"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ month, dates: closed }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) { setMsg({ ok: false, text: j.message ?? j.error ?? "บันทึกไม่สำเร็จ" }); return; }
      const conflicts = (j.conflicts ?? []) as Array<{ date: string; bookings: number }>;
      setMsg({ ok: true, text: conflicts.length ? `บันทึกแล้ว — ลูกค้าจองวันที่เหล่านี้ไม่ได้อีก แต่ยังมีการจองเดิมค้างอยู่: ${conflicts.map((c) => `${Number(c.date.slice(8))} (${c.bookings} รายการ)`).join(", ")} กรุณาติดต่อลูกค้าเพื่อเลื่อนหรือยกเลิกเอง` : "บันทึกแล้ว — ลูกค้าจองวันที่ปิดไม่ได้ และโควตาวัตถุดิบนับวันขายใหม่" });
      await load(month);
    } catch { setMsg({ ok: false, text: "เชื่อมต่อไม่สำเร็จ" }); } finally { setBusy(false); }
  }

  return (
    <section className="card space-y-3" aria-label="วันปิดทำการเฉพาะวัน">
      <div>
        <h2 className="font-bold text-slate-800">วันปิดทำการเฉพาะวัน</h2>
        <p className="text-xs text-slate-500">ติ๊กวันที่ร้านปิดจริง (นอกเหนือจากวันหยุดประจำสัปดาห์) ลูกค้าจะจองวันนั้นไม่ได้ และวันนั้นไม่นับเป็นวันขายในการพยากรณ์ยอดขายและโควตาวัตถุดิบ วันหยุดนักขัตฤกษ์ไม่ถือว่าปิดโดยอัตโนมัติ เพราะธุรกิจบริการมักเป็นวันขาย</p>
      </div>
      <div className="flex items-center justify-between gap-2">
        <button type="button" className="chip" aria-label="เดือนก่อนหน้า" onClick={() => setMonth(shift(month, -1))}>◀</button>
        <div className="text-base font-bold text-slate-800">{MONTHS_TH[m - 1]} {y + 543}</div>
        <button type="button" className="chip" aria-label="เดือนถัดไป" onClick={() => setMonth(shift(month, 1))}>▶</button>
      </div>
      {!info ? <div className="py-8 text-center text-sm text-slate-400">กำลังโหลด…</div> : (
        <>
          <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-semibold text-slate-500 sm:text-xs">{WEEKDAYS_TH.map((w) => <div key={w} className="py-1">{w}</div>)}</div>
          <div className="grid grid-cols-7 gap-1">
            {Array.from({ length: new Date(`${month}-01T00:00:00Z`).getUTCDay() }, (_, i) => <div key={`b${i}`} />)}
            {days.map((iso) => {
              const wk = info.weekly.includes(new Date(`${iso}T00:00:00Z`).getUTCDay());
              const on = closed.includes(iso);
              const n = info.bookings[iso] ?? 0;
              const hol = info.holidays[iso];
              return (
                <button key={iso} type="button" disabled={wk} onClick={() => toggle(iso)}
                  title={[wk ? "วันหยุดประจำสัปดาห์" : "", hol ?? "", ...(info.notes[iso] ?? []), n ? `มีการจอง ${n} รายการ` : ""].filter(Boolean).join(" · ") || undefined}
                  className={`flex min-h-[3.25rem] flex-col rounded-lg border p-1 text-left transition sm:min-h-[5rem] sm:p-1.5 ${wk ? "border-slate-200 bg-slate-100 text-slate-400" : on ? "border-rose-400 bg-rose-100 text-rose-800" : "border-slate-200 bg-white text-slate-700 hover:border-brand"} ${iso === today ? "ring-2 ring-brand/60" : ""}`}>
                  <span className="flex items-center justify-between">
                    <span className="text-sm font-bold tabular-nums">{Number(iso.slice(8, 10))}</span>
                    <span className="flex gap-0.5">{hol && <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />}{(info.notes[iso]?.length ?? 0) > 0 && <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />}</span>
                  </span>
                  {wk && <span className="hidden text-[10px] leading-tight sm:block">หยุดประจำสัปดาห์</span>}
                  {on && <span className="hidden text-[10px] font-semibold leading-tight sm:block">ร้านปิด</span>}
                  {!wk && !on && hol && <span className="hidden truncate text-[10px] leading-tight text-sky-700 sm:block">{hol}</span>}
                  {n > 0 && !wk && <span className={`mt-auto text-right text-[10px] tabular-nums ${on ? "font-bold text-rose-700" : "text-slate-500"}`}>จอง {n}</span>}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-sky-500" />วันหยุดนักขัตฤกษ์ (อ้างอิง ไม่ได้ปิด)</span>
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-amber-500" />โน้ตเหตุการณ์ของสาขา</span>
            <span>“จอง N” = การจองที่ยังมีผลในวันนั้น</span>
          </div>
          {withBookings.length > 0 && <div role="alert" className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">วันที่ {withBookings.map((d) => `${Number(d.slice(8))} (จอง ${info.bookings[d]})`).join(", ")} มีการจองอยู่แล้ว — ระบบจะไม่ยกเลิกให้อัตโนมัติ กรุณาติดต่อลูกค้าเพื่อเลื่อนหรือยกเลิกเอง</div>}
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary min-h-[44px] px-5 text-sm" disabled={busy || !dirty} onClick={save}>{busy ? "กำลังบันทึก…" : "บันทึกวันปิด"}</button>
        {msg && <span role="status" className={`text-sm ${msg.ok ? "text-emerald-700" : "text-rose-600"}`}>{msg.text}</span>}
      </div>
    </section>
  );
}
