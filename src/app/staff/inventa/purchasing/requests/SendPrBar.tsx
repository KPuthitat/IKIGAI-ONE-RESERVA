"use client";

import { useState } from "react";
import { apiUrl } from "@/lib/url";

// "ส่งเข้ากลุ่ม" (owner 2026-12-13): the ticked purchase requests go to the LINE group as ONE card — nothing is pushed when a PR is saved or submitted.
export default function SendPrBar({ ids, endpoint, onDone }: { ids: number[]; endpoint: "admin" | "staff"; onDone: () => void }) {
  const [hod, setHod] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (ids.length === 0 && !msg) return null;
  async function send() {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(apiUrl(endpoint === "admin" ? "/api/admin/accounta/purchasing" : "/api/staff/purchasing"), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "send_line", ids, to_hod: hod })
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setMsg({ ok: false, text: j.message ?? "ส่งไม่สำเร็จ" }); return; }
      setMsg({ ok: true, text: `ส่งเข้ากลุ่มแล้ว ${j.sent} ใบ เป็นการ์ดใบเดียวต่อกลุ่ม${j.noGroup?.length ? ` · สาขาที่ยังไม่ได้ตั้งกลุ่ม: ${j.noGroup.join(", ")}` : ""}` });
      onDone();
    } finally { setBusy(false); }
  }
  return (
    <div className="sticky bottom-2 z-10 space-y-1">
      {ids.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-violet-200 bg-violet-50 px-3 py-2 text-sm shadow">
          <span className="font-medium text-slate-700">เลือกแล้ว {ids.length} ใบ</span>
          <label className="flex items-center gap-2 text-slate-600"><input type="checkbox" className="h-5 w-5" checked={hod} onChange={(e) => setHod(e.target.checked)} /> ส่งไปกลุ่มหัวหน้าแผนกด้วย</label>
          <button type="button" disabled={busy} onClick={send} className="btn-primary ml-auto min-h-[40px] px-4 text-sm">{busy ? "กำลังส่ง…" : "ส่งเข้ากลุ่ม"}</button>
        </div>
      )}
      {msg && <div className={`rounded-xl px-3 py-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{msg.text}</div>}
    </div>
  );
}
