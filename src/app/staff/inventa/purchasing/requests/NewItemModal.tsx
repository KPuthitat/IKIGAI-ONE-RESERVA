"use client";

import { useEffect, useRef, useState } from "react";
import { apiUrl } from "@/lib/url";
import { fmtMoney } from "@/lib/format";
import type { PickedItem } from "./ItemNameInput";
import SearchSelect from "@/app/components/SearchSelect";

type Similar = { id: number; name: string; unit: string | null; supplierId: number | null; supplierName: string | null; itemCode: string | null; price: number | null; score: number };

// Enter a brand-new stock item from a PR line (owner 2026-12-24). Name and supplier are always required; the nearest existing items are ALWAYS listed
// first — pick one to use it, or confirm that it really is new.
export default function NewItemModal({ initialName, initialUnit, initialPrice, category, vendors, initialVendorId, onUse, onCreated, onClose }: {
  initialName: string; initialUnit: string; initialPrice: string; category?: string | null;
  vendors: Array<{ id: number; name: string }>; initialVendorId: string;
  onUse: (it: PickedItem) => void; onCreated: (it: PickedItem) => void; onClose: () => void;
}) {
  const [name, setName] = useState(initialName);
  const [vendorId, setVendorId] = useState(initialVendorId);
  const [unit, setUnit] = useState(initialUnit);
  const [price, setPrice] = useState(initialPrice);
  const [similar, setSimilar] = useState<Similar[] | null>(null);   // null = still checking
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    const q = name.trim();
    setSimilar(null);
    if (!q) return;
    const mine = ++seq.current;
    const t = setTimeout(async () => {
      try {
        const r = await fetch(apiUrl(`/api/inventa/items/similar?name=${encodeURIComponent(q)}`), { cache: "no-store" });
        const j = await r.json().catch(() => ({}));
        if (mine === seq.current) setSimilar(r.ok && Array.isArray(j.items) ? (j.items as Similar[]) : []);
      } catch { if (mine === seq.current) setSimilar([]); }
    }, 250);
    return () => clearTimeout(t);
  }, [name]);

  const canCreate = !!name.trim() && !!vendorId && similar !== null && !busy;
  async function create() {
    setBusy(true); setErr(null);
    try {
      const r = await fetch(apiUrl("/api/inventa/items/quick"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, supplier_id: Number(vendorId), unit: unit.trim() || null, cost_price: Number(price.replace(/,/g, "")) || null, category: category || null, confirm_new: true }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.message ?? "บันทึกไม่สำเร็จ"); if (Array.isArray(j.similar)) setSimilar(j.similar as Similar[]); return; }
      onCreated({ id: j.id, name: name.trim(), unit: unit.trim(), price: Number(price.replace(/,/g, "")) || 0, code: j.code, category: category ?? null });
    } catch { setErr("เชื่อมต่อไม่สำเร็จ"); } finally { setBusy(false); }
  }

  return (
    <div className="fixed inset-0 z-[110] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" onClick={onClose}>
      <div role="dialog" aria-label="เพิ่มรายการสินค้าใหม่เข้าคลัง" className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 shadow-xl sm:rounded-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div><h2 className="text-lg font-bold text-slate-800">เพิ่มรายการสินค้าใหม่เข้าคลัง</h2><p className="text-xs text-slate-500">ใช้เฉพาะรายการที่ไม่เคยลงในระบบมาก่อน</p></div>
          <button type="button" className="text-2xl leading-none text-slate-400" onClick={onClose} aria-label="ปิด">×</button>
        </div>

        <div className="mt-4 space-y-3">
          <label className="field"><span>ชื่อรายการสินค้า <b className="text-rose-600">*</b></span><input className="input w-full" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" /></label>
          <label className="field"><span>ผู้ขายสินค้า <b className="text-rose-600">*</b></span>
            <SearchSelect value={vendorId} onChange={setVendorId} allLabel="เลือกผู้ขาย" placeholder="พิมพ์ชื่อผู้ขายเพื่อค้นหา" options={vendors.map((v) => ({ value: String(v.id), label: v.name }))} ariaLabel="ผู้ขายสินค้า" />
            {vendors.length === 0 && <span className="text-xs text-rose-600">สาขานี้ยังไม่มีผู้ขายในระบบ เพิ่มผู้จำหน่ายที่หน้า ผู้จำหน่าย / คู่ค้า ก่อน</span>}
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="field"><span>หน่วย</span><input className="input w-full" value={unit} onChange={(e) => setUnit(e.target.value)} /></label>
            <label className="field"><span>ราคาต่อหน่วย (บาท)</span><input className="input w-full text-right" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d.,]/g, ""))} /></label>
          </div>
        </div>

        <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50/60 p-3">
          <div className="text-sm font-semibold text-slate-800">รายการที่ใกล้เคียงในคลัง</div>
          <p className="text-xs text-slate-500">ตรวจก่อนทุกครั้ง ถ้ามีรายการเดียวกันอยู่แล้วให้เลือกใช้รายการนั้น</p>
          {similar === null && <p className="mt-2 text-sm text-slate-500">{name.trim() ? "กำลังตรวจสอบ…" : "พิมพ์ชื่อรายการก่อน"}</p>}
          {similar !== null && similar.length === 0 && <p className="mt-2 text-sm text-emerald-700">ไม่พบรายการใกล้เคียง เพิ่มเป็นรายการใหม่ได้</p>}
          {similar !== null && similar.length > 0 && (
            <ul className="mt-2 space-y-2">
              {similar.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-2.5">
                  <div className="min-w-0 text-sm"><div className="truncate font-medium text-slate-800">{s.name}</div>
                    <div className="truncate text-xs text-slate-500">{s.supplierName ?? "ไม่ระบุผู้ขาย"}{s.unit ? ` · ${s.unit}` : ""}{s.price ? ` · ฿${fmtMoney(s.price)}` : ""}{s.itemCode ? ` · ${s.itemCode}` : ""}</div></div>
                  <button type="button" className="btn-sm is-brand shrink-0" onClick={() => onUse({ id: s.id, name: s.name, unit: s.unit ?? "", price: s.price ?? 0, code: s.itemCode ?? "" })}>ใช้รายการนี้</button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {err && <p className="mt-3 text-sm text-rose-600">{err}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className="btn-primary text-sm" disabled={!canCreate} onClick={create}>{similar && similar.length > 0 ? "ไม่ใช่ เพิ่มเป็นรายการใหม่" : "เพิ่มเข้าคลัง"}</button>
          <button type="button" className="btn-secondary text-sm" onClick={onClose}>ยกเลิก</button>
        </div>
        {!vendorId && !!name.trim() && <p className="mt-2 text-xs text-slate-500">เลือกผู้ขายสินค้าก่อนจึงจะเพิ่มเป็นรายการใหม่ได้</p>}
      </div>
    </div>
  );
}
