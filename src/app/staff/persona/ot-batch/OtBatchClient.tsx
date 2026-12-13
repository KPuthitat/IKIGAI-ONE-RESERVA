"use client";

import { useEffect, useMemo, useState } from "react";
import { apiUrl } from "@/lib/url";

export type Person = { id: number; name: string; ends: Record<string, string> };
type Dry = { people: number; estTotal: number; overBudget: boolean; overAmount: number; problems: Array<{ name: string; message: string }> };

const OPTIONS = [0, 30, 60, 90, 120];
const label = (m: number) => (m === 0 ? "ไม่ขอ" : m === 30 ? "30 นาที" : m === 60 ? "1 ชั่วโมง" : m === 90 ? "1 ชั่วโมง 30 นาที" : "2 ชั่วโมง");
const WEEK = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const thDate = (d: string, today: string) => {
  const dt = new Date(`${d}T00:00:00Z`);
  return `วัน${WEEK[dt.getUTCDay()]}ที่ ${dt.getUTCDate()} ${MONTHS[dt.getUTCMonth()]}${d === today ? " (วันนี้)" : ""}`;
};
const baht = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 0 });

export default function OtBatchClient({ people, dates, areas, today }: { people: Person[]; dates: string[]; areas: string[]; today: string }) {
  const [date, setDate] = useState(today);
  const [area, setArea] = useState("");
  const [pick, setPick] = useState<Record<number, number>>({});
  const [reason, setReason] = useState("");
  const [dry, setDry] = useState<Dry | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const groups = useMemo(() => {
    const m = new Map<number, number[]>();
    for (const [id, mins] of Object.entries(pick)) if (mins > 0) m.set(mins, [...(m.get(mins) ?? []), Number(id)]);
    return [...m.entries()].map(([minutes, user_ids]) => ({ minutes, user_ids }));
  }, [pick]);
  const count = groups.reduce((s, g) => s + g.user_ids.length, 0);

  async function call(dryRun: boolean) {
    const r = await fetch(apiUrl("/api/persona/ot-batch"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ work_date: date, area, groups, over_reason: reason || null, dry: dryRun }) });
    return { ok: r.ok, j: await r.json().catch(() => ({})) };
  }
  // measure the cost against the month's budget as the list changes
  useEffect(() => {
    setDry(null);
    if (!count) return;
    const t = setTimeout(async () => { const r = await call(true); if (r.ok) setDry(r.j as Dry); }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, groups]);

  async function send() {
    setBusy(true); setMsg(null);
    const r = await call(false);
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: r.j.message ?? "ส่งไม่สำเร็จ" }); return; }
    setMsg({ ok: true, text: `ส่งคำขอแล้ว ${r.j.people} คน${r.j.lineSent ? " · การ์ดเข้ากลุ่มไลน์แล้ว" : " · (ยังไม่ได้ส่งการ์ดเข้ากลุ่มไลน์ — ยังไม่ได้ตั้งกลุ่มพนักงานของสาขา)"}` });
    setPick({}); setReason(""); setDry(null);
  }
  const needReason = !!dry?.overBudget && reason.trim().length < 5;
  const canSend = !busy && count > 0 && !needReason;

  return (
    <div className="space-y-3">
      <div className="card space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm"><span className="text-slate-600">วันที่ทำงานล่วงเวลา</span>
            <select className="input mt-1" value={date} onChange={(e) => setDate(e.target.value)}>{dates.map((d) => <option key={d} value={d}>{thDate(d, today)}</option>)}</select></label>
          <label className="block text-sm"><span className="text-slate-600">พื้นที่ทำงาน</span>
            <input className="input mt-1" list="ot-areas" value={area} onChange={(e) => setArea(e.target.value)} placeholder="เช่น ครัว หน้าร้าน" maxLength={60} />
            <datalist id="ot-areas">{areas.map((a) => <option key={a} value={a} />)}</datalist></label>
        </div>
        <p className="text-xs text-slate-500">เลือกเวลาที่ขอต่อคน ระบบนับต่อจากเวลาเลิกงานตามตาราง ถ้าทำจริงนานกว่านี้ จ่ายตามเวลาออกงานจริง</p>
        <div className="divide-y divide-slate-100">
          {people.map((p) => {
            const end = p.ends[date];
            return (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0"><div className="font-medium text-slate-800">{p.name}</div>
                  <div className="text-xs text-slate-500">{end ? `เลิกงาน ${end} น.` : "ไม่มีกะวันนั้น"}</div></div>
                <select className="input !w-auto" disabled={!end} value={pick[p.id] ?? 0} onChange={(e) => setPick({ ...pick, [p.id]: Number(e.target.value) })} aria-label={`เวลาที่ขอของ ${p.name}`}>
                  {OPTIONS.map((m) => <option key={m} value={m}>{label(m)}</option>)}</select>
              </div>
            );
          })}
        </div>
      </div>

      {count > 0 && (
        <div className="card space-y-2 text-sm">
          <div className="font-semibold text-slate-800">สรุป {count} คน{dry ? ` · ยอดประมาณ ฿${baht(dry.estTotal)}` : ""}</div>
          {groups.map((g) => <div key={g.minutes} className="text-slate-600">{label(g.minutes)}: {g.user_ids.map((id) => people.find((p) => p.id === id)?.name).join(", ")}</div>)}
          {dry?.problems.map((p, i) => <div key={i} className="text-amber-700">⚠ {p.name}: {p.message} (ข้ามคนนี้)</div>)}
          {dry?.overBudget && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 space-y-2">
              <div className="font-semibold text-red-700">การขอค่าล่วงเวลาเกินงบประมาณ ฿{baht(dry.overAmount)}</div>
              <textarea className="input" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="เหตุผลความจำเป็น (จำเป็นต้องกรอก)" />
            </div>
          )}
          <button type="button" className="btn-primary w-full" disabled={!canSend} onClick={send}>{busy ? "กำลังส่ง…" : "ส่งคำขอเข้ากลุ่ม"}</button>
        </div>
      )}
      {msg && <div className={`card text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</div>}
    </div>
  );
}
