"use client";

import { useState } from "react";
import { apiUrl } from "@/lib/url";

type Link = { id: number; userId: number; userName: string; employeeCode: string | null; sourceBranchId: number; sourceBranchName: string; targetBranchName: string; effectiveFrom: string; effectiveTo: string | null; note: string | null };
type Person = { userId: number; employeeCode: string | null; name: string; sourceBranches: Array<{ id: number; name: string }> };

export default function SvcLinksClient({ initial }: { initial: Link[] }) {
  const [links, setLinks] = useState(initial);
  const [q, setQ] = useState("");
  const [people, setPeople] = useState<Person[] | null>(null);
  const [pick, setPick] = useState<Person | null>(null);
  const [src, setSrc] = useState(0);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function reload() {
    const r = await fetch(apiUrl("/api/admin/persona/svc-links"), { cache: "no-store" });
    if (r.ok) setLinks((await r.json()).links);
  }
  async function search() {
    setErr(null); setPick(null);
    const r = await fetch(apiUrl(`/api/admin/persona/svc-links?q=${encodeURIComponent(q.trim())}`), { cache: "no-store" });
    setPeople(r.ok ? (await r.json()).people : []);
  }
  async function call(method: string, body?: unknown, qs = "") {
    setBusy(true); setErr(null);
    try {
      const r = await fetch(apiUrl(`/api/admin/persona/svc-links${qs}`), { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.message ?? "ไม่สำเร็จ"); return false; }
      await reload(); return true;
    } finally { setBusy(false); }
  }
  async function add() {
    if (!pick || !src || !from) { setErr("เลือกพนักงาน สาขาต้นทาง และวันที่เริ่มมีผล"); return; }
    if (await call("POST", { userId: pick.userId, sourceBranchId: src, effectiveFrom: from, effectiveTo: to || null, note: note || null })) {
      setPick(null); setPeople(null); setQ(""); setFrom(""); setTo(""); setNote("");
    }
  }
  async function end(l: Link) {
    const d = window.prompt("วันที่สิ้นสุด (ปปปป-ดด-วว)", l.effectiveTo ?? "");
    if (d) await call("PATCH", { id: l.id, effectiveTo: d });
  }
  async function remove(l: Link) {
    if (window.confirm(`ยืนยันการลบรายการของ ${l.employeeCode ?? ""} ${l.userName}?`)) await call("DELETE", undefined, `?id=${l.id}`);
  }

  return (
    <div className="space-y-4">
      <div className="card space-y-3">
        <h2 className="font-bold text-sm">เพิ่มพนักงานผู้ร่วมรับเซอร์วิสชาร์จ</h2>
        <div className="flex gap-2">
          <input className="input flex-1" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void search(); }} placeholder="ค้นหาด้วยรหัสพนักงาน เช่น GAF-05 หรือชื่อ" />
          <button className="btn" onClick={() => void search()} disabled={q.trim().length < 2}>ค้นหา</button>
        </div>
        {people && people.length === 0 && <p className="text-xs text-slate-500">ไม่พบพนักงานของบริษัทอื่นตามคำค้น</p>}
        {people && people.length > 0 && !pick && (
          <ul className="divide-y border rounded-lg">
            {people.map((p) => (
              <li key={p.userId}>
                <button className="w-full text-left px-3 py-2 text-sm hover:bg-slate-50" onClick={() => { setPick(p); setSrc(p.sourceBranches[0]?.id ?? 0); }}>
                  <b>{p.employeeCode ?? "—"}</b> {p.name} <span className="text-xs text-slate-500">· {p.sourceBranches.map((b) => b.name).join(", ")}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {pick && (
          <div className="space-y-2 border rounded-lg p-3 bg-slate-50">
            <p className="text-sm"><b>{pick.employeeCode}</b> {pick.name}</p>
            <div className="grid sm:grid-cols-3 gap-2">
              <label className="text-xs">สาขาต้นทาง (ที่ลงเวลา)
                <select className="input" value={src} onChange={(e) => setSrc(Number(e.target.value))}>
                  {pick.sourceBranches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </label>
              <label className="text-xs">วันที่มีผล<input type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
              <label className="text-xs">วันที่สิ้นสุด (ถ้ามี)<input type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
            </div>
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="หมายเหตุ (ถ้ามี)" maxLength={300} />
            <div className="flex gap-2">
              <button className="btn" onClick={() => void add()} disabled={busy}>บันทึก</button>
              <button className="text-xs text-slate-500 underline" onClick={() => setPick(null)}>ยกเลิก</button>
            </div>
          </div>
        )}
        {err && <p className="text-xs text-rose-600">{err}</p>}
      </div>

      <div className="card overflow-x-auto">
        <h2 className="font-bold text-sm mb-2">รายการที่กำหนดไว้ ({links.length})</h2>
        {links.length === 0 ? <p className="text-xs text-slate-500">ยังไม่มีรายการที่กำหนดไว้</p> : (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-slate-500"><th className="py-1">พนักงาน</th><th>สาขาต้นทาง</th><th>วันที่มีผล</th><th>วันที่สิ้นสุด</th><th>หมายเหตุ</th><th /></tr></thead>
            <tbody>
              {links.map((l) => (
                <tr key={l.id} className="border-t">
                  <td className="py-1.5"><b>{l.employeeCode ?? "—"}</b> {l.userName}</td>
                  <td>{l.sourceBranchName}</td><td>{l.effectiveFrom}</td><td>{l.effectiveTo ?? "ไม่ระบุ"}</td>
                  <td className="text-xs text-slate-500">{l.note}</td>
                  <td className="text-right whitespace-nowrap">
                    <button className="text-xs underline mr-3" onClick={() => void end(l)}>กำหนดวันสิ้นสุด</button>
                    <button className="text-xs underline text-rose-600" onClick={() => void remove(l)}>ลบ</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
