"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import type { Destination, LineEvent } from "@/lib/line-routing";

type Route = { eventKey: string; branchId: number; destinationIds: number[] };
type Person = { id: number; name: string; nick: string | null };
const short = (id: string) => `${id.slice(0, 6)}…${id.slice(-4)}`;

export default function LineDestinationsClient({ destinations, routes, events, branches, people }: { destinations: Destination[]; routes: Route[]; events: LineEvent[]; branches: Array<{ id: number; name: string }>; people: Person[] }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [gid, setGid] = useState(""); const [gname, setGname] = useState("");
  const [uid, setUid] = useState(0);
  const [scope, setScope] = useState<Record<string, number>>({});     // event → 0 = company-wide, else branch id
  const [local, setLocal] = useState<Record<string, number[]>>({});   // "event|branch" → ticked destinations (unsaved view of what was just clicked)

  async function call(method: string, url: string, body?: unknown, ok?: string) {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(apiUrl(url), { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setMsg({ ok: false, text: j.message ?? "ไม่สำเร็จ" }); return false; }
      if (ok) setMsg({ ok: true, text: ok });
      router.refresh();
      return true;
    } finally { setBusy(false); }
  }
  const usable = destinations.filter((d) => d.kind === "user" || d.botIn);
  const routeIds = (ev: string, br: number): number[] => local[`${ev}|${br}`] ?? routes.find((r) => r.eventKey === ev && r.branchId === br)?.destinationIds ?? [];
  async function toggle(ev: string, br: number, id: number) {
    const cur = routeIds(ev, br);
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    setLocal((l) => ({ ...l, [`${ev}|${br}`]: next }));
    await call("PUT", "/api/admin/line-routes", { event_key: ev, branch_id: br, destination_ids: next }, "บันทึกแล้ว");
  }

  return (
    <div className="space-y-4">
      {msg && <div className={`rounded-xl px-3 py-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{msg.text}</div>}

      <section className="card space-y-3">
        <h2 className="font-bold text-slate-800">1. ทะเบียนกลุ่มและบุคคล ({destinations.length})</h2>
        {destinations.length === 0 && <p className="text-sm text-slate-500">ยังไม่มี เชิญบอท NOKHOOK OS PORTAL เข้ากลุ่มไลน์ กลุ่มนั้นจะขึ้นที่นี่เอง</p>}
        <div className="divide-y divide-slate-100">
          {destinations.map((d) => (
            <div key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <input className="input !w-full sm:!w-auto sm:min-w-[12rem] sm:flex-1 !py-1 text-sm" defaultValue={d.name} placeholder="ตั้งชื่อเรียก" aria-label="ชื่อเรียก"
                onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== d.name) void call("PATCH", "/api/admin/line-destinations", { id: d.id, name: v }, "เปลี่ยนชื่อแล้ว"); }} />
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${d.kind === "group" ? "bg-sky-100 text-sky-700" : "bg-violet-100 text-violet-700"}`}>{d.kind === "group" ? "กลุ่ม" : "บุคคล"}</span>
              {d.kind === "group" && <span className={`text-[11px] ${d.botIn ? "text-emerald-700" : "text-rose-600"}`}>{d.botIn ? "บอทอยู่ในกลุ่ม" : "บอทออกจากกลุ่มแล้ว"}</span>}
              <span className="font-mono text-[11px] text-slate-400">{short(d.lineId)}</span>
              <div className="ml-auto flex gap-1.5">
                <button type="button" disabled={busy || (d.kind === "group" && !d.botIn)} className="btn-secondary text-xs" onClick={() => window.confirm("ส่งข้อความทดสอบไปที่นี่?") && call("POST", "/api/admin/line-destinations", { action: "test", id: d.id }, "ส่งข้อความทดสอบแล้ว")}>ทดสอบ</button>
                <button type="button" disabled={busy} className="text-xs text-rose-600 hover:underline" onClick={() => window.confirm(`ลบ "${d.name || short(d.lineId)}" ออกจากทะเบียน? การแจ้งเตือนที่เลือกไว้จะไม่ส่งไปที่นี่อีก`) && call("DELETE", `/api/admin/line-destinations?id=${d.id}`, undefined, "ลบแล้ว")}>ลบ</button>
              </div>
            </div>
          ))}
        </div>
        <div className="grid gap-2 border-t border-slate-100 pt-3 sm:grid-cols-[1fr_1fr_auto]">
          <input className="input" placeholder="Group ID (ขึ้นต้นด้วย C) — ถ้าไม่มีในรายการ" value={gid} onChange={(e) => setGid(e.target.value)} />
          <input className="input" placeholder="ชื่อเรียก เช่น กลุ่มพนักงาน Nama" value={gname} onChange={(e) => setGname(e.target.value)} />
          <button type="button" className="btn-secondary" disabled={busy || !gid.trim()} onClick={async () => { if (await call("POST", "/api/admin/line-destinations", { kind: "group", line_id: gid.trim(), name: gname.trim() }, "เพิ่มกลุ่มแล้ว")) { setGid(""); setGname(""); } }}>+ เพิ่มกลุ่ม</button>
        </div>
        <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
          <select className="input" value={uid} onChange={(e) => setUid(Number(e.target.value))} aria-label="เพิ่มบุคคล">
            <option value={0}>— เพิ่มบุคคลที่เชื่อมไลน์แล้ว —</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.nick && p.nick !== p.name ? `${p.name} (${p.nick})` : p.name}</option>)}
          </select>
          <button type="button" className="btn-secondary" disabled={busy || !uid} onClick={async () => { if (await call("POST", "/api/admin/line-destinations", { kind: "user", user_id: uid }, "เพิ่มบุคคลแล้ว")) setUid(0); }}>+ เพิ่มบุคคล</button>
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="font-bold text-slate-800">2. การแจ้งเตือนไปที่ไหน</h2>
        <p className="text-xs text-slate-500">ติ๊กได้หลายที่ ตั้งไว้ทั้งบริษัทแล้วเลือกสาขาเพื่อตั้งทับเฉพาะสาขานั้นได้ ถ้าไม่ติ๊กอะไรเลย ระบบใช้ค่าเดิมที่เคยตั้งไว้ในแต่ละเมนู</p>
        {events.map((ev) => {
          const br = scope[ev.key] ?? 0;
          const ids = routeIds(ev.key, br);
          const companyIds = routeIds(ev.key, 0);
          return (
            <div key={ev.key} className="card space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div><div className="font-semibold text-slate-800">{ev.label} <span className="ml-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500">{ev.module}</span></div>
                  <div className="text-xs text-slate-500">{ev.hint}</div></div>
                <select className="input !w-auto !py-1 text-sm" value={br} onChange={(e) => setScope({ ...scope, [ev.key]: Number(e.target.value) })} aria-label="ขอบเขต">
                  <option value={0}>ทั้งบริษัท</option>{branches.map((b) => <option key={b.id} value={b.id}>เฉพาะ {b.name}</option>)}
                </select>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {usable.length === 0 && <span className="text-xs text-slate-400">ยังไม่มีปลายทางในทะเบียน</span>}
                {usable.map((d) => (
                  <label key={d.id} className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm ${ids.includes(d.id) ? "border-violet-600 bg-violet-50 text-violet-800" : "border-slate-200 text-slate-600"}`}>
                    <input type="checkbox" className="h-4 w-4" checked={ids.includes(d.id)} disabled={busy} onChange={() => toggle(ev.key, br, d.id)} />
                    {d.name || short(d.lineId)}
                  </label>
                ))}
              </div>
              <div className="text-[11px] text-slate-500">
                {ids.length > 0 ? `ตั้งแล้ว ${ids.length} ที่` : br === 0 ? "ยังไม่ได้ตั้ง — ใช้ค่าเดิมของระบบ" : companyIds.length > 0 ? "ยังไม่ได้ตั้งเฉพาะสาขานี้ — ใช้ค่าของทั้งบริษัท" : "ยังไม่ได้ตั้ง — ใช้ค่าเดิมของระบบ"}
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
