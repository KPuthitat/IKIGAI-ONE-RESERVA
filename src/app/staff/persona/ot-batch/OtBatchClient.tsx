"use client";

import { useEffect, useMemo, useState } from "react";
import { apiUrl } from "@/lib/url";
import LineLogo from "@/app/components/LineLogo";

// ids + names: label = "ชื่อจริง (ชื่อเล่น)"; ends = the shift end of each day (YYYY-MM-DD → HH:MM)
export type Person = { id: number; name: string; nickname: string | null; ends: Record<string, string>; areas?: Record<string, string> };
export type Row = { key: number; userId: number; minutes: string };
type Dry = { people: number; estTotal: number; overBudget: boolean; overAmount: number; problems: Array<{ name: string; message: string }> };

const STEPS = [15, 30, 45, 60, 75, 90, 105, 120];   // minutes the supervisor can ask for (owner 2026-12-13)
const WEEK = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const thDate = (d: string, today: string) => {
  const dt = new Date(`${d}T00:00:00Z`);
  return `วัน${WEEK[dt.getUTCDay()]}ที่ ${dt.getUTCDate()} ${MONTHS[dt.getUTCMonth()]}${d === today ? " (วันนี้)" : ""}`;
};
const baht = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 0 });
export const personLabel = (p: Person) => (p.nickname && p.nickname.trim() && p.nickname.trim() !== p.name.trim() ? `${p.name} (${p.nickname.trim()})` : p.name);
const addMin = (hhmm: string, m: number): string | null => {
  const [h, mm] = hhmm.split(":").map(Number); const t = h * 60 + mm + m;
  return t >= 1440 ? null : `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};

export default function OtBatchClient({ people, dates, today, initialRows }: { people: Person[]; dates: string[]; today: string; initialRows?: Row[] }) {
  const [date, setDate] = useState(today);
  const [rows, setRows] = useState<Row[]>(initialRows ?? [{ key: 1, userId: 0, minutes: "" }]);
  const [reason, setReason] = useState("");
  const [dry, setDry] = useState<Dry | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const onShift = useMemo(() => people.filter((p) => p.ends[date]), [people, date]);
  const valid = rows.filter((r) => r.userId > 0 && Number(r.minutes) >= 15 && Number(r.minutes) <= 600);
  const groups = useMemo(() => {
    const m = new Map<number, number[]>();
    for (const r of valid) { const mins = Math.round(Number(r.minutes)); m.set(mins, [...(m.get(mins) ?? []), r.userId]); }
    return [...m.entries()].map(([minutes, user_ids]) => ({ minutes, user_ids }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(valid)]);
  const count = valid.length;

  function setRow(key: number, patch: Partial<Row>) { setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r))); }
  const addRow = () => setRows((rs) => [...rs, { key: Math.max(0, ...rs.map((r) => r.key)) + 1, userId: 0, minutes: "" }]);
  const removeRow = (key: number) => setRows((rs) => (rs.length > 1 ? rs.filter((r) => r.key !== key) : [{ key, userId: 0, minutes: "" }]));

  async function call(dryRun: boolean) {
    const r = await fetch(apiUrl("/api/persona/ot-batch"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ work_date: date, groups, over_reason: reason || null, dry: dryRun }) });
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
    setMsg({ ok: true, text: `ส่งคำขอแล้ว ${r.j.people} คน${r.j.lineSent ? " · การ์ดเข้ากลุ่มไลน์แล้ว" : " · (ยังไม่ได้ส่งการ์ดเข้ากลุ่มไลน์ — ยังไม่ได้ตั้งกลุ่มไลน์พนักงาน ตั้งได้ที่ ตั้งค่าระบบ → กลุ่ม LINE พนักงาน)"}` });
    setRows([{ key: 1, userId: 0, minutes: "" }]); setReason(""); setDry(null);
  }
  const needReason = !!dry?.overBudget && reason.trim().length < 5;
  const canSend = !busy && count > 0 && !needReason;

  return (
    <div className="space-y-3">
      <div className="card space-y-3">
        <label className="block text-sm"><span className="text-slate-600">วันที่ทำงานล่วงเวลา</span>
          <select className="input mt-1" value={date} onChange={(e) => setDate(e.target.value)}>{dates.map((d) => <option key={d} value={d}>{thDate(d, today)}</option>)}</select></label>

        <div>
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-800">พนักงานที่ขอทำงานล่วงเวลา</h2>
            <span className="text-xs text-slate-500">มีกะวันนั้น {onShift.length} คน</span>
          </div>
          <p className="text-xs text-slate-500">เลือกพนักงานแล้วเลือกจำนวนนาที (15 ถึง 120 นาที ทีละ 15) ระบบนับต่อจากเวลาเลิกงานตามตาราง ค่าล่วงเวลานับถึงเวลาที่ขอเท่านั้น ถ้าต้องทำเกินให้ขอเพิ่ม</p>
        </div>

        <div className="space-y-2">
          {rows.map((r, i) => {
            const p = byId.get(r.userId);
            const end = p?.ends[date];
            const mins = Number(r.minutes);
            const until = end && mins >= 15 ? addMin(end, Math.round(mins)) : null;
            const taken = new Set(rows.filter((x) => x.key !== r.key).map((x) => x.userId));
            return (
              <div key={r.key} className="rounded-xl border border-slate-200 p-2 space-y-1.5">
                <div className="flex items-center gap-1.5">
                  <select className="input min-w-0 flex-1 !pl-2 !pr-9" value={r.userId} onChange={(e) => setRow(r.key, { userId: Number(e.target.value) })} aria-label={`พนักงานคนที่ ${i + 1}`}>
                    <option value={0}>— เลือกพนักงาน —</option>
                    {onShift.filter((x) => !taken.has(x.id)).map((x) => <option key={x.id} value={x.id}>{personLabel(x)}</option>)}
                  </select>
                  <select className="input !w-[6.5rem] shrink-0 !pl-2 !pr-9" value={r.minutes} onChange={(e) => setRow(r.key, { minutes: e.target.value })} aria-label="จำนวนนาทีที่ขอ">
                    <option value="">นาที</option>
                    {STEPS.map((m) => <option key={m} value={m}>{m} นาที</option>)}
                  </select>
                  <button type="button" onClick={() => removeRow(r.key)} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-slate-400 hover:bg-rose-50 hover:text-rose-600" aria-label="ลบแถวนี้">✕</button>
                </div>
                <div className="px-1">
                  <div className="text-xs text-slate-500">{p ? (end ? `${p.areas?.[date] ? `${p.areas[date]} · ` : ""}เลิกงาน ${end} น.${until ? ` → ขอถึง ${until} น.` : mins >= 15 ? " → เลยเที่ยงคืน กรุณาแจ้งผู้ดูแลระบบ" : ""}` : "") : "เลือกพนักงาน แล้วเลือกจำนวนนาที"}</div>
                </div>
              </div>
            );
          })}
        </div>
        <button type="button" onClick={addRow} className="btn-secondary w-full min-h-[44px] text-sm font-semibold">+ เพิ่มพนักงาน</button>
      </div>

      {count > 0 && (
        <div className="card space-y-2 text-sm">
          <div className="font-semibold text-slate-800">สรุป {count} คน{dry ? ` · ยอดประมาณ ฿${baht(dry.estTotal)}` : ""}</div>
          {dry?.problems.map((p, i) => <div key={i} className="text-amber-700">⚠ {p.name}: {p.message} (ข้ามคนนี้)</div>)}
          {dry?.overBudget && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 space-y-2">
              <div className="font-semibold text-red-700">การขอค่าล่วงเวลาเกินงบประมาณ ฿{baht(dry.overAmount)}</div>
              <textarea className="input" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="เหตุผลความจำเป็น (จำเป็นต้องกรอก)" />
            </div>
          )}
          <button type="button" className="btn-line w-full" disabled={!canSend} onClick={send}><span className="inline-flex items-center justify-center gap-2"><LineLogo size={22} onGreen />{busy ? "กำลังส่ง…" : "ส่งคำขอเข้ากลุ่ม"}</span></button>
        </div>
      )}
      {msg && <div className={`card text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</div>}
    </div>
  );
}
