"use client";

import { useEffect, useRef, useState } from "react";
import { apiUrl } from "@/lib/url";
import { fmtMoney } from "@/lib/format";

export type PickedItem = { id: number; name: string; unit: string; price: number; code: string; category?: string | null };
type Hit = { id: number; name: string; unit: string | null; cost_price: number | null; unit_cost: number | null; item_code: string | null; accounta_category?: string | null };

// The description of a PR line, with a stock-item picker (owner 2026-12-12): typing a few letters lists the working branch's INVENTA items;
// choosing one fills name, unit and current cost and ties the line to the item. Free text is still fine for things that are not in stock.
export default function ItemNameInput({ value, onText, onPick, searchable, supplierId, className }: {
  value: string; onText: (v: string) => void; onPick: (it: PickedItem) => void; searchable: boolean; supplierId?: number | null; className?: string;
}) {
  const [hits, setHits] = useState<Hit[]>([]);
  const [open, setOpen] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    const q = value.trim();
    if (!searchable || !open || q.length < 1) { setHits([]); return; }
    const mine = ++seq.current;
    const t = setTimeout(async () => {
      try {
        const r = await fetch(apiUrl(`/api/inventa/items?q=${encodeURIComponent(q)}${supplierId ? `&supplier=${supplierId}` : ""}`), { cache: "no-store" });
        const j = await r.json().catch(() => ({}));
        if (mine === seq.current && r.ok && Array.isArray(j.items)) setHits(j.items as Hit[]);
      } catch { /* typing still works without suggestions */ }
    }, 200);
    return () => clearTimeout(t);
  }, [value, open, searchable, supplierId]);

  return (
    <div className={`relative ${className ?? ""}`}>
      <input className="input w-full" placeholder={searchable ? (supplierId ? "รายการ (ค้นเฉพาะสินค้าของผู้ขายรายนี้)" : "รายการ (พิมพ์ค้นหาสินค้าในคลัง)") : "รายการ"} value={value}
        onChange={(e) => { onText(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} autoComplete="off" />
      {open && hits.length > 0 && (
        <ul className="absolute left-0 right-0 top-full z-20 mt-1 max-h-60 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg">
          {hits.map((h) => (
            <li key={h.id}>
              <button type="button" className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-slate-50"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { onPick({ id: h.id, name: h.name, unit: h.unit ?? "", price: h.cost_price ?? h.unit_cost ?? 0, code: h.item_code ?? "", category: h.accounta_category ?? null }); setOpen(false); setHits([]); }}>
                <span className="min-w-0 truncate">{h.name}{h.item_code ? <span className="text-xs text-slate-400"> · {h.item_code}</span> : null}</span>
                <span className="shrink-0 text-xs text-slate-500">{h.unit ?? ""}{(h.cost_price ?? h.unit_cost) ? ` · ฿${fmtMoney(h.cost_price ?? h.unit_cost ?? 0)}` : ""}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
