"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Closure } from "@/lib/holiday-closures";

export default function ClosuresCard({ year, closures, branches }: { year: string; closures: Closure[]; branches: Array<{ id: number; name: string }> }) {
  const router = useRouter();
  const [branchId, setBranchId] = useState(String(branches[0]?.id ?? ""));
  const [date, setDate] = useState("");
  const [reason, setReason] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  async function call(body: Record<string, unknown>) {
    setBusy(true); setErr("");
    const r = await fetch("/api/admin/persona/branch-closures", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setErr(j.message ?? "ทำรายการไม่สำเร็จ"); return; }
    router.refresh();
  }
  const inp = "rounded-xl border border-slate-300 px-3 py-2 text-sm";
  return (
    <div className="card space-y-3">
      <div>
        <h2 className="font-semibold text-slate-800">วันที่สาขาปิดให้ทุกคนหยุด ปี {year}</h2>
        <p className="text-sm text-slate-500">วันที่ตรงกับวันหยุดนักขัตฤกษ์ที่ไม่ใช่วันทำงาน จะหักสิทธิ์วันหยุดประเพณีของพนักงานในสาขานั้นคนละ 1 วัน วันเสาร์อาทิตย์และวันอื่นไม่หักสิทธิ์</p>
      </div>
      {err && <div className="rounded-xl bg-rose-50 p-2 text-sm text-rose-700">{err}</div>}
      {closures.length === 0 && <div className="text-sm text-slate-500">ยังไม่มีรายการ</div>}
      {closures.map((c) => (
        <div key={`${c.branchId}-${c.date}`} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 p-2 text-sm">
          <span><b>{c.date}</b> · {c.branchName}{c.reason ? ` · ${c.reason}` : ""} · {c.deductsHoliday ? "หักสิทธิ์วันหยุดประเพณี" : "ไม่หักสิทธิ์"}</span>
          <button disabled={busy} className="text-rose-600 hover:underline" onClick={() => { if (window.confirm("ลบรายการนี้?")) call({ action: "remove", branchId: c.branchId, date: c.date }); }}>ลบ</button>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <select className={inp} value={branchId} onChange={(e) => setBranchId(e.target.value)}>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
        <input type="date" className={inp} value={date} onChange={(e) => setDate(e.target.value)} />
        <input className={`${inp} min-w-[10rem] flex-1`} placeholder="เหตุผล (ไม่บังคับ)" value={reason} onChange={(e) => setReason(e.target.value)} />
        <button disabled={busy || !date} className="btn-primary rounded-xl px-4 py-2" onClick={async () => { await call({ action: "add", branchId: Number(branchId), date, reason }); setDate(""); setReason(""); }}>เพิ่มวันที่สาขาปิด</button>
      </div>
    </div>
  );
}
