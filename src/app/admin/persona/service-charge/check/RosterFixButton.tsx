"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";

// Put the shift of an approved request on the roster so the day counts for Service Charge (owner 2026-11-30). PIN-confirmed.
type Opt = { id: number; label: string };
export default function RosterFixButton({ requestId, defaultPositionId, defaultShiftCodeId, positions, shifts, needsPin }: {
  requestId: number; defaultPositionId: number | null; defaultShiftCodeId: number | null; positions: Opt[]; shifts: Opt[]; needsPin: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<number | "">(defaultPositionId ?? "");
  const [shift, setShift] = useState<number | "">(defaultShiftCodeId ?? "");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function go() {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(apiUrl("/api/admin/persona/svc-leak/roster-fix"), { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: requestId, position_id: pos || undefined, shift_code_id: shift || undefined, pin }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) { setMsg({ ok: true, text: "ลงกะในตารางแล้ว" }); router.refresh(); }
      else setMsg({ ok: false, text: j.message ?? "ไม่สำเร็จ" });
    } catch { setMsg({ ok: false, text: "เชื่อมต่อไม่สำเร็จ" }); }
    setBusy(false);
  }

  if (!open) return <button type="button" className="min-h-[44px] px-3 rounded-lg bg-brand text-white text-xs font-semibold" onClick={() => setOpen(true)}>ลงกะตามคำขอนี้</button>;
  return (
    <div className="w-full rounded-xl border border-brand/40 p-3 space-y-2 bg-white">
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block text-xs"><span className="text-slate-600">ตำแหน่ง</span>
          <select className="input w-full min-h-[44px]" value={pos} onChange={(e) => setPos(e.target.value ? Number(e.target.value) : "")}><option value="">เลือกตำแหน่ง</option>{positions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
        <label className="block text-xs"><span className="text-slate-600">กะ</span>
          <select className="input w-full min-h-[44px]" value={shift} onChange={(e) => setShift(e.target.value ? Number(e.target.value) : "")}><option value="">เลือกกะ</option>{shifts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {needsPin && <input className="input w-32 min-h-[44px] text-center tracking-widest" inputMode="numeric" type="password" maxLength={6} placeholder="PIN" aria-label="PIN" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />}
        <button type="button" className="btn-primary min-h-[44px] px-4 text-sm" disabled={busy || !pos || !shift || (needsPin && pin.length < 4)} onClick={go}>ยืนยันลงกะ</button>
        <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" onClick={() => setOpen(false)}>ยกเลิก</button>
      </div>
      <p className="text-[11px] text-slate-500">เขียนเฉพาะวันที่ขอทำงาน (ถ้าเป็นคำขอสลับวัน วันหยุดที่สลับไม่ถูกแตะ) และคำนวณค่าตอบแทนฉบับร่างของวันนั้นใหม่</p>
      {msg && <p role="status" className={`text-sm ${msg.ok ? "text-emerald-700" : "text-rose-700"}`}>{msg.text}</p>}
    </div>
  );
}
