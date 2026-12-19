"use client";

import { useCallback, useEffect, useState } from "react";
import { apiUrl } from "@/lib/url";

type Cat = { id: number; code: string | null; name: string; alias: string; hidden: boolean; own: boolean; locked: boolean };

export default function CategoriesClient({ branches }: { branches: Array<{ id: number; name: string }> }) {
  const [branchId, setBranchId] = useState(branches[0]?.id ?? 0);
  const [cats, setCats] = useState<Cat[]>([]);
  const [alias, setAlias] = useState<Record<number, string>>({});
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    if (!branchId) return;
    const r = await fetch(apiUrl(`/api/admin/accounta/category-branch?branch_id=${branchId}`), { cache: "no-store" });
    const j = await r.json();
    if (j.ok) { setCats(j.categories); setAlias(Object.fromEntries((j.categories as Cat[]).map((c) => [c.id, c.alias]))); }
  }, [branchId]);
  useEffect(() => { setMsg(null); void load(); }, [load]);

  async function send(body: Record<string, unknown>, okText: string) {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(apiUrl("/api/admin/accounta/category-branch"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ branch_id: branchId, ...body }) });
      const j = await r.json();
      if (!j.ok) { setMsg({ ok: false, text: j.message ?? "ไม่สำเร็จ" }); return; }
      setCats(j.categories); setAlias(Object.fromEntries((j.categories as Cat[]).map((c) => [c.id, c.alias])));
      setMsg({ ok: true, text: okText });
    } catch { setMsg({ ok: false, text: "เชื่อมต่อไม่สำเร็จ ลองอีกครั้ง" }); } finally { setBusy(false); }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {branches.map((b) => <button key={b.id} type="button" className={`chip ${b.id === branchId ? "chip-active" : ""}`} onClick={() => setBranchId(b.id)}>{b.name}</button>)}
      </div>
      {msg && <div className={`rounded-lg px-4 py-2 text-sm border ${msg.ok ? "bg-emerald-50 text-emerald-800 border-emerald-200" : "bg-rose-50 text-rose-800 border-rose-200"}`} role="status">{msg.text}</div>}

      <section className="card space-y-2">
        <h2 className="font-bold text-slate-800">หมวดที่สาขานี้เลือกใช้ได้</h2>
        <div className="overflow-x-auto">
          <table className="data-table is-compact w-full">
            <thead><tr><th>หมวดหมู่ (ชื่อกลาง)</th><th>ชื่อเรียกของสาขานี้</th><th>สถานะ</th></tr></thead>
            <tbody>
              {cats.map((c) => (
                <tr key={c.id} className={c.hidden ? "opacity-60" : ""}>
                  <td className="min-w-[12rem]">{c.name}{c.own && <span className="pill pill-violet ml-2">เฉพาะสาขานี้</span>}{c.locked && <span className="pill pill-slate ml-2">ระบบใช้คำนวณ</span>}</td>
                  <td className="min-w-[12rem]">
                    <div className="flex gap-2">
                      <input className="input w-full min-h-[44px]" value={alias[c.id] ?? ""} placeholder="ใช้ชื่อกลาง" maxLength={80} onChange={(e) => setAlias((a) => ({ ...a, [c.id]: e.target.value }))} />
                      <button type="button" className="btn-sm is-brand min-h-[44px]" disabled={busy || (alias[c.id] ?? "") === c.alias} onClick={() => send({ action: "set", category_id: c.id, alias: alias[c.id] ?? "" }, "บันทึกชื่อเรียกแล้ว")}>บันทึก</button>
                    </div>
                  </td>
                  <td className="whitespace-nowrap">
                    {c.own
                      ? <button type="button" className="btn-sm min-h-[44px]" disabled={busy} onClick={() => send({ action: "remove", category_id: c.id }, "เอาหมวดออกแล้ว")}>เอาหมวดนี้ออก</button>
                      : <button type="button" className={`btn-sm min-h-[44px] ${c.hidden ? "is-ok" : ""}`} disabled={busy || (c.locked && !c.hidden)} title={c.locked ? "หมวดนี้ระบบใช้คำนวณ ซ่อนไม่ได้" : undefined} onClick={() => send({ action: "set", category_id: c.id, hidden: !c.hidden }, c.hidden ? "เปิดใช้หมวดแล้ว" : "ซ่อนหมวดแล้ว")}>{c.hidden ? "เปิดใช้อีกครั้ง" : "ซ่อนจากสาขานี้"}</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-slate-500">การซ่อนมีผลกับใบขอซื้อและบิลใหม่ของสาขานี้เท่านั้น เอกสารที่ลงไปแล้วยังอยู่ในหมวดเดิม</p>
      </section>

      <section className="card space-y-2">
        <h2 className="font-bold text-slate-800">เพิ่มหมวดเฉพาะสาขานี้</h2>
        <div className="flex gap-2 flex-wrap">
          <input className="input flex-1 min-w-[14rem] min-h-[44px]" value={newName} maxLength={80} placeholder="ชื่อหมวดใหม่" onChange={(e) => setNewName(e.target.value)} />
          <button type="button" className="btn-primary min-h-[44px] px-4" disabled={busy || !newName.trim()} onClick={async () => { await send({ action: "create", name: newName }, "เพิ่มหมวดแล้ว"); setNewName(""); }}>เพิ่มหมวด</button>
        </div>
      </section>
    </div>
  );
}
