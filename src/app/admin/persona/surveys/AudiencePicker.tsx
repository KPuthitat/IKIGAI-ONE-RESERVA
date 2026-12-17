"use client";

import { useMemo, useState } from "react";

export type Person = { id: number; name: string; nickname: string | null; jobTitle: string; branchIds: number[] };
type Branch = { id: number; name: string };

// Who a survey goes to — picked like a meeting invite (owner 2026-12-17): everyone, a whole branch, a whole position, or single people.
export default function AudiencePicker({ people, branches, value, onChange }: { people: Person[]; branches: Branch[]; value: Set<number>; onChange: (next: Set<number>) => void }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const allIds = useMemo(() => people.map((p) => p.id), [people]);
  const byBranch = useMemo(() => branches.map((b) => ({ key: `b${b.id}`, label: b.name, ids: people.filter((p) => p.branchIds.includes(b.id)).map((p) => p.id) })).filter((g) => g.ids.length > 0), [people, branches]);
  const byJob = useMemo(() => {
    const m = new Map<string, number[]>();
    for (const p of people) m.set(p.jobTitle, [...(m.get(p.jobTitle) ?? []), p.id]);
    return Array.from(m.entries()).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).map(([label, ids]) => ({ key: `j${label}`, label, ids }));
  }, [people]);
  const has = (ids: number[]) => ids.length > 0 && ids.every((id) => value.has(id));
  const toggle = (ids: number[]) => { const n = new Set(value); if (has(ids)) ids.forEach((id) => n.delete(id)); else ids.forEach((id) => n.add(id)); onChange(n); };
  const shown = people.filter((p) => !q.trim() || `${p.name} ${p.nickname ?? ""} ${p.jobTitle}`.toLowerCase().includes(q.trim().toLowerCase()));
  const chip = (active: boolean) => `min-h-[40px] rounded-full border px-3.5 py-1.5 text-sm font-medium transition ${active ? "border-teal-500 bg-teal-50 text-teal-800" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`;

  return (
    <div className="space-y-3 rounded-2xl border border-slate-200 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-[13px] font-semibold text-slate-600">ส่งให้ใคร</span>
        <span className={`text-sm font-semibold ${value.size ? "text-teal-700" : "text-rose-600"}`}>เลือกแล้ว {value.size} จาก {people.length} คน</span>
      </div>
      <div className="space-y-2">
        <div>
          <div className="mb-1 text-xs text-slate-400">ทั้งหมด</div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={chip(has(allIds))} onClick={() => toggle(allIds)}>พนักงานทุกคน ({allIds.length})</button>
            <button type="button" className={chip(value.size === 0)} onClick={() => onChange(new Set())}>ล้างทั้งหมด</button>
          </div>
        </div>
        {byBranch.length > 0 && (
          <div>
            <div className="mb-1 text-xs text-slate-400">รายสาขา</div>
            <div className="flex flex-wrap gap-2">{byBranch.map((g) => <button key={g.key} type="button" className={chip(has(g.ids))} onClick={() => toggle(g.ids)}>{g.label} ({g.ids.length})</button>)}</div>
          </div>
        )}
        {byJob.length > 0 && (
          <div>
            <div className="mb-1 text-xs text-slate-400">ตามตำแหน่ง</div>
            <div className="flex flex-wrap gap-2">{byJob.map((g) => <button key={g.key} type="button" className={chip(has(g.ids))} onClick={() => toggle(g.ids)}>{g.label} ({g.ids.length})</button>)}</div>
          </div>
        )}
      </div>
      <div>
        <button type="button" className="btn-sm" onClick={() => setOpen((v) => !v)}>{open ? "ซ่อนรายชื่อ" : "เลือกรายคน"}</button>
        {open && (
          <div className="mt-3 space-y-2">
            <input className="input w-full" placeholder="ค้นหาชื่อ ชื่อเล่น หรือตำแหน่ง" value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="grid max-h-72 gap-1 overflow-y-auto rounded-2xl border border-slate-100 p-2 sm:grid-cols-2">
              {shown.map((p) => (
                <label key={p.id} className={`flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-sm ${value.has(p.id) ? "bg-teal-50" : "hover:bg-slate-50"}`}>
                  <input type="checkbox" className="h-5 w-5 accent-teal-600" checked={value.has(p.id)} onChange={() => toggle([p.id])} />
                  <span className="min-w-0"><span className="block truncate text-slate-800">{p.name}{p.nickname ? ` (${p.nickname})` : ""}</span><span className="block truncate text-xs text-slate-400">{p.jobTitle}</span></span>
                </label>
              ))}
              {shown.length === 0 && <p className="p-3 text-sm text-slate-400">ไม่พบรายชื่อ</p>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
