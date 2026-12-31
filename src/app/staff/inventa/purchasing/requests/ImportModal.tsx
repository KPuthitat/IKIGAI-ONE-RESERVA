"use client";

import { useMemo, useState } from "react";
import ModalPortal from "@/app/components/ModalPortal";
import { fmtMoney } from "@/lib/format";
import { apiUrl } from "@/lib/url";
import { addDaysIso, payTermsLabel } from "@/lib/pay-terms";
import { api, type Detail, type Item, type Pr } from "./types";
import { RefPicker } from "./TransferRefs";
import PayAccountPicker from "./PayAccountPicker";

// Import the goods receipt to ACCOUNTA (owner 2026-12-14): when the bill arrives — its date, whether the bill itself is here, every line's price and
// category (a 5-line bill may have only 3 COG), and how it is paid. A PO paid in advance brings its account and date along.
const URL_ = "/api/admin/accounta/purchasing";
const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (s: string) => { const n = Number(s.replace(/,/g, "")); return Number.isFinite(n) && n >= 0 ? n : NaN; };
const today = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
type Kind = "prepaid" | "cod" | "petty_cash" | "credit" | "deposit" | "staff_advance";
const KIND_LABEL: Record<Kind, { label: string; hint: string }> = {
  prepaid: { label: "ชำระล่วงหน้าแล้ว (ตามใบสั่งซื้อ)", hint: "ดึงบัญชีและวันที่ชำระจากใบสั่งซื้อ ไม่ต้องกรอกซ้ำ" },
  cod: { label: "ชำระเมื่อรับสินค้า (COD)", hint: "ชำระวันที่รับสินค้า เลือกบัญชีที่ชำระ" },
  petty_cash: { label: "เงินสดย่อย", hint: "จ่ายจากบัญชีเงินสดย่อย" },
  credit: { label: "เครดิต / ตามรอบผู้ขาย", hint: "ยังไม่ชำระ ค้างชำระถึงวันครบกำหนด" },
  deposit: { label: "มัดจำ / จ่ายบางส่วน", hint: "จ่ายแล้วบางส่วน ที่เหลือค้างชำระ" },
  staff_advance: { label: "พนักงานสำรองจ่าย (ขอเบิกคืน)", hint: "พนักงานจ่ายไปก่อน ลงเป็นค้างจ่ายให้พนักงาน" }
};

export default function ImportModal({ pr, items, d, canAddAccount, onClose, onDone }: { pr: Pr; items: Item[]; d: Detail; canAddAccount: boolean; onClose: () => void; onDone: () => Promise<void> | void }) {
  const share = d.poShare;
  const prepaidOk = share?.payStatus === "paid";
  const accounts = d.accounts ?? [], cashAccounts = d.cashAccounts ?? [], payees = d.payees ?? [], categories = d.categories ?? [pr.category];
  const [billDate, setBillDate] = useState(today());
  const [noBill, setNoBill] = useState(false);
  const [invoiceNo, setInvoiceNo] = useState("");
  const [hasTax, setHasTax] = useState(pr.vatAmount > 0);
  const [price, setPrice] = useState<Record<number, string>>(() => Object.fromEntries(items.map((i) => [i.lineNo, String(i.invoiceUnitPrice ?? i.unitPrice)])));
  const [cat, setCat] = useState<Record<number, string>>(() => Object.fromEntries(items.map((i) => [i.lineNo, i.category || pr.category])));
  const [kind, setKind] = useState<Kind>(prepaidOk ? "prepaid" : pr.payTerms === "credit" || pr.payTerms === "cycle" ? "credit" : "cod");
  const [account, setAccount] = useState("");
  const [paidDate, setPaidDate] = useState(today());
  const [method, setMethod] = useState((d.paymentMethods ?? [])[0] ?? "");
  const [dueMode, setDueMode] = useState<"on_receipt" | "cycle" | "date">(pr.payTerms === "cycle" ? "cycle" : pr.payTerms === "credit" && pr.creditDays ? "date" : "on_receipt");
  const [dueDate, setDueDate] = useState(pr.payTerms === "credit" && pr.creditDays ? addDaysIso(today(), pr.creditDays) : "");
  const [deposit, setDeposit] = useState("");
  const [payee, setPayee] = useState("");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const calc = useMemo(() => {
    let bad = false;
    const rows = items.map((i) => {
      const q = i.receivedQty ?? i.qty, p = num(price[i.lineNo] ?? "");
      if (Number.isNaN(p)) bad = true;
      return { i, q, p, amount: round2(q * (Number.isNaN(p) ? 0 : p)), changed: p !== (i.invoiceUnitPrice ?? i.unitPrice), diff: p !== i.unitPrice };
    });
    const subtotal = round2(rows.reduce((s, r) => s + r.amount, 0));
    const vat = pr.vatAmount > 0 && pr.subtotal > 0 ? round2(subtotal * pr.vatAmount / pr.subtotal) : 0;
    const total = round2(subtotal + vat);
    const cats = new Map<string, number>();
    for (const r of rows) { const c = cat[r.i.lineNo] || pr.category; cats.set(c, round2((cats.get(c) ?? 0) + r.amount)); }
    return { rows, subtotal, vat, total, difference: round2(total - pr.total), bad, differs: rows.some((r) => r.diff) || Math.abs(total - pr.total) > 0.5, cats };
  }, [items, price, cat, pr.vatAmount, pr.subtotal, pr.total, pr.category]);

  const depositN = num(deposit);
  // pick HOW it was paid first; only a transfer needs a bank account (owner 2026-12-24)
  const isTransfer = method.includes("โอน");
  const [refCode, setRefCode] = useState("");
  const refAmount = kind === "deposit" ? depositN : calc.total;
  const needRef = isTransfer && (kind === "cod" || kind === "deposit");
  const refMust = needRef && !!d.refRequired;
  const payOk = kind === "prepaid" ? prepaidOk
    : kind === "cod" ? (!isTransfer || !!account) && !!paidDate && (!refMust || !!refCode)
    : kind === "petty_cash" ? !!account && !!paidDate
    : kind === "credit" ? dueMode !== "date" || !!dueDate
    : kind === "deposit" ? (!isTransfer || !!account) && !!paidDate && (!refMust || !!refCode) && depositN > 0 && depositN < calc.total && (dueMode !== "date" || !!dueDate)
    : !!payee;
  const canSave = !busy && !calc.bad && calc.total > 0 && (!calc.differs || reason.trim().length >= 5) && /^\d{4}-\d{2}-\d{2}$/.test(billDate) && (noBill || !hasTax || invoiceNo.trim() !== "") && payOk;

  async function save() {
    setBusy(true); setErr(null);
    const payment =
      kind === "prepaid" ? { kind } :
      kind === "cod" || kind === "petty_cash" ? { kind, account_id: kind === "petty_cash" || isTransfer ? Number(account) : null, paid_date: paidDate, method: kind === "cod" ? method || null : null, ...(kind === "cod" && refCode && isTransfer ? { ref_code: refCode } : {}) } :
      kind === "credit" ? { kind, due_mode: dueMode, due_date: dueMode === "date" ? dueDate : null } :
      kind === "deposit" ? { kind, amount: depositN, account_id: isTransfer ? Number(account) : null, paid_date: paidDate, method: method || null, ...(refCode && isTransfer ? { ref_code: refCode } : {}), due_mode: dueMode, due_date: dueMode === "date" ? dueDate : null } :
      { kind, user_id: Number(payee) };
    const r = await api(apiUrl(URL_), { method: "POST", body: { action: "import_accounta", id: pr.id, imp: {
      bill_date: billDate, bill_pending: noBill, has_tax_invoice: hasTax, invoice_no: invoiceNo, note, diff_reason: reason,
      lines: calc.rows.map((x) => ({ line_no: x.i.lineNo, unit_price: x.p, category: cat[x.i.lineNo] })), payment } } });
    setBusy(false);
    if (!r.ok) { setErr(r.j.message ?? "นำเข้าไม่สำเร็จ"); return; }
    await onDone(); onClose();
  }
  const dueBlock = (
    <div className="flex flex-wrap items-end gap-3">
      <label className="block text-xs font-medium text-slate-600">กำหนดชำระ
        <select className="input mt-1" value={dueMode} onChange={(e) => setDueMode(e.target.value as typeof dueMode)}>
          <option value="on_receipt">ชำระหลังได้รับสินค้า (ไม่ระบุวัน)</option><option value="cycle">ตามรอบชำระของผู้ขาย</option><option value="date">ระบุวันครบกำหนด</option>
        </select></label>
      {dueMode === "date" && <input type="date" className="input" aria-label="วันครบกำหนดชำระ" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />}
    </div>
  );

  return (
    <ModalPortal>
      <div className="fixed inset-0 z-[110] flex items-start justify-center overflow-y-auto overscroll-contain bg-black/50 p-3" onClick={onClose}>
        <div className="my-4 w-full max-w-3xl rounded-2xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="นำเข้า ACCOUNTA">
          <div className="border-b border-slate-100 px-5 pb-3 pt-4">
            <div className="text-xs text-slate-400">{pr.prNo} · {pr.branchName}{pr.payTerms ? ` · เงื่อนไข: ${payTermsLabel(pr.payTerms, pr.creditDays)}` : ""}</div>
            <div className="text-lg font-bold text-slate-800">นำเข้า ACCOUNTA</div>
            <p className="text-xs text-slate-500">ลงรายจ่ายตามบิล: วันที่ สถานะบิล ราคาและหมวดรายบรรทัด และวิธีชำระเงิน</p>
          </div>
          <div className="space-y-4 px-5 py-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium text-slate-600">{noBill ? "วันที่รับของ (วันที่ลงรายจ่าย)" : "วันที่ตามบิล / ใบกำกับภาษี"}<input type="date" className="input mt-1 w-full" value={billDate} onChange={(e) => setBillDate(e.target.value)} /></label>
              <div className="block text-xs font-medium text-slate-600">สถานะบิล
                <div className="mt-1 flex gap-2">
                  <button type="button" onClick={() => setNoBill(false)} className={`min-h-[44px] flex-1 rounded-xl border px-3 text-sm ${!noBill ? "border-emerald-500 bg-emerald-50 font-semibold text-emerald-800" : "border-slate-200 text-slate-600"}`}>ได้รับบิลแล้ว</button>
                  <button type="button" onClick={() => setNoBill(true)} className={`min-h-[44px] flex-1 rounded-xl border px-3 text-sm ${noBill ? "border-amber-500 bg-amber-50 font-semibold text-amber-800" : "border-slate-200 text-slate-600"}`}>ยังไม่ได้รับบิล</button>
                </div>
              </div>
              {!noBill && <label className="block text-xs font-medium text-slate-600">เลขที่ใบกำกับภาษี / บิล{hasTax ? " *" : ""}<input className="input mt-1 w-full" maxLength={60} value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} /></label>}
              {!noBill && <label className="flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={hasTax} onChange={(e) => setHasTax(e.target.checked)} />เป็นใบกำกับภาษีเต็มรูป</label>}
            </div>
            {noBill && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">ลงยอดไปก่อนพร้อมป้าย “รอเอกสาร” เมื่อได้บิลจริงให้กด “ได้รับบิลแล้ว” ที่บิลนั้นในหน้านี้</p>}

            <div className="overflow-x-auto">
              <table className="data-table">
                <thead><tr><th className="py-1.5 pr-2">รายการ</th><th className="pr-2 text-right">รับจริง</th><th className="pr-2 text-right">ราคา/หน่วย</th><th className="pr-2">หมวดค่าใช้จ่าย</th><th className="text-right">รวม</th></tr></thead>
                <tbody>
                  {calc.rows.map((r) => (
                    <tr key={r.i.lineNo} className={`border-b border-slate-100 ${r.changed ? "bg-amber-50/60" : ""}`}>
                      <td className="py-1.5 pr-2">{r.i.description}<div className="text-[11px] text-slate-400">ใบขอซื้อ {fmtMoney(r.i.unitPrice)}/{r.i.unit || "หน่วย"}</div></td>
                      <td className="pr-2 text-right tabular-nums">{r.q} {r.i.unit}</td>
                      <td className="pr-2 text-right"><input aria-label={`ราคาต่อหน่วย ${r.i.description}`} className="input !min-h-0 !w-24 !py-1 text-right tabular-nums" inputMode="decimal" value={price[r.i.lineNo] ?? ""} onChange={(e) => setPrice({ ...price, [r.i.lineNo]: e.target.value })} /></td>
                      <td className="pr-2"><select aria-label={`หมวด ${r.i.description}`} className="input !min-h-0 !py-1 text-sm" value={cat[r.i.lineNo] ?? ""} onChange={(e) => setCat({ ...cat, [r.i.lineNo]: e.target.value })}>{categories.map((c) => <option key={c} value={c}>{c}</option>)}</select></td>
                      <td className="text-right tabular-nums">{fmtMoney(r.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {calc.cats.size > 1 && <div className="rounded-lg border border-sky-100 bg-sky-50 p-2 text-xs text-sky-800">ลงบัญชีแยก {calc.cats.size} หมวด: {[...calc.cats].map(([c, a]) => `${c} ฿${fmtMoney(a)}`).join(" · ")}</div>}
            <div className="ml-auto max-w-xs space-y-0.5 text-sm">
              <div className="flex justify-between"><span className="text-slate-500">ก่อนภาษีมูลค่าเพิ่ม (VAT)</span><span className="tabular-nums">{fmtMoney(calc.subtotal)}</span></div>
              {pr.vatAmount > 0 && <div className="flex justify-between"><span className="text-slate-500">VAT</span><span className="tabular-nums">{fmtMoney(calc.vat)}</span></div>}
              <div className="flex justify-between border-t pt-1 font-bold"><span>รวมทั้งสิ้น</span><span className="tabular-nums">{fmtMoney(calc.total)}</span></div>
              <div className={`flex justify-between text-xs ${Math.abs(calc.difference) > 0.5 ? "font-semibold text-rose-600" : "text-emerald-700"}`}><span>เทียบใบขอซื้อที่อนุมัติ {fmtMoney(pr.total)}</span><span>{calc.difference > 0 ? "+" : ""}{fmtMoney(calc.difference)}</span></div>
            </div>
            {calc.differs && (
              <label className="block rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm">
                <span className="font-semibold text-amber-900">เหตุผลที่ราคาหรือยอดไม่ตรงกับใบขอซื้อ <span className="font-normal">(ต้องเขียน)</span></span>
                <textarea className="input mt-1 w-full" rows={2} maxLength={500} placeholder="เช่น ราคาขึ้นตามใบกำกับ" value={reason} onChange={(e) => setReason(e.target.value)} />
              </label>
            )}

            <div className="space-y-2 rounded-xl border border-slate-200 p-3">
              <div className="text-sm font-semibold text-slate-700">การชำระเงิน</div>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {(Object.keys(KIND_LABEL) as Kind[]).filter((k) => k !== "prepaid" || prepaidOk).map((k) => (
                  <label key={k} className={`flex cursor-pointer items-start gap-2 rounded-xl border p-2.5 text-sm ${kind === k ? "border-violet-500 bg-violet-50" : "border-slate-200"}`}>
                    <input type="radio" className="mt-1" checked={kind === k} onChange={() => setKind(k)} />
                    <span><b className="text-slate-800">{KIND_LABEL[k].label}</b><span className="block text-[11px] text-slate-500">{KIND_LABEL[k].hint}</span></span>
                  </label>
                ))}
              </div>
              {pr.payTerms === "advance" && !prepaidOk && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">ใบสั่งซื้อนี้เลือก “ชำระล่วงหน้า” แต่ยังไม่ได้บันทึกว่าชำระ — บันทึกที่ใบสั่งซื้อก่อน หรือเลือกวิธีชำระอื่นที่นี่</p>}
              {kind === "prepaid" && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-800">ชำระแล้วเมื่อ {share?.paidDate ?? "-"}{(() => { const a = accounts.find((x) => x.id === share?.payAccountId); return a ? ` จากบัญชี ${[a.bank, a.type].filter(Boolean).join(" · ")} ····${a.last4 ?? "—"} ${a.name}` : ""; })()}</p>}
              {(kind === "cod" || kind === "deposit") && (
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-3">
                    <label className="block text-xs font-medium text-slate-600">ชำระด้วยวิธี<select className="input mt-1" value={method} onChange={(e) => setMethod(e.target.value)}>{(d.paymentMethods ?? []).map((m) => <option key={m}>{m}</option>)}</select></label>
                    <label className="block text-xs font-medium text-slate-600">วันที่ชำระ<input type="date" className="input mt-1" max={today()} value={paidDate} onChange={(e) => setPaidDate(e.target.value)} /></label>
                  </div>
                  {isTransfer && <PayAccountPicker accounts={accounts} value={account} onChange={setAccount} canAdd={canAddAccount} label="โอนจากบัญชี" />}
                  {needRef && <RefPicker refs={d.transferRefs ?? []} amount={refAmount} value={refCode} onChange={setRefCode} required={!!d.refRequired} />}
                </div>
              )}
              {kind === "petty_cash" && (
                <div className="flex flex-wrap gap-3">
                  <label className="block text-xs font-medium text-slate-600">บัญชีเงินสดย่อย {!account && <span className="text-rose-600">* ต้องเลือก</span>}
                    <select className="input mt-1" value={account} onChange={(e) => setAccount(e.target.value)}><option value="">เลือกบัญชี</option>{cashAccounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
                  <label className="block text-xs font-medium text-slate-600">วันที่ชำระ<input type="date" className="input mt-1" max={today()} value={paidDate} onChange={(e) => setPaidDate(e.target.value)} /></label>
                  {cashAccounts.length === 0 && <p className="w-full text-xs text-amber-700">ยังไม่มีบัญชีเงินสดย่อยใน ACCOUNTA — สร้างบัญชีประเภทเงินสดก่อน</p>}
                </div>
              )}
              {kind === "deposit" && (
                <label className="block text-xs font-medium text-slate-600">ยอดที่จ่ายแล้ว (บาท) — ที่เหลือ {Number.isFinite(depositN) ? `฿${fmtMoney(Math.max(0, calc.total - depositN))}` : ""} ค้างชำระ
                  <input className="input mt-1 w-40" inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value)} placeholder="0.00" /></label>
              )}
              {(kind === "credit" || kind === "deposit") && dueBlock}
              {kind === "staff_advance" && (
                <label className="block text-xs font-medium text-slate-600">พนักงานที่สำรองจ่าย {!payee && <span className="text-rose-600">* ต้องเลือก</span>}
                  <select className="input mt-1 w-full sm:w-72" value={payee} onChange={(e) => setPayee(e.target.value)}><option value="">เลือกพนักงาน</option>{payees.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
              )}
            </div>
            <label className="block text-xs font-medium text-slate-600">หมายเหตุ (ถ้ามี)<input className="input mt-1 w-full" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></label>
            {err && <div role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</div>}
          </div>
          <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 px-5 py-3">
            <button type="button" className="btn-secondary min-h-[44px] px-4" onClick={onClose}>ปิด</button>
            <button type="button" className="btn-primary min-h-[44px] px-5" disabled={!canSave} onClick={save}>{busy ? "กำลังบันทึก…" : "นำเข้า ACCOUNTA"}</button>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
