"use client";

import { addDaysIso, payTermsLabel } from "@/lib/pay-terms";
import { useEffect, useMemo, useRef, useState } from "react";
import ModalPortal from "@/app/components/ModalPortal";
import { fmtMoney } from "@/lib/format";
import { apiUrl } from "@/lib/url";
import { api, type Item, type Pr } from "./types";

// Goods arrived (owner 2026-12-09): check what was received and the prices on the tax invoice against the purchase request, pick the invoice date,
// and one tap books the expense in ACCOUNTA (dated by the tax invoice) and closes the purchase. Any difference needs a written reason.
const URL_ = "/api/admin/accounta/purchasing";
const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (s: string) => { const n = Number(s.replace(/,/g, "")); return Number.isFinite(n) && n >= 0 ? n : NaN; };
const today = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

/** What receiving this line does to the item's cost in INVENTA: the current cost becomes the price paid, and the average cost is re-worked with what is on hand. */
function CostEffect({ info, qty, price }: { info?: { unitCost: number | null; avgCost: number | null; onHand: number }; qty: number; price: number }) {
  if (!info || !(qty > 0) || !(price > 0)) return null;
  const base = Math.max(0, info.onHand), prev = (info.avgCost ?? 0) > 0 ? (info.avgCost as number) : (info.unitCost ?? 0);
  const avg = base > 0 && prev > 0 ? (base * prev + qty * price) / (base + qty) : price;
  const f = (n: number | null) => (n == null ? "—" : fmtMoney(n));
  return <div className="mt-0.5 text-[11px] text-emerald-800">ทุนปัจจุบัน ฿{f(info.unitCost)} → <b>฿{fmtMoney(price)}</b> · ทุนเฉลี่ย ฿{f(info.avgCost)} → <b>฿{fmtMoney(avg)}</b> <span className="text-slate-400">(คงคลัง {info.onHand})</span></div>;
}

export default function ReceiveModal({ pr, items, paymentMethods, itemCosts, onClose, onDone }: { pr: Pr; items: Item[]; paymentMethods: string[]; itemCosts?: Record<number, { name: string; unitCost: number | null; avgCost: number | null; onHand: number }>; onClose: () => void; onDone: () => Promise<void> | void }) {
  const [qty, setQty] = useState<Record<number, string>>(() => Object.fromEntries(items.map((i) => [i.lineNo, String(i.qty)])));
  const [price, setPrice] = useState<Record<number, string>>(() => Object.fromEntries(items.map((i) => [i.lineNo, String(i.unitPrice)])));
  const [invoiceNo, setInvoiceNo] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(today());
  const [hasTax, setHasTax] = useState(pr.vatAmount > 0);
  const [pay, setPay] = useState<"unpaid" | "paid">(pr.payTerms === "advance" || pr.payTerms === "cod" ? "paid" : "unpaid");   // from the request's payment terms
  const [method, setMethod] = useState(paymentMethods[0] ?? "");
  const [dueMode, setDueMode] = useState<"on_receipt" | "cycle" | "date">(pr.payTerms === "cycle" ? "cycle" : pr.payTerms === "credit" && pr.creditDays ? "date" : "on_receipt");
  const [dueDate, setDueDate] = useState(() => (pr.payTerms === "credit" && pr.creditDays ? addDaysIso(today(), pr.creditDays) : ""));
  const dueTouched = useRef(false);
  useEffect(() => { if (pr.payTerms === "credit" && pr.creditDays && !dueTouched.current) setDueDate(addDaysIso(invoiceDate, pr.creditDays)); }, [invoiceDate, pr.payTerms, pr.creditDays]);   // credit: due = bill date + N days until edited
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [noBill, setNoBill] = useState(false);   // no bill yet: book now, tagged "รอเอกสาร", tick it off in ACCOUNTA when it arrives
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const calc = useMemo(() => {
    let bad = false;
    const rows = items.map((i) => {
      const q = num(qty[i.lineNo] ?? ""), p = num(price[i.lineNo] ?? "");
      if (Number.isNaN(q) || Number.isNaN(p)) bad = true;
      return { i, q, p, amount: round2((Number.isNaN(q) ? 0 : q) * (Number.isNaN(p) ? 0 : p)), diff: q !== i.qty || p !== i.unitPrice };
    });
    const subtotal = round2(rows.reduce((s, r) => s + r.amount, 0));
    const vat = pr.vatAmount > 0 && pr.subtotal > 0 ? round2(subtotal * pr.vatAmount / pr.subtotal) : 0;
    const total = round2(subtotal + vat);
    return { rows, subtotal, vat, total, difference: round2(total - pr.total), bad, differs: rows.some((r) => r.diff) || Math.abs(total - pr.total) > 0.5 };
  }, [items, qty, price, pr.vatAmount, pr.subtotal, pr.total]);

  const reasonOk = !calc.differs || reason.trim().length >= 5;
  const invoiceOk = /^\d{4}-\d{2}-\d{2}$/.test(invoiceDate) && invoiceDate <= today() && (noBill || !hasTax || invoiceNo.trim() !== "");
  const canSave = !busy && !calc.bad && calc.total > 0 && reasonOk && invoiceOk && (pay === "unpaid" || method !== "") && (dueMode !== "date" || pay === "paid" || dueDate !== "");

  async function save() {
    setBusy(true); setErr(null);
    const r = await api(apiUrl(URL_), { method: "POST", body: { action: "receive_check", id: pr.id, receive: {
      note, lines: calc.rows.map((x) => ({ line_no: x.i.lineNo, qty: x.q, unit_price: x.p })), invoice_no: invoiceNo, invoice_date: invoiceDate, has_tax_invoice: hasTax,
      payment_status: pay, payment_method: pay === "paid" ? method : null, paid_date: pay === "paid" ? invoiceDate : null, due_mode: pay === "unpaid" ? dueMode : null, due_date: pay === "unpaid" && dueMode === "date" ? dueDate : null, diff_reason: reason, bill_pending: noBill } } });
    setBusy(false);
    if (!r.ok) { setErr(r.j.message ?? "บันทึกไม่สำเร็จ"); return; }
    await onDone(); onClose();
  }

  return (
    <ModalPortal>
      <div className="fixed inset-0 z-[110] flex items-start justify-center overflow-y-auto overscroll-contain bg-black/50 p-3" onClick={onClose}>
        <div className="my-4 w-full max-w-3xl rounded-2xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="ตรวจรับสินค้า">
          <div className="border-b border-slate-100 px-5 pb-3 pt-4">
            <div className="text-xs text-slate-400">{pr.prNo} · {pr.branchName}</div>
            <div className="text-lg font-bold text-slate-800">Goods receipt ตรวจรับสินค้าและบันทึกรายจ่าย</div>
            <p className="text-xs text-slate-500">นับของที่ได้รับจริงและแก้ราคาต่อหน่วยตามใบกำกับภาษีได้ (ขึ้นหรือลงจากใบขอซื้อก็ได้) รายการที่อยู่ในคลังจะอัปเดตทุนปัจจุบันและทุนเฉลี่ยให้ ถ้าตรงกับใบขอซื้อกดบันทึกได้เลย ถ้าไม่ตรงให้เขียนเหตุผล ระบบบันทึกรายจ่ายลง ACCOUNTA ตามวันที่ในใบกำกับให้ และปิดงานจัดซื้อ</p>
          </div>

          <div className="space-y-4 px-5 py-4">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-sm">
                <thead><tr className="border-b text-left text-xs text-slate-500"><th className="py-1.5 pr-2">รายการ</th><th className="pr-2 text-right">สั่งไว้</th><th className="pr-2 text-right">รับจริง</th><th className="pr-2 text-right">ราคา/หน่วย (ใบกำกับ)</th><th className="text-right">รวม</th></tr></thead>
                <tbody>
                  {calc.rows.map((r) => (
                    <tr key={r.i.lineNo} className={`border-b border-slate-100 ${r.diff ? "bg-amber-50/60" : ""}`}>
                      <td className="py-1.5 pr-2">{r.i.description}<div className="text-[11px] text-slate-400">ใบขอซื้อ {r.i.qty} {r.i.unit} × {fmtMoney(r.i.unitPrice)}</div><CostEffect info={r.i.inventaItemId ? itemCosts?.[r.i.inventaItemId] : undefined} qty={r.q} price={r.p} /></td>
                      <td className="pr-2 text-right tabular-nums">{r.i.qty} {r.i.unit}</td>
                      <td className="pr-2 text-right"><input aria-label={`จำนวนที่รับ ${r.i.description}`} className="input !min-h-0 !w-20 !py-1 text-right tabular-nums" inputMode="decimal" value={qty[r.i.lineNo] ?? ""} onChange={(e) => setQty({ ...qty, [r.i.lineNo]: e.target.value.replace(/[^\d.,]/g, "") })} /></td>
                      <td className="pr-2 text-right"><input aria-label={`ราคาต่อหน่วยตามใบกำกับ ${r.i.description}`} className="input !min-h-0 !w-24 !py-1 text-right tabular-nums" inputMode="decimal" value={price[r.i.lineNo] ?? ""} onChange={(e) => setPrice({ ...price, [r.i.lineNo]: e.target.value.replace(/[^\d.,]/g, "") })} /></td>
                      <td className="text-right tabular-nums">{fmtMoney(r.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {(() => {
              const cats = new Map<string, number>();
              for (const r of calc.rows) { const c = r.i.category || pr.category; cats.set(c, Math.round(((cats.get(c) ?? 0) + r.amount) * 100) / 100); }
              return cats.size > 1 ? <div className="rounded-lg bg-sky-50 border border-sky-100 p-2 text-xs text-sky-800">ใบนี้จะลงบัญชี ACCOUNTA แยก {cats.size} หมวด: {[...cats].map(([c, a]) => `${c} ฿${fmtMoney(a)}`).join(" · ")}</div> : null;
            })()}
            <div className="ml-auto max-w-xs space-y-0.5 text-sm">
              <div className="flex justify-between"><span className="text-slate-500">ก่อนภาษีมูลค่าเพิ่ม (VAT)</span><span className="tabular-nums">{fmtMoney(calc.subtotal)}</span></div>
              {pr.vatAmount > 0 && <div className="flex justify-between"><span className="text-slate-500">VAT</span><span className="tabular-nums">{fmtMoney(calc.vat)}</span></div>}
              <div className="flex justify-between border-t pt-1 font-bold"><span>รวมทั้งสิ้น</span><span className="tabular-nums">{fmtMoney(calc.total)}</span></div>
              <div className={`flex justify-between text-xs ${Math.abs(calc.difference) > 0.5 ? "font-semibold text-rose-600" : "text-emerald-700"}`}><span>เทียบใบขอซื้อที่อนุมัติ {fmtMoney(pr.total)}</span><span className="tabular-nums">{Math.abs(calc.difference) > 0.5 ? `${calc.difference > 0 ? "เกิน" : "ขาด"} ${fmtMoney(Math.abs(calc.difference))}` : "ตรงกัน"}</span></div>
            </div>
            {calc.differs && (
              <label className="block rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm">
                <span className="font-semibold text-amber-900">เหตุผลที่จำนวนหรือยอดไม่ตรงกับใบขอซื้อ <span className="font-normal">(ต้องเขียน)</span></span>
                <textarea className="input mt-1 w-full" rows={2} maxLength={500} placeholder="เช่น ผู้ขายส่งของขาด 2 กล่อง / ราคาขึ้นตามใบกำกับ" value={reason} onChange={(e) => setReason(e.target.value)} />
              </label>
            )}

            <label className={`flex min-h-[44px] items-start gap-2 rounded-xl border p-3 text-sm ${noBill ? "border-amber-400 bg-amber-50" : "border-slate-200"}`}>
              <input type="checkbox" className="mt-0.5 h-5 w-5" checked={noBill} onChange={(e) => setNoBill(e.target.checked)} />
              <span><b>ยังไม่ได้รับบิล</b> — ลงยอดใน ACCOUNTA ไปก่อน ติดป้าย “รอเอกสาร” แล้วค่อยติ๊กว่าได้บิลแล้วทีหลัง (ในใบขอซื้อนี้หรือใน ACCOUNTA)<span className="block text-xs text-slate-500">วันที่ลงรายจ่ายใช้วันที่ด้านล่าง ไม่ต้องกรอกเลขที่บิล</span></span>
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium text-slate-600">{noBill ? "วันที่รับของ/บริการ (วันที่ลงรายจ่าย)" : "วันที่ตามใบกำกับภาษี (วันที่ลงรายจ่าย)"}<input type="date" className="input mt-1 w-full" max={today()} value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} /></label>
              {!noBill && <label className="block text-xs font-medium text-slate-600">เลขที่ใบกำกับภาษี / บิล{hasTax ? " *" : ""}<input className="input mt-1 w-full" maxLength={60} value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} /></label>}
              {!noBill && <label className="flex min-h-[44px] items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" className="h-5 w-5" checked={hasTax} onChange={(e) => setHasTax(e.target.checked)} />เป็นใบกำกับภาษี (ใช้ภาษีซื้อได้)</label>}
            </div>

            <div className="space-y-2 rounded-xl border border-slate-200 p-3">
              <div className="text-sm font-semibold text-slate-700">การชำระเงิน{pr.payTerms ? <span className="ml-2 rounded-full bg-sky-50 px-2 py-0.5 text-xs font-normal text-sky-700">ตามใบขอซื้อ: {payTermsLabel(pr.payTerms, pr.creditDays)}</span> : null}</div>
              <div className="flex flex-wrap gap-4 text-sm">
                <label className="flex items-center gap-2"><input type="radio" checked={pay === "unpaid"} onChange={() => setPay("unpaid")} />ยังไม่ชำระ (ค้างชำระ)</label>
                <label className="flex items-center gap-2"><input type="radio" checked={pay === "paid"} onChange={() => setPay("paid")} />ชำระแล้ว</label>
              </div>
              {pay === "paid" ? (
                <label className="block text-xs font-medium text-slate-600">ชำระด้วย<select className="input mt-1 w-full sm:w-64" value={method} onChange={(e) => setMethod(e.target.value)}>{paymentMethods.map((m) => <option key={m}>{m}</option>)}</select></label>
              ) : (
                <div className="flex flex-wrap items-end gap-3">
                  <label className="block text-xs font-medium text-slate-600">กำหนดชำระ<select className="input mt-1" value={dueMode} onChange={(e) => setDueMode(e.target.value as typeof dueMode)}><option value="on_receipt">ชำระหลังได้รับสินค้า</option><option value="cycle">รอบชำระถัดไป</option><option value="date">ระบุวันครบกำหนด</option></select></label>
                  {dueMode === "date" && <input type="date" className="input" aria-label="วันครบกำหนดชำระ" value={dueDate} onChange={(e) => { dueTouched.current = true; setDueDate(e.target.value); }} />}
                </div>
              )}
            </div>
            <label className="block text-xs font-medium text-slate-600">หมายเหตุการรับของ (ถ้ามี)<input className="input mt-1 w-full" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></label>
            {err && <div role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</div>}
          </div>

          <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 px-5 py-3">
            <button type="button" className="btn-secondary min-h-[44px] px-4" onClick={onClose}>ปิด</button>
            <button type="button" className="btn-primary min-h-[44px] px-5" disabled={!canSave} onClick={save}>{busy ? "กำลังบันทึก…" : "ยืนยันรับของและบันทึกรายจ่าย"}</button>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
