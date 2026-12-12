"use client";

// Add a line to a purchase request by the item's CODE (owner 2026-12-08): type it, use a scanner gun (it "types" the code and presses Enter), or scan the QR label with
// the camera. The code is the INVENTA item code printed on the label; the item comes back with its name, unit and cost, and the line is tied to the stock item.
import { useRef, useState } from "react";
import { apiUrl } from "@/lib/url";
import BarcodeScanner from "@/app/components/BarcodeScanner";

export type ScannedItem = { id: number; name: string; unit: string; price: number; code: string; category?: string | null };

export default function ItemCodeAdd({ onItem, disabled, supplierId }: { onItem: (item: ScannedItem) => void; disabled?: boolean; supplierId?: number | null }) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [cam, setCam] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);

  async function resolve(raw: string) {
    const code = raw.trim();
    if (!code) return;
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(apiUrl(`/api/inventa/items?code=${encodeURIComponent(code)}`), { cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      const it = j?.item as { id: number; name: string; unit: string | null; cost_price: number | null; unit_cost: number | null; item_code: string | null; supplier_id?: number | null; accounta_category?: string | null } | null | undefined;
      if (!r.ok || !it) { setMsg({ ok: false, text: `ไม่พบสินค้ารหัส “${code}” ในสาขาที่เลือกอยู่ที่มุมบนซ้าย` }); return; }
      if (supplierId && it.supplier_id !== supplierId) { setMsg({ ok: false, text: `“${it.name}” ไม่ใช่สินค้าของผู้ขายที่เลือก` }); return; }
      onItem({ id: it.id, name: it.name, unit: it.unit ?? "", price: it.cost_price ?? it.unit_cost ?? 0, code: it.item_code ?? code, category: it.accounta_category ?? null });
      setMsg({ ok: true, text: `เพิ่ม ${it.name} แล้ว` });
      if (ref.current) { ref.current.value = ""; ref.current.focus(); }
    } catch { setMsg({ ok: false, text: "เชื่อมต่อไม่สำเร็จ" }); } finally { setBusy(false); }
  }

  return (
    <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/60 p-2 space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-slate-600">เพิ่มด้วยรหัสสินค้า</span>
        <input ref={ref} className="input !py-1 text-sm flex-1 min-w-[10rem]" placeholder="พิมพ์หรือสแกนรหัส เช่น ITM-000123 แล้วกด Enter" disabled={disabled || busy}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void resolve((e.target as HTMLInputElement).value); } }} />
        <button type="button" className="btn-secondary text-sm" disabled={disabled || busy} onClick={() => setCam(true)}>สแกน QR</button>
      </div>
      {msg && <div className={`text-xs ${msg.ok ? "text-emerald-700" : "text-rose-600"}`}>{msg.text}</div>}
      {cam && <BarcodeScanner title="สแกน QR สินค้า" onResult={(c) => { setCam(false); void resolve(c); }} onClose={() => setCam(false)} />}
    </div>
  );
}
