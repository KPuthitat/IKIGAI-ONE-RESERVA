"use client";

import { useState } from "react";
import { apiUrl } from "@/lib/url";
import { humanizeApiError } from "@/lib/error-messages";

// First day the staff-accident statistics count from (owner 2026-12-05): the effective date of the latest
// insurance policy year. After that year the count resets every 1 Jan by itself.
export default function SafetyStartSetting({ initialDate, initialTarget }: { initialDate: string; initialTarget: number }) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(initialDate);
  const [saved, setSaved] = useState(initialDate);
  const [target, setTarget] = useState(String(initialTarget));
  const [savedTarget, setSavedTarget] = useState(initialTarget);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  async function save() {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(apiUrl("/api/admin/ir/safety-start"), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ startDate: date, targetDays: Number(target) })
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setMsg({ kind: "err", text: humanizeApiError(j, "บันทึกไม่สำเร็จ") }); return; }
      setSaved(j.startDate); setSavedTarget(j.targetDays); setMsg({ kind: "ok", text: "บันทึกแล้ว — สถิติบนหน้าแรกคำนวณใหม่จากวันนี้" });
    } catch {
      setMsg({ kind: "err", text: "เชื่อมต่อไม่สำเร็จ ลองใหม่อีกครั้ง" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card space-y-3">
      <button type="button" onClick={() => setOpen((o) => !o)} className="w-full flex items-center justify-between gap-2 text-left">
        <div>
          <h2 className="font-semibold text-slate-800 text-sm">วันเริ่มนับสถิติอุบัติเหตุพนักงาน</h2>
          <p className="text-xs text-slate-500 mt-0.5">เริ่มนับ {saved} · เป้าหมาย {savedTarget} วัน · จำนวนครั้งรีเซ็ตทุก 1 ม.ค. อัตโนมัติ</p>
        </div>
        <span className="text-xs text-brand">{open ? "ซ่อน" : "ตั้งค่า"}</span>
      </button>
      {open && (
        <div className="space-y-2.5 pt-1 border-t border-slate-100">
          {msg && <div className={`text-sm rounded-lg px-3 py-2 ${msg.kind === "ok" ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{msg.text}</div>}
          <div>
            <label className="label">วันที่กรมธรรม์ประกันอุบัติเหตุปีล่าสุดมีผลบังคับ</label>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="input" />
            <p className="text-xs text-slate-500 mt-1.5">
              ใช้กับทุกสาขา · อุบัติเหตุที่เกิดก่อนวันนี้ไม่ถูกนับ · ปีถัดไปเริ่มนับใหม่ทุกวันที่ 1 มกราคมโดยไม่ต้องตั้งค่า
            </p>
          </div>
          <div>
            <label className="label">เป้าหมาย (วันที่ไม่มีอุบัติเหตุถึงขั้นหยุดงาน)</label>
            <input type="number" min={1} max={3650} step={1} inputMode="numeric" value={target} onChange={(e) => setTarget(e.target.value)} className="input" />
            <p className="text-xs text-slate-500 mt-1.5">แผ่นสถิติความปลอดภัยทั่วไปตั้งไว้ 365 วัน (1 ปี) ปรับให้เหมาะกับงานได้</p>
          </div>
          <button type="button" className="btn btn-primary text-sm"
            disabled={busy || !date || !(Number(target) >= 1) || (date === saved && Number(target) === savedTarget)} onClick={save}>
            {busy ? "กำลังบันทึก…" : "บันทึก"}
          </button>
        </div>
      )}
    </div>
  );
}
