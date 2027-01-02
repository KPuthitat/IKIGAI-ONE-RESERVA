"use client";

import { useState } from "react";
import { fmtMoney } from "@/lib/format";
import { apiUrl } from "@/lib/url";
import { api, type Item } from "./types";

const URL_ = "/api/admin/accounta/purchasing";
type Row = { description: string; qty: string; unit: string; price: string; inventaItemId: number | null; category: string | null };

// An approver changes the lines (add / remove / quantity / price) or the VAT of a request that is waiting for approval, before it becomes a PO (owner 2027-01-02).
// A reason is required; the change is logged and the requester is told. Signatures already given are cleared, so the approver presses approve again afterwards.
export default function ApproverEdit({ id, items, vatAmount, onClose, onSaved }: {
  id: number; items: Item[]; vatAmount: number; onClose: () => void; onSaved: () => Promise<void> | void;
}) {
  const [rows, setRows] = useState<Row[]>(items.map((i) => ({ description: i.description, qty: String(i.qty), unit: i.unit ?? "", price: String(i.unitPrice), inventaItemId: i.inventaItemId ?? null, category: i.category ?? null })));
  const [vat, setVat] = useState(String(vatAmount));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const num = (s: string) => { const n = Number(s.replace(/,/g, "")); return Number.isFinite(n) ? n : NaN; };
  const sub = (r: Row) => { const a = num(r.qty) * num(r.price); return Number.isFinite(a) ? a : 0; };
  const subtotal = rows.reduce((s, r) => s + sub(r), 0);
  const vatN = vat.trim() === "" ? 0 : num(vat);
  const total = subtotal + (Number.isFinite(vatN) ? vatN : 0);
  const valid = rows.length > 0 && rows.every((r) => r.description.trim() && num(r.qty) > 0 && num(r.price) >= 0) && Number.isFinite(vatN) && vatN >= 0 && vatN <= subtotal && note.trim().length >= 5;
  const set = (i: number, p: Partial<Row>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...p } : r)));

  async function save() {
    setBusy(true); setErr(null);
    const r = await api(apiUrl(URL_), { method: "POST", body: { id, action: "edit_items", note: note.trim(), edit_vat: vatN,
      edit_items: rows.map((x) => ({ description: x.description.trim(), qty: num(x.qty), unit: x.unit.trim(), unit_price: num(x.price), inventa_item_id: x.inventaItemId, category: x.category })) } });
    setBusy(false);
    if (!r.ok) { setErr(r.j.message ?? "บันทึกไม่สำเร็จ"); return; }
    await onSaved(); onClose();
  }

  return (
    <div className="space-y-3 rounded-2xl border border-amber-300 bg-amber-50/60 p-3 sm:p-4">
      <div className="text-sm font-bold text-amber-900">แก้ไขรายการและยอดก่อนอนุมัติ</div>
      <p className="text-xs text-amber-800">แก้จำนวน ราคา เพิ่มหรือลบรายการได้ เมื่อบันทึกแล้วผู้ขอจะได้รับแจ้ง และลายเซนอนุมัติที่เคยให้ไว้จะถูกล้าง ต้องอนุมัติใหม่ด้วยยอดใหม่</p>
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="grid gap-2 rounded-xl border border-amber-200 bg-white p-2 sm:grid-cols-[minmax(0,1fr)_5.5rem_5rem_7rem_auto] sm:items-center">
            <input className="input" placeholder="รายการ" maxLength={200} value={r.description} onChange={(e) => set(i, { description: e.target.value })} aria-label={`รายการที่ ${i + 1}`} />
            <input className="input text-right" inputMode="decimal" placeholder="จำนวน" value={r.qty} onChange={(e) => set(i, { qty: e.target.value })} aria-label="จำนวน" />
            <input className="input" placeholder="หน่วย" maxLength={20} value={r.unit} onChange={(e) => set(i, { unit: e.target.value })} aria-label="หน่วย" />
            <input className="input text-right" inputMode="decimal" placeholder="ราคาต่อหน่วย" value={r.price} onChange={(e) => set(i, { price: e.target.value })} aria-label="ราคาต่อหน่วย" />
            <div className="flex items-center justify-between gap-2 sm:justify-end">
              <span className="text-xs tabular-nums text-slate-500 sm:hidden">รวม {fmtMoney(sub(r))}</span>
              <button type="button" className="btn-sm is-ghost" disabled={rows.length <= 1} onClick={() => setRows((rs) => rs.filter((_, k) => k !== i))}>ลบ</button>
            </div>
          </div>
        ))}
      </div>
      <button type="button" className="btn-secondary text-sm" onClick={() => setRows((rs) => [...rs, { description: "", qty: "1", unit: "", price: "0", inventaItemId: null, category: null }])}>เพิ่มรายการ</button>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-slate-700">
        <label className="flex items-center gap-2">VAT <input className="input !w-28 text-right" inputMode="decimal" value={vat} onChange={(e) => setVat(e.target.value)} aria-label="VAT" /></label>
        <span>ก่อน VAT <b className="tabular-nums">{fmtMoney(subtotal)}</b></span>
        <span>รวมทั้งสิ้น <b className="tabular-nums text-slate-900">฿{fmtMoney(total)}</b></span>
      </div>
      <textarea className="input w-full" rows={2} maxLength={500} placeholder="เหตุผลที่แก้ไข (จำเป็น อย่างน้อย 5 ตัวอักษร)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="เหตุผลที่แก้ไข" />
      {err && <div className="text-sm text-rose-600">{err}</div>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary text-sm" disabled={busy || !valid} onClick={save}>บันทึกการแก้ไข</button>
        <button type="button" className="btn-secondary text-sm" disabled={busy} onClick={onClose}>ยกเลิก</button>
      </div>
    </div>
  );
}

// Who changed what, newest first — shown to everyone who can open the request.
export function EditHistory({ edits }: { edits: Array<{ id: number; editedByName: string; note: string; oldTotal: number; newTotal: number; createdAt: string; before: Item[]; after: Item[] }> }) {
  if (!edits.length) return null;
  return (
    <details className="rounded-xl border border-amber-200 bg-amber-50/50 px-3 py-2 text-sm">
      <summary className="cursor-pointer font-semibold text-amber-900">ประวัติการแก้ไขโดยผู้อนุมัติ ({edits.length})</summary>
      <ul className="mt-2 space-y-3">
        {edits.map((e) => (
          <li key={e.id} className="space-y-1 border-t border-amber-200 pt-2 first:border-0 first:pt-0">
            <div className="text-slate-800"><b>{e.editedByName}</b> · {e.createdAt} · ฿{fmtMoney(e.oldTotal)} → <b>฿{fmtMoney(e.newTotal)}</b></div>
            <div className="text-slate-600">เหตุผล: {e.note}</div>
            <div className="grid gap-2 text-xs sm:grid-cols-2">
              <div><div className="font-semibold text-slate-500">ก่อนแก้</div>{e.before.map((i) => <div key={i.lineNo}>{i.description} · {i.qty} × {fmtMoney(i.unitPrice)}</div>)}</div>
              <div><div className="font-semibold text-slate-500">หลังแก้</div>{e.after.map((i) => <div key={i.lineNo}>{i.description} · {i.qty} × {fmtMoney(i.unitPrice)}</div>)}</div>
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}
