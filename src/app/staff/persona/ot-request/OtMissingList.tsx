"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import { snapTo15 } from "@/lib/time";
import type { MissingOtDay } from "@/lib/ot-missing";

const WEEK = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
const thDate = (d: string) => { const dt = new Date(`${d}T00:00:00Z`); return `วัน${WEEK[dt.getUTCDay()]}ที่ ${dt.getUTCDate()}/${dt.getUTCMonth() + 1}`; };

export default function OtMissingList({ days }: { days: MissingOtDay[] }) {
  const router = useRouter();
  const [open, setOpen] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (days.length === 0) return null;

  async function send(d: MissingOtDay) {
    if (reason.trim().length < 5) { setErr("กรุณาระบุเหตุผล (อย่างน้อย 5 ตัวอักษร)"); return; }
    setBusy(true); setErr(null);
    try {
      const r = await fetch(apiUrl("/api/persona/ot-requests/file"), { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "after", work_date: d.date, until: snapTo15(d.actualOut, "floor"), reason: reason.trim() }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.message ?? "ส่งไม่สำเร็จ"); return; }
      setOpen(null); setReason(""); router.refresh();
    } finally { setBusy(false); }
  }

  return (
    <div className="card space-y-2">
      <div>
        <h2 className="text-sm font-bold text-slate-800">วันที่ทำงานเกินเวลาแต่ยังไม่มีคำขอทำงานล่วงเวลา</h2>
        <p className="text-xs text-slate-500">กดขออนุมัติย้อนหลังพร้อมเหตุผล หัวหน้างานจะเห็นว่าเป็นคำขอย้อนหลัง</p>
      </div>
      {days.map((d) => (
        <div key={d.date} className="rounded-xl border border-slate-200 p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><div className="font-medium text-slate-800">{thDate(d.date)}</div>
              <div className="text-xs text-slate-500">เลิกกะ {d.shiftEnd} น. · ออกงานจริง {d.actualOut} น.</div></div>
            {open !== d.date && <button type="button" className="btn-secondary min-h-[40px] px-3 text-sm" onClick={() => { setOpen(d.date); setReason(""); setErr(null); }}>ขออนุมัติย้อนหลัง</button>}
          </div>
          {open === d.date && (
            <div className="space-y-2">
              <textarea className="input w-full" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="เหตุผลที่ต้องทำงานล่วงเวลา" />
              {err && <p className="text-xs text-rose-600">{err}</p>}
              <div className="flex justify-end gap-2">
                <button type="button" className="btn-secondary min-h-[40px] px-3 text-sm" onClick={() => setOpen(null)}>ยกเลิก</button>
                <button type="button" disabled={busy} className="btn-primary min-h-[40px] px-4 text-sm" onClick={() => send(d)}>{busy ? "กำลังส่ง…" : "ส่งคำขอย้อนหลัง"}</button>
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
