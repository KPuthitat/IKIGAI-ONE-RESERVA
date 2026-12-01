"use client";

import { useEffect, useMemo, useState } from "react";
import { apiUrl } from "@/lib/url";

type Link = { id: number; userId: number; userName: string; employeeCode: string | null; sourceBranchId: number; sourceBranchName: string; targetBranchName: string; effectiveFrom: string; effectiveTo: string | null; note: string | null };
type Person = { userId: number; employeeCode: string | null; name: string; sourceBranches: Array<{ id: number; name: string }> };

const firstOfMonth = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 8) + "01";

// รายชื่อพนักงานต่างบริษัทแสดงทันที ติ๊กเลือกได้หลายคน ใช้วันที่มีผลเดียวกัน (ค่าเริ่มต้น = วันที่ 1 ของเดือนปัจจุบัน)
export default function SvcLinksClient({ initial }: { initial: Link[] }) {
  const [links, setLinks] = useState(initial);
  const [people, setPeople] = useState<Person[] | null>(null);
  const [filter, setFilter] = useState("");
  const [chosen, setChosen] = useState<Record<number, number>>({});   // userId → source branch id
  const [from, setFrom] = useState(firstOfMonth());
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function reload() {
    const r = await fetch(apiUrl("/api/admin/persona/svc-links"), { cache: "no-store" });
    if (r.ok) setLinks((await r.json()).links);
  }
  useEffect(() => {
    fetch(apiUrl("/api/admin/persona/svc-links?q="), { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { people: [] })).then((j) => setPeople(j.people)).catch(() => setPeople([]));
  }, []);

  const activeIds = useMemo(() => new Set(links.filter((l) => !l.effectiveTo || l.effectiveTo >= from).map((l) => l.userId)), [links, from]);
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (people ?? []).filter((p) => !activeIds.has(p.userId) && (!q || `${p.employeeCode ?? ""} ${p.name} ${p.sourceBranches.map((b) => b.name).join(" ")}`.toLowerCase().includes(q)));
  }, [people, filter, activeIds]);
  const ids = Object.keys(chosen).map(Number);

  function toggle(p: Person) {
    setChosen((c) => { const n = { ...c }; if (n[p.userId]) delete n[p.userId]; else n[p.userId] = p.sourceBranches[0]?.id ?? 0; return n; });
  }

  async function addAll() {
    if (ids.length === 0 || !from) return;
    setBusy(true); setMsg(null);
    const failed: string[] = [];
    let done = 0;
    for (const uid of ids) {
      const p = people?.find((x) => x.userId === uid);
      const r = await fetch(apiUrl("/api/admin/persona/svc-links"), { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: uid, sourceBranchId: chosen[uid], effectiveFrom: from, effectiveTo: to || null, note: note || null }) });
      if (r.ok) done++; else failed.push(`${p?.employeeCode ?? ""} ${p?.name ?? uid}: ${(await r.json().catch(() => ({}))).message ?? "ไม่สำเร็จ"}`);
    }
    await reload();
    setChosen({});
    setBusy(false);
    setMsg(failed.length ? { ok: false, text: `เพิ่มสำเร็จ ${done} คน ไม่สำเร็จ ${failed.length} คน — ${failed.join("; ")}` } : { ok: true, text: `เพิ่มผู้ร่วมรับเซอร์วิสชาร์จ ${done} คน เรียบร้อยแล้ว` });
  }
  async function act(method: string, body?: unknown, qs = "") {
    setBusy(true); setMsg(null);
    const r = await fetch(apiUrl(`/api/admin/persona/svc-links${qs}`), { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: j.message ?? "ดำเนินการไม่สำเร็จ" }); return; }
    await reload();
  }
  async function end(l: Link) { const d = window.prompt("วันที่สิ้นสุด (ปปปป-ดด-วว)", l.effectiveTo ?? ""); if (d) await act("PATCH", { id: l.id, effectiveTo: d }); }
  async function remove(l: Link) { if (window.confirm(`ยืนยันการลบรายการของ ${l.employeeCode ?? ""} ${l.userName}?`)) await act("DELETE", undefined, `?id=${l.id}`); }

  return (
    <div className="space-y-4">
      <div className="card space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="font-bold text-sm">เลือกพนักงานผู้ร่วมรับเซอร์วิสชาร์จ</h2>
          <input className="input !w-64" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="กรองด้วยรหัส / ชื่อ / สาขา" />
        </div>
        {people == null ? <p className="text-xs text-slate-500">กำลังโหลดรายชื่อ…</p>
          : shown.length === 0 ? <p className="text-xs text-slate-500">ไม่พบพนักงานของบริษัทอื่นที่สามารถเพิ่มได้</p>
          : (
            <ul className="divide-y border rounded-lg max-h-80 overflow-y-auto">
              {shown.map((p) => (
                <li key={p.userId} className="px-3 py-2 flex items-center gap-3 text-sm">
                  <input type="checkbox" checked={!!chosen[p.userId]} onChange={() => toggle(p)} aria-label={`เลือก ${p.name}`} />
                  <span className="flex-1"><b>{p.employeeCode ?? "—"}</b> {p.name}</span>
                  {p.sourceBranches.length > 1 && chosen[p.userId]
                    ? <select className="input !w-auto !py-1 text-xs" value={chosen[p.userId]} onChange={(e) => setChosen((c) => ({ ...c, [p.userId]: Number(e.target.value) }))}>
                        {p.sourceBranches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                      </select>
                    : <span className="text-xs text-slate-500">{p.sourceBranches.map((b) => b.name).join(", ")}</span>}
                </li>
              ))}
            </ul>
          )}
        {ids.length > 0 && (
          <div className="space-y-2 border rounded-lg p-3 bg-slate-50">
            <div className="grid sm:grid-cols-3 gap-2">
              <label className="text-xs">วันที่มีผล<input type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
              <label className="text-xs">วันที่สิ้นสุด (ถ้ามี)<input type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
              <label className="text-xs">หมายเหตุ (ถ้ามี)<input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></label>
            </div>
            <button className="btn-primary" onClick={() => void addAll()} disabled={busy || !from}>{busy ? "กำลังบันทึก…" : `เพิ่มที่เลือก (${ids.length} คน)`}</button>
          </div>
        )}
        {msg && <p className={`text-xs ${msg.ok ? "text-emerald-700" : "text-rose-600"}`}>{msg.text}</p>}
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
