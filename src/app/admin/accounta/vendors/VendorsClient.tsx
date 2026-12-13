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
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  // duplicate vendors (owner 2026-12-07): the owner ticks which ones to merge, picks the one to keep, may type the final name, then confirms with the PIN
  const [groups, setGroups] = useState<SimGroup[]>(initialGroups);
  const [merges, setMerges] = useState<MergeLog[]>(initialMerges);
  const [off, setOff] = useState<Record<string, Record<number, boolean>>>({});     // un-ticked vendors per box (default: all ticked)
  const [keepSel, setKeepSel] = useState<Record<string, number>>({});
  const [nameSel, setNameSel] = useState<Record<string, string>>({});               // typed final name (default: the kept vendor's name)
  const [manual, setManual] = useState<Record<number, boolean>>({});                // vendors ticked in the main list for a hand-picked merge
  const [manualBox, setManualBox] = useState<SimGroup | null>(null);
  const [pickQ, setPickQ] = useState<Record<string, string>>({});                 // search text of the 'pick the vendor to merge into' box
  const [pinFor, setPinFor] = useState<{ kind: "merge"; key: string } | { kind: "undo"; id: number } | null>(null);
  const [pin, setPin] = useState("");
  const boxOf = (key: string): SimGroup | null => key === "manual" ? manualBox : (groups[Number(key)] ?? null);
  const chosen = (key: string, g: SimGroup) => g.vendors.filter((x) => !off[key]?.[x.id]);
  const keeperOf = (key: string, g: SimGroup) => { const c = chosen(key, g); return c.find((x) => x.id === (keepSel[key] ?? g.suggestedKeepId)) ?? c[0]; };
  const finalNameOf = (key: string, g: SimGroup) => nameSel[key] ?? keeperOf(key, g)?.name ?? "";
  async function openManual() {
    const ids = Object.keys(manual).filter((k) => manual[Number(k)]).map(Number);
    if (ids.length < 1) return;
    setBusy(true); setErr(null);
    try {
      const res = await fetch(apiUrl("/api/accounta/vendors/merge"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "preview", ids }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok || !Array.isArray(j.vendors) || j.vendors.length < 1) { setErr("เปิดรายการที่เลือกไม่ได้"); return; }
      const vs = j.vendors as SimVendor[];
      const score = (v: SimVendor) => (v.tax_id ? 1000 : 0) + v.usage.bills + v.usage.items * 3 + v.usage.prs * 3;
      setManualBox({ vendors: vs, suggestedKeepId: [...vs].sort((x, y) => score(y) - score(x))[0].id, reasons: ["เลือกเอง"] });
      setOff((o) => ({ ...o, manual: {} })); setKeepSel((k) => { const n = { ...k }; delete n.manual; return n; }); setNameSel((k) => { const n = { ...k }; delete n.manual; return n; });
    } finally { setBusy(false); }
  }
  // The right vendor is not in this box (a wrong suggestion, or ticked rows that belong to some other vendor): pick it from ALL vendors of the branch.
  // It joins the box as the vendor to keep; the ticked ones are merged into it.
  async function addTarget(key: string, targetId: number) {
    const g = boxOf(key); if (!g) return;
    const ids = Array.from(new Set([...g.vendors.map((x) => x.id), targetId]));
    setBusy(true); setErr(null);
    try {
      const res = await fetch(apiUrl("/api/accounta/vendors/merge"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "preview", ids }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok || !Array.isArray(j.vendors)) { setErr("เลือก vendor ปลายทางไม่สำเร็จ"); return; }
      const ng: SimGroup = { ...g, vendors: j.vendors as SimVendor[], suggestedKeepId: targetId };
      if (key === "manual") setManualBox(ng); else setGroups((gs) => gs.map((x, i) => (String(i) === key ? ng : x)));
      setKeepSel((k) => ({ ...k, [key]: targetId }));
      setNameSel((n) => { const m = { ...n }; delete m[key]; return m; });
      setOff((o) => ({ ...o, [key]: {} })); setPickQ((q) => ({ ...q, [key]: "" }));
    } finally { setBusy(false); }
  }
  // "not duplicates — keep separate": remembered, the ticked vendors are never offered for merging together again
  async function ignoreBox(key: string) {
    const g = boxOf(key); if (!g) return;
    const ids = chosen(key, g).map((x) => x.id);
    if (ids.length < 2) return;
    setBusy(true); setErr(null);
    try {
      const res = await fetch(apiUrl("/api/accounta/vendors/merge"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "ignore", ids }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setErr(j.message ?? humanizeApiError(j, "ไม่สำเร็จ")); return; }
      setGroups(j.groups); setMerges(j.merges); setOff({}); setKeepSel({}); setNameSel({}); setManualBox(null); setManual({});
      setInfo(`จำไว้แล้ว: ${ids.length} รายการนี้เป็นคนละราย (เช่น คนละสาขา) จะไม่เสนอให้รวมกันอีก`);
    } finally { setBusy(false); }
  }
  async function runMerge() {
    if (!pinFor) return;
    const kind: "merge" | "undo" = pinFor.kind;
    let body: Record<string, unknown>;
    if (pinFor.kind === "merge") {
      const g = boxOf(pinFor.key); if (!g) return;
      const keeper = keeperOf(pinFor.key, g); if (!keeper) return;
      const fn = finalNameOf(pinFor.key, g).trim();
      body = { action: "merge", keep_id: keeper.id, merge_ids: chosen(pinFor.key, g).filter((x) => x.id !== keeper.id).map((x) => x.id), final_name: fn && fn !== keeper.name ? fn : null, pin };
    } else body = { action: "undo", merge_id: pinFor.id, pin };
    setBusy(true); setErr(null);
    try {
      const res = await fetch(apiUrl("/api/accounta/vendors/merge"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setErr(j.message ?? humanizeApiError(j, "ไม่สำเร็จ")); return; }
      setVendors(j.vendors); setGroups(j.groups); setMerges(j.merges); setOff({}); setKeepSel({}); setNameSel({}); setManual({}); setManualBox(null); setPinFor(null); setPin("");
      setInfo(kind === "merge" ? `รวมแล้ว ${j.merged ?? ""} รายการ — เปลี่ยนชื่อ/ที่อ้างถึง ${j.changed ?? 0} จุดในระบบ (ดูและย้อนกลับได้ที่ “ประวัติการรวม vendor”)` : "ย้อนกลับแล้ว");
    } finally { setBusy(false); }
  }
  // one merge box (a detected group or a hand-picked set). A render function, not a component: typing in it must not remount it.
  function mergeBox(key: string, g: SimGroup, title: string) {
    const c = chosen(key, g), keeper = keeperOf(key, g), fn = finalNameOf(key, g);
    return (
      <div key={key} className="rounded-lg border border-slate-200 p-2 space-y-1.5">
        <div className="text-[11px] text-slate-400">{title}</div>
        {g.vendors.map((x) => {
          const on = !off[key]?.[x.id];
          return (
            <div key={x.id} className={`flex items-start gap-2 rounded px-2 py-1 ${on ? (keeper?.id === x.id ? "bg-emerald-50" : "") : "opacity-50"}`}>
              <input type="checkbox" checked={on} title="รวมรายการนี้" onChange={(e) => setOff((o) => ({ ...o, [key]: { ...(o[key] ?? {}), [x.id]: !e.target.checked } }))} className="mt-1" />
              <span className="text-sm flex-1 min-w-0">
                <b className="break-words">{x.name}</b>{x.id === g.suggestedKeepId && <span className="text-[10px] ml-1 text-emerald-700">แนะนำ</span>}
                <span className="block text-[11px] text-slate-500">{x.tax_id ? `เลขภาษี ${x.tax_id}` : "ไม่มีเลขภาษี"} · บิล {x.usage.bills} · สินค้า {x.usage.items} · ใบขอซื้อ {x.usage.prs}{x.line_group_id ? " · มีกลุ่ม LINE" : ""}</span>
              </span>
              {on && <label className="text-[11px] text-slate-500 shrink-0 flex items-center gap-1"><input type="radio" name={`keep-${key}`} checked={keeper?.id === x.id} onChange={() => { setKeepSel((k) => ({ ...k, [key]: x.id })); setNameSel((n) => { const m = { ...n }; delete m[key]; return m; }); }} />เก็บอันนี้</label>}
            </div>
          );
        })}
        <div className="rounded-lg border border-dashed border-slate-300 p-2 space-y-1">
          <div className="text-[11px] text-slate-500">ตัวที่ถูกต้องไม่อยู่ในรายการนี้? ค้นหา vendor จากทั้งระบบเพื่อใช้เป็นปลายทาง (ที่ติ๊กไว้จะถูกรวมเข้าตัวนั้น)</div>
          <input className="input" value={pickQ[key] ?? ""} placeholder="พิมพ์ชื่อ vendor ในระบบ…" onChange={(e) => setPickQ((q) => ({ ...q, [key]: e.target.value }))} />
          {(pickQ[key] ?? "").trim() && (
            <div className="max-h-44 overflow-y-auto divide-y divide-slate-100 rounded border border-slate-200 bg-white">
              {vendors.filter((v) => !g.vendors.some((x) => x.id === v.id) && v.name.toLowerCase().includes((pickQ[key] ?? "").trim().toLowerCase())).slice(0, 8).map((v) => (
                <button key={v.id} type="button" disabled={busy} onClick={() => addTarget(key, v.id)} className="w-full text-left px-2 py-1.5 text-sm hover:bg-emerald-50">
                  {v.name}<span className="text-[11px] text-slate-400"> · {v.tax_id ? `เลขภาษี ${v.tax_id}` : "ไม่มีเลขภาษี"}</span>
                </button>
              ))}
              {vendors.filter((v) => !g.vendors.some((x) => x.id === v.id) && v.name.toLowerCase().includes((pickQ[key] ?? "").trim().toLowerCase())).length === 0 && <div className="px-2 py-1.5 text-[11px] text-slate-400">ไม่พบ vendor ชื่อนี้</div>}
            </div>
          )}
        </div>
        {c.length >= 2 ? (
          <>
            <div>
              <div className="text-[11px] text-slate-500 mb-0.5">รวมเป็นชื่อ (แก้ได้ — ชื่อนี้จะถูกใช้ในสินค้าใบขอซื้อ/ใบสั่งซื้อบิล และทุกจุดที่ใช้ vendor เหล่านี้)</div>
              <input className="input" value={fn} maxLength={200} onChange={(e) => setNameSel((n) => ({ ...n, [key]: e.target.value }))} />
            </div>
            <button type="button" disabled={busy || !fn.trim()} onClick={() => { setPin(""); setPinFor({ kind: "merge", key }); }} className="btn-primary text-xs disabled:opacity-50">
              รวม {c.length} รายการเป็น “{fn.trim()}”
            </button>
            <button type="button" disabled={busy} onClick={() => ignoreBox(key)} className="ml-2 text-xs text-slate-500 hover:text-brand underline" title="เช่น บริษัทเดียวกันแต่คนละสาขา — แยกเก็บ ไม่เสนอให้รวมอีก">
              ไม่ใช่ตัวซ้ำ — แยกเก็บ ({c.length})
            </button>
            {pinFor?.kind === "merge" && pinFor.key === key && (
              <div ref={(el) => { if (el) el.scrollIntoView({ block: "nearest", behavior: "smooth" }); }} className="rounded-lg border-2 border-brand bg-white p-2 space-y-1.5">
                <div className="text-sm font-semibold text-slate-800">ใส่ PIN 4 หลักเพื่อยืนยันการรวม {c.length} รายการเป็น “{fn.trim()}”</div>
                <div className="flex gap-2 items-center">
                  <input autoFocus className="input !w-32" type="password" inputMode="numeric" maxLength={4} placeholder="PIN 4 หลัก" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
                    onKeyDown={(e) => { if (e.key === "Enter" && pin.length === 4 && !busy) { e.preventDefault(); void runMerge(); } else if (e.key === "Escape") setPinFor(null); }} />
                  <button type="button" disabled={busy || pin.length !== 4} onClick={runMerge} className="btn-primary text-xs disabled:opacity-50">{busy ? "กำลังรวม…" : "ยืนยัน"}</button>
                  <button type="button" disabled={busy} onClick={() => setPinFor(null)} className="btn-secondary text-xs">ยกเลิก</button>
                </div>
                {err && <div className="text-xs text-rose-600">{err}</div>}
              </div>
            )}
          </>
        ) : <div className="text-[11px] text-amber-700">ติ๊กอย่างน้อย 2 รายการ หรือเลือก vendor ปลายทางจากช่องค้นหาด้านบนเพื่อรวมเข้าตัวนั้น</div>}
      </div>
    );
  }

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
      {info && <p className="text-sm rounded-lg bg-emerald-50 text-emerald-800 px-3 py-2">{info}</p>}

      {/* Duplicates (owner 2026-12-07) */}
      {(groups.length > 0 || manualBox) && (
        <div className="card space-y-3 !border-amber-300">
          <div>
            <div className="text-sm font-bold text-amber-800">รวม vendor ที่ซ้ำกัน</div>
            <p className="text-[11px] text-slate-500">ติ๊กเฉพาะรายการที่เป็นร้านเดียวกัน → เลือก “เก็บอันนี้” → ตั้งชื่อที่จะใช้หลังรวม แล้วกด “รวม” — ระบบเปลี่ยนชื่อ/ที่อ้างถึงในสินค้า INVENTA, ใบสั่งซื้อ, ใบขอซื้อ/ใบสั่งซื้อ, memo, ใบเสนอราคา, บิลและบิลประจำย้อนหลังให้ทุกจุด ไม่ลบทิ้งและย้อนกลับได้ · รายการที่ไม่ติ๊กจะไม่ถูกแตะ</p>
          </div>
          {manualBox && mergeBox("manual", manualBox, "รายการที่คุณเลือกเอง")}
          {groups.length > 0 && <div className="text-[12px] font-semibold text-amber-800">ระบบพบชื่อคล้ายกัน {groups.length} กลุ่ม (คนละร้านก็อาจชื่อคล้ายกัน — ติ๊กออกได้)</div>}
          {groups.map((g, gi) => mergeBox(String(gi), g, g.reasons.join(" · ")))}
        </div>
      )}
      {pinFor?.kind === "undo" && (
        <div className="card space-y-2 !border-brand">
          <div className="text-sm font-semibold text-slate-800">ยืนยันการย้อนกลับด้วย PIN</div>
          <div className="flex gap-2 items-center">
            <input autoFocus className="input !w-32" type="password" inputMode="numeric" maxLength={4} placeholder="PIN 4 หลัก" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
              onKeyDown={(e) => { if (e.key === "Enter" && pin.length === 4 && !busy) { e.preventDefault(); void runMerge(); } else if (e.key === "Escape") setPinFor(null); }} />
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
      {Object.values(manual).filter(Boolean).length >= 1 && (
        <div className="flex items-center gap-2 text-sm">
          <button type="button" disabled={busy} onClick={openManual} className="btn-primary text-xs disabled:opacity-50">รวมที่ติ๊กไว้ ({Object.values(manual).filter(Boolean).length}) → เลือก vendor ปลายทาง</button>
          <button type="button" disabled={busy} onClick={() => setManual({})} className="text-xs text-slate-500 hover:underline">ล้างที่เลือก</button>
        </div>
      )}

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
                  <input type="checkbox" className="mt-1.5 shrink-0" title="ติ๊กเพื่อเลือกรวม vendor" checked={!!manual[v.id]} onChange={(e) => setManual((m) => ({ ...m, [v.id]: e.target.checked }))} />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-slate-800 flex items-center gap-1.5 flex-wrap">
                      {v.name}
                      {!!v.line_group_id && (
                        <span title="ผูกกลุ่มไลน์แล้ว — ใบสั่งซื้อจะแจ้งเข้ากลุ่มของซัพพลายเออร์รายนี้" aria-label="ผูกกลุ่มไลน์แล้ว" className="inline-flex items-center gap-1 rounded-full bg-[#06C755] px-1.5 py-px text-[10px] font-semibold text-white">
                          <svg viewBox="0 0 24 24" className="h-3 w-3" fill="currentColor" aria-hidden="true"><path d="M12 2C6.48 2 2 5.58 2 10c0 3.95 3.55 7.26 8.35 7.9.33.07.77.22.88.5.1.25.07.65.03.9l-.14.85c-.04.25-.2.98.86.53 1.06-.45 5.7-3.36 7.78-5.75C20.9 13.3 22 11.77 22 10c0-4.42-4.48-8-10-8z"/></svg>
                          LINE
                        </span>
                      )}
                      {!!v.needs_review && <span className="text-[10px] font-normal bg-amber-50 text-amber-700 border border-amber-200 rounded-full px-1.5 py-px">รอตรวจ</span>}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {v.tax_id ? `เลขภาษี ${v.tax_id}` : "ยังไม่มีเลขภาษี"}{v.category ? ` · ${v.category}` : ""}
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
