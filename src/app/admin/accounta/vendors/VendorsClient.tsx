"use client";

import { useState } from "react";
import { apiUrl } from "@/lib/url";
import { humanizeApiError } from "@/lib/error-messages";
import { useConfirm } from "@/app/components/useConfirm";

type Vendor = { id: number; name: string; tax_id: string | null; category: string | null; needs_review: number; line_group_id: string | null };

type SimVendor = { id: number; name: string; tax_id: string | null; category: string | null; line_group_id: string | null; reg_status: string | null; usage: { bills: number; items: number; prs: number } };
type SimGroup = { vendors: SimVendor[]; suggestedKeepId: number; reasons: string[] };
type MergeLog = { id: number; keepName: string; mergedName: string; summary: string; mergedAt: string; undone: boolean };

export default function VendorsClient({ initialVendors, initialGroups, initialMerges }: { initialVendors: Vendor[]; initialGroups: SimGroup[]; initialMerges: MergeLog[] }) {
  const { confirm, ConfirmDialog } = useConfirm();
  const [vendors, setVendors] = useState<Vendor[]>(initialVendors);
  // duplicate vendors: the owner picks the right one per group, then confirms with the PIN
  const [groups, setGroups] = useState<SimGroup[]>(initialGroups);
  const [merges, setMerges] = useState<MergeLog[]>(initialMerges);
  const [keep, setKeep] = useState<Record<number, number>>({});
  const [pinFor, setPinFor] = useState<{ kind: "merge"; gi: number } | { kind: "undo"; id: number } | null>(null);
  const [pin, setPin] = useState("");
  async function runMerge() {
    if (!pinFor) return;
    const body = pinFor.kind === "merge"
      ? (() => { const g = groups[pinFor.gi]; const k = keep[pinFor.gi] ?? g.suggestedKeepId; return { action: "merge", keep_id: k, merge_ids: g.vendors.filter((x) => x.id !== k).map((x) => x.id), pin }; })()
      : { action: "undo", merge_id: pinFor.id, pin };
    setBusy(true); setErr(null);
    try {
      const res = await fetch(apiUrl("/api/accounta/vendors/merge"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setErr(j.message ?? humanizeApiError(j, "ไม่สำเร็จ")); return; }
      setVendors(j.vendors); setGroups(j.groups); setMerges(j.merges); setKeep({}); setPinFor(null); setPin("");
    } finally { setBusy(false); }
  }
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // add form
  const [name, setName] = useState("");
  const [taxId, setTaxId] = useState("");
  const [category, setCategory] = useState("");
  const [grp, setGrp] = useState("");

  // inline edit
  const [editId, setEditId] = useState<number | null>(null);
  const [eName, setEName] = useState("");
  const [eTax, setETax] = useState("");
  const [eCat, setECat] = useState("");
  const [eGrp, setEGrp] = useState("");

  async function call(method: "POST" | "PATCH" | "DELETE", body?: Record<string, unknown>, qs?: string) {
    setBusy(true); setErr(null);
    try {
      const res = await fetch(apiUrl(`/api/accounta/vendors${qs ?? ""}`), {
        method, headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setErr(humanizeApiError(j, "บันทึกไม่สำเร็จ")); return false; }
      if (j.vendors) setVendors(j.vendors);
      return true;
    } finally { setBusy(false); }
  }

  async function add() {
    if (!name.trim()) return;
    if (await call("POST", { name: name.trim(), tax_id: taxId.trim() || null, category: category.trim() || null, line_group_id: grp.trim() || null })) {
      setName(""); setTaxId(""); setCategory(""); setGrp("");
    }
  }
  function startEdit(v: Vendor) {
    setEditId(v.id); setEName(v.name); setETax(v.tax_id ?? ""); setECat(v.category ?? ""); setEGrp(v.line_group_id ?? "");
  }
  async function saveEdit(id: number) {
    if (!eName.trim()) return;
    if (await call("PATCH", { id, name: eName.trim(), tax_id: eTax.trim() || null, category: eCat.trim() || null, line_group_id: eGrp.trim() || null })) {
      setEditId(null);
    }
  }
  async function remove(v: Vendor) {
    const ok = await confirm({
      title: "ลบคู่ค้า", variant: "danger", confirmLabel: "ลบ", cancelLabel: "ยกเลิก",
      body: <>ลบ <b>{v.name}</b> ออกจากรายชื่อคู่ค้า? บิลเก่ายังคงชื่อร้านเดิมไว้</>
    });
    if (ok === null) return;
    await call("DELETE", undefined, `?id=${v.id}`);
  }

  const filtered = vendors.filter((v) =>
    !q.trim() || v.name.toLowerCase().includes(q.toLowerCase()) || (v.tax_id ?? "").includes(q.trim()));

  return (
    <div className="space-y-4">
      {ConfirmDialog}
      {err && <p className="text-sm text-rose-600">{err}</p>}

      {/* Duplicates (owner 2026-12-07) */}
      {groups.length > 0 && (
        <div className="card space-y-3 !border-amber-300">
          <div>
            <div className="text-sm font-bold text-amber-800">พบ vendor ชื่อคล้ายกัน {groups.length} กลุ่ม</div>
            <p className="text-[11px] text-slate-500">เลือกอันที่ถูกต้องไว้ 1 อัน แล้วกด “รวม” — ที่เหลือจะถูกรวมเข้าอันนั้น (สินค้า PR PO และชื่อในบิลย้อนหลังเปลี่ยนเป็นชื่อที่ถูก) ไม่ลบทิ้งและย้อนกลับได้</p>
          </div>
          {groups.map((g, gi) => {
            const k = keep[gi] ?? g.suggestedKeepId;
            return (
              <div key={gi} className="rounded-lg border border-slate-200 p-2 space-y-1.5">
                <div className="text-[11px] text-slate-400">{g.reasons.join(" · ")}</div>
                {g.vendors.map((x) => (
                  <label key={x.id} className={`flex items-start gap-2 rounded px-2 py-1 cursor-pointer ${k === x.id ? "bg-emerald-50" : ""}`}>
                    <input type="radio" name={`keep-${gi}`} checked={k === x.id} onChange={() => setKeep((m) => ({ ...m, [gi]: x.id }))} className="mt-1" />
                    <span className="text-sm">
                      <b>{x.name}</b>{x.id === g.suggestedKeepId && <span className="text-[10px] ml-1 text-emerald-700">แนะนำ</span>}
                      <span className="block text-[11px] text-slate-500">{x.tax_id ? `เลขภาษี ${x.tax_id}` : "ไม่มีเลขภาษี"} · บิล {x.usage.bills} · สินค้า {x.usage.items} · PR {x.usage.prs}{x.line_group_id ? " · มีกลุ่ม LINE" : ""}</span>
                    </span>
                  </label>
                ))}
                <button type="button" disabled={busy} onClick={() => { setPin(""); setPinFor({ kind: "merge", gi }); }} className="btn-primary text-xs disabled:opacity-50">
                  รวม {g.vendors.length - 1} รายการเข้า “{g.vendors.find((x) => x.id === k)?.name}”
                </button>
              </div>
            );
          })}
        </div>
      )}
      {pinFor && (
        <div className="card space-y-2 !border-brand">
          <div className="text-sm font-semibold text-slate-800">{pinFor.kind === "merge" ? "ยืนยันการรวม vendor ด้วย PIN" : "ยืนยันการย้อนกลับด้วย PIN"}</div>
          <div className="flex gap-2 items-center">
            <input className="input !w-32" type="password" inputMode="numeric" maxLength={4} placeholder="PIN 4 หลัก" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
            <button type="button" disabled={busy || pin.length !== 4} onClick={runMerge} className="btn-primary text-xs disabled:opacity-50">ยืนยัน</button>
            <button type="button" disabled={busy} onClick={() => setPinFor(null)} className="btn-secondary text-xs">ยกเลิก</button>
          </div>
        </div>
      )}
      {merges.length > 0 && (
        <details className="card text-sm">
          <summary className="cursor-pointer text-slate-600">ประวัติการรวม vendor ({merges.length})</summary>
          <div className="mt-2 space-y-1">
            {merges.map((m) => (
              <div key={m.id} className="flex items-center justify-between gap-2 text-[12px] border-t border-slate-100 pt-1">
                <span className={m.undone ? "text-slate-400 line-through" : "text-slate-700"}>{m.mergedName} → <b>{m.keepName}</b> · {m.summary} · {m.mergedAt.slice(0, 10)}</span>
                {!m.undone && <button type="button" disabled={busy} onClick={() => { setPin(""); setPinFor({ kind: "undo", id: m.id }); }} className="text-rose-500 hover:underline shrink-0">ย้อนกลับ</button>}
              </div>
            ))}
          </div>
        </details>
      )}

      {/* Add */}
      <div className="card space-y-2">
        <div className="text-sm font-bold text-slate-800">เพิ่มคู่ค้า</div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <input className="input sm:col-span-1" value={name} placeholder="ชื่อบริษัท / ร้าน"
            onChange={(e) => setName(e.target.value)} />
          <input className="input" value={taxId} inputMode="numeric" maxLength={20} placeholder="เลขผู้เสียภาษี 13 หลัก"
            onChange={(e) => setTaxId(e.target.value)} />
          <input className="input" value={category} placeholder="หมวดเริ่มต้น (ถ้ามี)"
            onChange={(e) => setCategory(e.target.value)} />
        </div>
        <input className="input font-mono" value={grp} maxLength={33} placeholder="LINE Group ID ของซัพพลายเออร์ (C… ที่นกฮูกตอบในกลุ่ม) — ว่าง = ไม่แจ้ง"
          onChange={(e) => setGrp(e.target.value)} />
        <button type="button" onClick={add} disabled={busy || !name.trim()}
          className="btn-primary text-sm disabled:opacity-50">+ เพิ่มคู่ค้า</button>
      </div>

      <input className="input" value={q} placeholder="ค้นหาชื่อ / เลขผู้เสียภาษี" onChange={(e) => setQ(e.target.value)} />

      {filtered.length === 0 ? (
        <div className="card text-center py-8 text-slate-400 text-sm">{vendors.length === 0 ? "ยังไม่มีคู่ค้า" : "ไม่พบคู่ค้าที่ค้นหา"}</div>
      ) : (
        <div className="card p-0 divide-y divide-slate-50">
          {filtered.map((v) => (
            <div key={v.id} className="px-3 py-2">
              {editId === v.id ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input className="input" value={eName} onChange={(e) => setEName(e.target.value)} placeholder="ชื่อ" />
                    <input className="input" value={eTax} inputMode="numeric" onChange={(e) => setETax(e.target.value)} placeholder="เลขผู้เสียภาษี" />
                    <input className="input" value={eCat} onChange={(e) => setECat(e.target.value)} placeholder="หมวด" />
                  </div>
                  <input className="input font-mono" value={eGrp} maxLength={33} onChange={(e) => setEGrp(e.target.value)} placeholder="LINE Group ID ซัพพลายเออร์ (C…)" />
                  <div className="flex gap-2">
                    <button type="button" onClick={() => saveEdit(v.id)} disabled={busy || !eName.trim()} className="btn-primary text-xs disabled:opacity-50">บันทึก</button>
                    <button type="button" onClick={() => setEditId(null)} disabled={busy} className="btn-secondary text-xs">ยกเลิก</button>
                  </div>
                </div>
              ) : (
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-800 flex items-center gap-1.5 flex-wrap">
                      {v.name}
                      {!!v.needs_review && <span className="text-[10px] font-normal bg-amber-50 text-amber-700 border border-amber-200 rounded-full px-1.5 py-px">รอตรวจ</span>}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {v.tax_id ? `เลขภาษี ${v.tax_id}` : "ยังไม่มีเลขภาษี"}{v.category ? ` · ${v.category}` : ""}{v.line_group_id ? " · แจ้ง LINE กลุ่ม" : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <button type="button" onClick={() => startEdit(v)} disabled={busy} className="text-xs text-slate-500 hover:text-brand">แก้ไข</button>
                    <button type="button" onClick={() => remove(v)} disabled={busy} className="text-xs text-rose-500 hover:underline">ลบออก</button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
