"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import type { OtDeputy } from "@/lib/ot-batch";

// Deputies who file the team's overtime when the supervisor is off (owner 2026-12-14).
export default function OtDeputies({ deputies, candidates, today }: { deputies: OtDeputy[]; candidates: Array<{ id: number; label: string }>; today: string }) {
  const router = useRouter();
  const [uid, setUid] = useState(0);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function call(method: string, url: string, body?: unknown) {
    setBusy(true); setErr(null);
    try {
      const r = await fetch(apiUrl(url), { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.message ?? "ไม่สำเร็จ"); return false; }
      router.refresh(); return true;
    } finally { setBusy(false); }
  }
  const range = (d: OtDeputy) => `${d.fromDate}${d.toDate ? ` ถึง ${d.toDate}` : " เป็นต้นไป"}`;
  return (
    <div className="card space-y-3">
      <div>
        <h2 className="text-sm font-bold text-slate-800">ผู้แจ้งขอทำงานล่วงเวลาแทนหัวหน้างาน</h2>
        <p className="text-xs text-slate-500">เมื่อหัวหน้างานหยุด ตั้งพนักงานที่เข้างานวันนั้นให้ส่งคำขอทำงานล่วงเวลาให้ทีมแทนได้ ระบบบันทึกว่าใครตั้งและใครส่ง</p>
      </div>
      {deputies.length === 0 && <p className="text-sm text-slate-500">ยังไม่มีผู้แจ้งแทน</p>}
      {deputies.map((d) => (
        <div key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-slate-200 px-3 py-2 text-sm">
          <b className="text-slate-800">{d.name}</b>
          <span className="text-slate-500">{range(d)}</span>
          {d.addedByName && <span className="text-[11px] text-slate-400">ตั้งโดย {d.addedByName}</span>}
          <button type="button" disabled={busy} className="btn-sm ml-auto" onClick={() => window.confirm(`ยกเลิกการตั้ง ${d.name} เป็นผู้แจ้งแทน?`) && call("DELETE", `/api/persona/ot-batch/deputies?id=${d.id}`)}>ยกเลิก</button>
        </div>
      ))}
      <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto_auto]">
        <select className="input" value={uid} onChange={(e) => setUid(Number(e.target.value))} aria-label="เลือกผู้แจ้งแทน"><option value={0}>— เลือกพนักงาน —</option>{candidates.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select>
        <label className="text-xs text-slate-600">ตั้งแต่วันที่<input type="date" className="input mt-1" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="text-xs text-slate-600">ถึงวันที่ (ไม่ใส่ = จนกว่าจะยกเลิก)<input type="date" className="input mt-1" min={from} value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button type="button" className="btn-secondary self-end min-h-[44px]" disabled={busy || !uid || !from} onClick={async () => { if (await call("POST", "/api/persona/ot-batch/deputies", { user_id: uid, from_date: from, to_date: to || null })) { setUid(0); setTo(""); } }}>+ ตั้งผู้แจ้งแทน</button>
      </div>
      {err && <p className="text-xs text-rose-600">{err}</p>}
    </div>
  );
}
