"use client";

import { useState } from "react";

// Vendor of a PR: type to search the branch's vendors (owner 2026-12-12); pick one to link it, or leave the typed name as free text.
export default function VendorPicker({ vendors, vendorId, vendorName, onChange }: {
  vendors: Array<{ id: number; name: string }>; vendorId: string; vendorName: string; onChange: (id: string, name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const picked = vendorId ? vendors.find((v) => String(v.id) === vendorId) : null;
  const text = picked ? picked.name : vendorName;
  const q = text.trim().toLowerCase();
  const hits = (picked ? vendors : vendors.filter((v) => !q || v.name.toLowerCase().includes(q))).slice(0, 30);
  return (
    <div className="relative">
      <div className="flex gap-1">
        <input className="input flex-1" value={text} autoComplete="off" placeholder="พิมพ์ค้นหาผู้ขาย (ถ้ายังไม่ทราบ ใส่ตอนออกใบสั่งซื้อได้)"
          onChange={(e) => { onChange("", e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} />
        {(vendorId || vendorName) && <button type="button" className="px-2 text-slate-400 hover:text-slate-600" aria-label="ล้างผู้ขาย" onClick={() => onChange("", "")}>×</button>}
      </div>
      {vendorId && <p className="mt-0.5 text-[11px] text-emerald-700">เลือกผู้ขายจากรายชื่อแล้ว — รายการสินค้าจะเหลือเฉพาะที่ผู้ขายรายนี้จำหน่าย</p>}
      {open && !picked && hits.length > 0 && (
        <ul className="absolute left-0 right-0 top-full z-20 mt-1 max-h-60 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg">
          {hits.map((v) => (
            <li key={v.id}><button type="button" className="block w-full px-3 py-2 text-left text-sm hover:bg-slate-50" onMouseDown={(e) => e.preventDefault()}
              onClick={() => { onChange(String(v.id), v.name); setOpen(false); }}>{v.name}</button></li>
          ))}
        </ul>
      )}
    </div>
  );
}
