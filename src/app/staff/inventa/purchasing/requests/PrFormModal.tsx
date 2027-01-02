"use client";

import { visibleCategories, categoryLabel } from "@/lib/category-scope";
import ItemCodeAdd from "@/app/components/ItemCodeAdd";
import NewItemModal from "./NewItemModal";
import VendorPicker from "./VendorPicker";
import ItemNameInput from "./ItemNameInput";
import ModalPortal from "@/app/components/ModalPortal";
import { useEffect, useState } from "react";
import { fmtMoney } from "@/lib/format";
import { apiUrl } from "@/lib/url";
import { api, KIND_LABEL, type Detail, type Overview, type Usage } from "./types";

type Row = { description: string; qty: string; unit: string; price: string; itemId?: number | null; category?: string };
const blank = (): Row => ({ description: "", qty: "1", unit: "", price: "" });
const n = (s: string) => { const x = Number(s.replace(/,/g, "")); return Number.isFinite(x) ? x : 0; };

// VAT as a typed amount (owner 2026-12-12): part of a bill may carry VAT and part not, so the amount is free; the buttons fill the usual cases.
function VatField({ value, onChange, subtotal }: { value: string; onChange: (v: string) => void; subtotal: number }) {
  const seven = Math.round(subtotal * 7) / 100;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-slate-500">VAT (฿)</span>
      <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
        <input className="input !w-28 !py-1.5 text-right tabular-nums" inputMode="decimal" placeholder="0.00" value={value} onChange={(e) => onChange(e.target.value)} aria-label="ยอด VAT" />
        <button type="button" className="chip" onClick={() => onChange("")}>ไม่มี</button>
        <button type="button" className="chip whitespace-nowrap" onClick={() => onChange(seven ? String(seven) : "")}>7% ทั้งบิล</button>
      </span>
    </div>
  );
}

/** The totals box: before VAT, VAT (typed), grand total. */
function Totals({ subtotal, total, vatText, setVatText }: { subtotal: number; total: number; vatText: string; setVatText: (v: string) => void }) {
  return (
    <div className="ml-auto w-full max-w-sm space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-sm">
      <div className="flex items-center justify-between text-slate-600"><span>ยอดก่อน VAT</span><span className="tabular-nums">฿{fmtMoney(subtotal)}</span></div>
      <VatField value={vatText} onChange={setVatText} subtotal={subtotal} />
      <div className="flex items-center justify-between border-t border-slate-200 pt-2 text-base font-bold text-slate-800"><span>รวมทั้งสิ้น</span><span className="tabular-nums">฿{fmtMoney(total)}</span></div>
    </div>
  );
}

const DEFAULT_TITLES = ["วัตถุดิบเพิ่มเติม", "ของใช้สิ้นเปลืองประจำสัปดาห์", "วัสดุสำนักงาน", "ซ่อมบำรุง"];
const DEFAULT_REASONS = ["สั่งซื้อวัตถุดิบ/ของใช้ประจำตามโควตา", "ของใกล้หมด ต้องเติมสต็อก", "ทดแทนของเสีย/ชำรุด", "ใช้งานประจำวัน", "เตรียมรองรับงาน/กิจกรรม"];

/** One-tap phrases under a text field: the branch's most used first, then a few generic ones. */
function Chips({ items, onPick, active }: { items: string[]; onPick: (v: string) => void; active: string }) {
  if (items.length === 0) return null;
  return (
    <span className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label="เลือกข้อความที่ใช้บ่อย">
      {items.map((t) => (
        <button key={t} type="button" onClick={() => onPick(t)} aria-pressed={active.trim() === t}
          className={`rounded-full border px-2.5 py-1 text-xs ${active.trim() === t ? "border-brand bg-brand/10 font-semibold text-brand" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}>{t}</button>
      ))}
    </span>
  );
}
const uniq = (a: string[]) => a.filter((x, i) => x && a.indexOf(x) === i).slice(0, 10);

// New / edited purchase request (draft). Shows the budget effect live and asks for a reason when it would exceed the budget.
export default function PrFormModal({ data, editId, defaultBranch, onClose, onSaved }: {
  data: Overview; editId: number | null; defaultBranch: number | undefined; onClose: () => void; onSaved: (id: number) => void;
}) {
  const allowed = data.me.isApprover ? data.branches : data.branches.filter((b) => data.me.adminBranchIds.includes(b.id) || (data.me.delegatedBranchIds ?? []).includes(b.id));
  // A request belongs to the branch the person is working in (owner 2026-12-12): its vendors, items, approvers and budget are all that branch's, so the branch is fixed, not switchable.
  const activeAllowed = data.activeBranchId != null && allowed.some((b) => b.id === data.activeBranchId) ? data.activeBranchId : null;
  const [branchId, setBranchId] = useState<number>(activeAllowed ?? (defaultBranch && allowed.some((b) => b.id === defaultBranch) ? defaultBranch : (allowed[0]?.id ?? 0)));
  const [category, setCategory] = useState(visibleCategories(data.categories, data.catScope, activeAllowed ?? defaultBranch ?? allowed[0]?.id)[0]?.name ?? data.categories[0]?.name ?? "");
  const [title, setTitle] = useState(""); const [reason, setReason] = useState(""); const [needed, setNeeded] = useState("");
  const [vendorId, setVendorId] = useState<string>(""); const [vendorName, setVendorName] = useState("");
  const [newItemRow, setNewItemRow] = useState<number | null>(null);   // the line being entered as a brand-new stock item
  const [vatText, setVatText] = useState("");
  const [over, setOver] = useState("");
  const [payAccount, setPayAccount] = useState<string>("");
  const [dept, setDept] = useState<string>("");
  // why no Memo (owner 2026-12-08): the prepared text for a new PR, the saved one when editing
  const [skip, setSkip] = useState<string>(data.memoSkipDefault ?? "");
  const [rows, setRows] = useState<Row[]>([blank()]);
  // lump-sum mode (owner 2026-12-11): a vendor + one amount + a typed description, no itemised lines
  // a new PR starts as amount + text; itemised lines are an add-on
  const [lump, setLump] = useState(editId == null); const [lumpAmount, setLumpAmount] = useState(""); const [lumpNote, setLumpNote] = useState("");
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(editId == null);
  const [editStatus, setEditStatus] = useState<string>("draft");   // not a draft: this is an edit after sending, with a required reason (owner 2027-01-02)
  const [editNote, setEditNote] = useState("");
  const postSend = editId != null && editStatus !== "draft";

  useEffect(() => {
    if (editId == null) return;
    void (async () => {
      const r = await api<Detail>(apiUrl(`/api/admin/accounta/purchasing?id=${editId}`));
      if (!r.ok) { setErr(r.j.message ?? "โหลดไม่สำเร็จ"); return; }
      const { pr, items } = r.j; setEditStatus(pr.status);
      setBranchId(pr.branchId); setCategory(pr.category); setTitle(pr.title); setReason(pr.reason); setNeeded(pr.neededDate ?? "");
      setVendorId(pr.vendorId ? String(pr.vendorId) : ""); setVendorName(pr.vendorName); setVatText(pr.vatAmount > 0 ? String(pr.vatAmount) : ""); setOver(pr.overBudgetReason); setPayAccount(pr.payAccountId ? String(pr.payAccountId) : ""); setDept(pr.department ?? ""); setSkip(pr.memoSkipReason?.trim() ? pr.memoSkipReason : (data.memoSkipDefault ?? ""));
      setLump(!!pr.lumpSum);
      if (pr.lumpSum) { setLumpAmount(String(items[0]?.unitPrice ?? "")); setLumpNote(pr.lumpNote ?? ""); }
      setRows(items.map((i) => ({ description: i.description, qty: String(i.qty), unit: i.unit, price: String(i.unitPrice), itemId: i.inventaItemId ?? null, category: i.category ?? undefined })));
      setLoaded(true);
    })();
  }, [editId]);

  const subtotal = lump ? Math.round(n(lumpAmount) * 100) / 100 : Math.round(rows.reduce((s, r) => s + n(r.qty) * n(r.price), 0) * 100) / 100;
  const vatAmount = Math.min(Math.max(0, Math.round(n(vatText) * 100) / 100), subtotal);
  const total = Math.round((subtotal + vatAmount) * 100) / 100;
  // COG / COL are steered by the month (owner 2026-12-12): forecast sales × goal % − spent so far − open PRs, the same figure the server checks on submit.
  // Every other category keeps its yearly budget.
  const [monthly, setMonthly] = useState<{ usage: Usage | null; key: string } | null>(null);
  const needMonth = (needed || new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)).slice(0, 7);
  const monthKey = `${branchId}|${category}|${needMonth}`;
  useEffect(() => {
    let live = true;
    void api<{ usage: Usage | null }>(apiUrl(`/api/admin/accounta/purchasing?monthly=1&branch_id=${branchId}&category=${encodeURIComponent(category)}&ym=${needMonth}`)).then((r) => { if (live) setMonthly({ usage: r.ok ? r.j.usage ?? null : null, key: monthKey }); });
    return () => { live = false; };
  }, [monthKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const monthUsage = monthly && monthly.key === monthKey ? monthly.usage : null;
  const usage = monthUsage ?? data.usage.find((u) => u.branchId === branchId && u.category === category);
  const remaining = usage?.remaining ?? 0;
  const after = Math.round((remaining - total) * 100) / 100;
  const isOver = total > 0 && after < 0;
  const cats = visibleCategories(data.categories, data.catScope, branchId);   // this branch's categories under its own names (owner 2026-12-19)
  useEffect(() => { if (cats.length && !cats.some((c) => c.name === category)) setCategory(cats[0].name); }, [branchId]); // eslint-disable-line react-hooks/exhaustive-deps
  const kind = data.categories.find((c) => c.name === category)?.kind ?? "opex";
  const vendors = data.vendors[branchId] ?? [];
  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));

  async function save(submit: boolean) {
    setBusy(true); setErr(null);
    try {
      const pr = {
        ...(editId ? { id: editId } : {}), ...(postSend ? { edit_note: editNote.trim() } : {}), branch_id: branchId, category, title, reason, needed_date: needed || null,
        vendor_id: vendorId ? Number(vendorId) : null, vendor_name: vendorId ? undefined : vendorName, vat_amount: vatAmount,over_budget_reason: over, memo_skip_reason: skip.trim(), pay_account_id: payAccount ? Number(payAccount) : null, department: dept,
        items: lump ? [] : rows.filter((r) => r.description.trim()).map((r) => ({ description: r.description, qty: n(r.qty), unit: r.unit, unit_price: n(r.price), inventa_item_id: r.itemId ?? null, category: r.category || null })),
        ...(lump ? { lump_amount: n(lumpAmount), lump_note: lumpNote } : {})
      };
      const s = await api<{ id: number }>(apiUrl("/api/admin/accounta/purchasing"), { method: "POST", body: { action: "save_pr", pr, then_submit: submit } });
      if (!s.ok) { setErr(s.j.message ?? "บันทึกไม่สำเร็จ"); return; }
      if (submit) {
        const r = await api(apiUrl("/api/admin/accounta/purchasing"), { method: "POST", body: { action: "submit", id: s.j.id } });
        if (!r.ok) { setErr(r.j.message ?? "ส่งอนุมัติไม่สำเร็จ"); onSaved(s.j.id); return; }
      }
      onSaved(s.j.id);
    } finally { setBusy(false); }
  }

  return (
    <ModalPortal><div className="fixed inset-0 z-[100] flex items-start justify-center bg-black/50 p-3 overflow-y-auto" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl max-w-3xl w-full my-auto" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 pt-5 pb-3 border-b border-slate-100 flex items-center justify-between">
          <div className="text-lg font-bold text-slate-800">{editId ? "Edit purchase request (ใบขอซื้อ) แก้ไขใบขอซื้อ" : "Create purchase request (ใบขอซื้อ) สร้างใบขอซื้อ"}</div>
          <button type="button" className="text-slate-400 hover:text-slate-600 text-xl leading-none" onClick={onClose} aria-label="ปิด">×</button>
        </div>
        {!loaded ? <div className="p-6 text-sm text-slate-400">กำลังโหลด…</div> : (
          <div className="px-6 py-4 space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="field"><span>สาขา</span><select className="input" value={branchId} disabled={!!editId || activeAllowed != null} onChange={(e) => { setBranchId(Number(e.target.value)); setVendorId(""); }}>{allowed.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
              {allowed.length === 0 && <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800 sm:col-span-2">ยังไม่มีสาขาที่ท่านเปิดใบขอซื้อได้ในวันนี้ กรุณาขอให้หัวหน้ากดรับทราบการคีย์ใบขอซื้อแทน (<a className="font-semibold underline" href={apiUrl("/staff/inventa/purchasing/requests/delegations")}>ไปหน้าขอให้หัวหน้ารับทราบ</a>) หรือติดต่อผู้ดูแลระบบให้กำหนดสิทธิ์สาขา</p>}
              <label className="field"><span>หมวดค่าใช้จ่าย <span className={`tag ${kind === "capex" ? "tag-info" : "tag-mute"} ml-1`}>{KIND_LABEL[kind]}</span></span>
                <select className="input" value={category} onChange={(e) => setCategory(e.target.value)}>{cats.map((c) => <option key={c.name} value={c.name}>{c.label}</option>)}</select></label>
              <label className="block"><span className="label">จ่ายจากบัญชี</span>
                <select className="input" value={payAccount} onChange={(e) => setPayAccount(e.target.value)}><option value="">ไม่ระบุ</option>{data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}{a.last4 ? ` · ${a.last4}` : ""}</option>)}</select>
                <span className="text-[11px] text-slate-500">บัญชีที่เลือกกำหนดว่าใครอนุมัติได้ และกี่คน ตามยอดเงิน</span></label>
              {(data.departments?.[branchId]?.length ?? 0) > 0 && (
                <label className="field"><span>แผนก (ผังองค์กร)</span>
                  <select className="input" value={dept} onChange={(e) => setDept(e.target.value)}><option value="">ตามแผนกของผู้ขอ</option>{data.departments![branchId].map((d) => <option key={d} value={d}>{d}</option>)}</select>
                  <span className="text-[11px] text-slate-500">หัวหน้าแผนกที่อนุมัติได้คือหัวหน้าของแผนกนี้</span></label>
              )}
              <label className="field sm:col-span-2"><span>เรื่องที่ขอซื้อ</span><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="เลือกจากรายการด้านล่าง หรือพิมพ์เอง เช่น เครื่องวัดความดันเพิ่ม 2 เครื่อง" /><Chips items={uniq([...(data.phrases?.[branchId]?.titles ?? []), ...DEFAULT_TITLES])} onPick={setTitle} active={title} /></label>
              <label className="field sm:col-span-2"><span>เหตุผล / ความจำเป็น</span><textarea className="input" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="เลือกจากรายการด้านล่าง หรือพิมพ์เอง" /><Chips items={uniq([...(data.phrases?.[branchId]?.reasons ?? []), ...DEFAULT_REASONS])} onPick={setReason} active={reason} /></label>
              <label className="field sm:col-span-2"><span>Reason for skipping memorandum เหตุผลที่ไม่ทำบันทึกข้อความ <span className="text-slate-400 font-normal">· ใช้ข้อความตั้งต้นได้ หรือแก้ตามจริง</span></span><textarea className="input" rows={2} maxLength={500} value={skip} onChange={(e) => setSkip(e.target.value)} /></label>
              <label className="field"><span>ต้องการใช้ภายในวันที่</span><input type="date" className="input" value={needed} onChange={(e) => setNeeded(e.target.value)} /></label>
              <label className="field"><span>ผู้ขาย</span>
                <VendorPicker vendors={vendors} vendorId={vendorId} vendorName={vendorName} onChange={(id, name) => { setVendorId(id); setVendorName(name); }} />
              </label>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="label">{lump ? "ยอดและรายละเอียด" : "รายการ"}</div>
                <button type="button" className="text-xs text-brand hover:underline" onClick={() => setLump((v) => !v)}>{lump ? "+ แยกเป็นรายการ" : "ใช้ยอดรวมแทน"}</button>
              </div>
              {lump ? (
                <div className="space-y-2 rounded-xl border border-sky-200 bg-sky-50/60 p-3">
                  
                  {!vendorId && !vendorName.trim() && <p className="text-xs text-rose-600">ต้องเลือกหรือพิมพ์ชื่อผู้ขายด้านบนก่อน</p>}
                  <label className="field"><span>ยอดรวม (ก่อน VAT) บาท</span><input className="input text-right" inputMode="decimal" value={lumpAmount} onChange={(e) => setLumpAmount(e.target.value.replace(/[^\d.,]/g, ""))} placeholder="0.00" /></label>
                  <label className="field"><span>รายละเอียด (บันทึกข้อความ)</span>
                    <textarea className="input" rows={3} maxLength={1000} value={lumpNote} onChange={(e) => setLumpNote(e.target.value)} placeholder="พิมพ์รายละเอียดที่ต้องการซื้อ" /></label>
                </div>
              ) : (<>
              <div className="space-y-3">
                {rows.map((r, i) => (
                  <div key={i} className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/50 p-3">
                    <div className="flex items-start gap-2">
                      <ItemNameInput className="min-w-0 flex-1" value={r.description} searchable={data.activeBranchId == null || branchId === data.activeBranchId} supplierId={vendorId ? Number(vendorId) : null}
                        onText={(v) => set(i, { description: v, ...(r.itemId ? { itemId: null } : {}) })}
                        onPick={(it) => setRows((rs) => { const dup = rs.findIndex((x, k) => k !== i && x.itemId === it.id); if (dup >= 0) return rs.map((x, k) => (k === dup ? { ...x, qty: String(n(x.qty) + 1) } : x)).filter((_, k) => k !== i);
                          return rs.map((x, k) => (k === i ? { ...x, description: it.name, unit: it.unit, price: it.price ? String(it.price) : x.price, itemId: it.id, category: it.category ?? x.category } : x)); })} />
                      <button type="button" className="mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-lg text-rose-400 hover:bg-rose-50 hover:text-rose-600" onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((_, k) => k !== i) : rs))} aria-label="ลบรายการ">×</button>
                    </div>
                    {!r.itemId && r.description.trim() && (data.activeBranchId == null || branchId === data.activeBranchId) && (
                      <button type="button" className="text-xs font-semibold text-brand underline-offset-2 hover:underline" onClick={() => setNewItemRow(i)}>ไม่พบในคลัง? บันทึกเป็นรายการใหม่เข้าคลัง</button>
                    )}
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <label className="block text-[11px] text-slate-500">จำนวน<input className="input mt-0.5 w-full text-right" inputMode="decimal" value={r.qty} onChange={(e) => set(i, { qty: e.target.value })} /></label>
                      <label className="block text-[11px] text-slate-500">หน่วย<input className="input mt-0.5 w-full" value={r.unit} onChange={(e) => set(i, { unit: e.target.value })} /></label>
                      <label className="block text-[11px] text-slate-500">ราคา/หน่วย (฿)<input className="input mt-0.5 w-full text-right" inputMode="decimal" placeholder="0.00" value={r.price} onChange={(e) => set(i, { price: e.target.value })} /></label>
                      <div className="block text-[11px] text-slate-500">รวม (฿)<div className="mt-0.5 flex h-[42px] items-center justify-end rounded-xl bg-white px-3 text-sm font-semibold tabular-nums text-slate-800 whitespace-nowrap">{fmtMoney(n(r.qty) * n(r.price))}</div></div>
                    </div>
                    <select className="input w-full !py-1.5 text-xs text-slate-600" value={r.category ?? ""} onChange={(e) => set(i, { category: e.target.value })} aria-label="หมวดค่าใช้จ่ายของรายการ">
                      <option value="">หมวดบัญชี: ตามหัวใบขอซื้อ ({categoryLabel(category, data.catScope, branchId)})</option>{cats.filter((c) => c.name !== category).map((c) => <option key={c.name} value={c.name}>หมวดบัญชี: {c.label}</option>)}
                    </select>
                  </div>
                ))}
              </div>
              <div className="mt-3 space-y-3">
                <ItemCodeAdd supplierId={vendorId ? Number(vendorId) : null} disabled={data.activeBranchId != null && branchId !== data.activeBranchId} onItem={(it) => setRows((rs) => {
                  const hit = rs.findIndex((r) => r.itemId === it.id);
                  if (hit >= 0) return rs.map((r, k) => (k === hit ? { ...r, qty: String(n(r.qty) + 1) } : r));   // the same item again: one more, not a second line
                  const line = { description: it.name, qty: "1", unit: it.unit, price: it.price ? String(it.price) : "", itemId: it.id, category: it.category ?? undefined };
                  const empty = rs.findIndex((r) => !r.description.trim() && !r.price.trim());
                  return empty >= 0 ? rs.map((r, k) => (k === empty ? line : r)) : [...rs, line];
                })} />
                <button type="button" className="w-full rounded-xl border border-dashed border-brand/50 py-2 text-sm font-medium text-brand hover:bg-brand/5" onClick={() => setRows((rs) => [...rs, blank()])}>+ เพิ่มรายการ</button>
                <Totals subtotal={subtotal} total={total} vatText={vatText} setVatText={setVatText} />
              </div>
              </>)}
              {lump && <div className="mt-2"><Totals subtotal={subtotal} total={total} vatText={vatText} setVatText={setVatText} /></div>}
            </div>

            <div className={`rounded-xl border px-4 py-3 text-sm ${isOver ? "border-rose-300 bg-rose-50" : "border-slate-200 bg-slate-50"}`}>
              <div className="font-semibold text-slate-700">Budget impact ผลต่องบ {KIND_LABEL[kind]} · {category} ({monthUsage ? `เดือน ${needMonth}` : `ปี ${data.year + 543}`})</div>
              {monthUsage?.calc && <div className="mt-0.5 text-xs text-slate-500">งบเดือน = ยอดขายคาดการณ์ ฿{fmtMoney(monthUsage.calc.forecast)} × เป้าหมาย {monthUsage.calc.pct}% · หักที่ใช้ไปแล้วถึงวันนี้ ฿{fmtMoney(monthUsage.calc.mtd)} และใบขอซื้อที่ผูกพัน ฿{fmtMoney(monthUsage.committed)}</div>}
              <div className="mt-1 text-slate-600">งบ ฿{fmtMoney(usage?.budget ?? 0)} · ใช้จริง ฿{fmtMoney(usage?.actual ?? 0)} · ผูกพัน ฿{fmtMoney(usage?.committed ?? 0)} → คงเหลือ <b>฿{fmtMoney(remaining)}</b></div>
              <div className={`mt-1 font-semibold ${isOver ? "text-rose-700" : "text-emerald-700"}`}>
                {total > 0 ? (isOver ? `เกินงบ ฿${fmtMoney(-after)} — ต้องใส่เหตุผลขอเกินงบก่อนส่งอนุมัติ` : `หลังขอซื้อนี้ คงเหลือ ฿${fmtMoney(after)}`) : "ใส่รายการและราคาเพื่อดูผลต่องบ"}
                {!usage?.budget && total > 0 && " (หมวดนี้ยังไม่ได้ตั้งงบ)"}
              </div>
              {isOver && <label className="field mt-2"><span>เหตุผลขอเกินงบ</span><textarea className="input" rows={2} value={over} onChange={(e) => setOver(e.target.value)} /></label>}
            </div>

            {postSend && (
              <label className="field rounded-xl border border-amber-300 bg-amber-50 p-3"><span className="font-semibold text-amber-900">เหตุผลที่แก้ไข (จำเป็น อย่างน้อย 5 ตัวอักษร)</span>
                <textarea className="input" rows={2} maxLength={500} value={editNote} onChange={(e) => setEditNote(e.target.value)} />
                <span className="text-xs text-amber-800">{editStatus === "submitted" ? "ใบนี้ยังรออนุมัติ — ลายเซนที่ให้ไว้แล้วจะถูกล้างและผู้อนุมัติได้รับแจ้งใหม่" : "อนุมัติแล้ว — ยอดเพิ่มขึ้นได้เฉพาะผู้ที่มีอำนาจอนุมัติยอดใหม่ ใบสั่งซื้อจะปรับตาม"}</span>
              </label>
            )}
            {err && <div className="text-sm text-rose-600">{err}</div>}
            <div className="flex flex-col-reverse sm:flex-row gap-2 sm:justify-end">
              <button type="button" className="btn-secondary text-sm" onClick={onClose}>ปิด</button>
              {postSend
                ? <button type="button" className="btn-primary text-sm" disabled={busy || editNote.trim().length < 5} onClick={() => save(false)}>{busy ? "…" : "บันทึกการแก้ไข"}</button>
                : <>
                    <button type="button" className="btn-secondary text-sm" disabled={busy} onClick={() => save(false)}>บันทึกร่าง</button>
                    <button type="button" className="btn-primary text-sm" disabled={busy} onClick={() => save(true)}>{busy ? "…" : "บันทึกและส่งอนุมัติ"}</button>
                  </>}
            </div>
          </div>
        )}
      </div>
      {newItemRow != null && rows[newItemRow] && (
        <ModalPortal><div onClick={(e) => e.stopPropagation()}><NewItemModal initialName={rows[newItemRow].description} initialUnit={rows[newItemRow].unit} initialPrice={rows[newItemRow].price} category={rows[newItemRow].category ?? null}
          vendors={data.vendors[branchId] ?? []} initialVendorId={vendorId} onClose={() => setNewItemRow(null)}
          onUse={(it) => { const i = newItemRow; setNewItemRow(null); setRows((rs) => { const dup = rs.findIndex((x, k) => k !== i && x.itemId === it.id); if (dup >= 0) return rs.map((x, k) => (k === dup ? { ...x, qty: String(n(x.qty) + 1) } : x)).filter((_, k) => k !== i);
            return rs.map((x, k) => (k === i ? { ...x, description: it.name, unit: it.unit || x.unit, price: it.price ? String(it.price) : x.price, itemId: it.id } : x)); }); }}
          onCreated={(it) => { const i = newItemRow; setNewItemRow(null); setRows((rs) => rs.map((x, k) => (k === i ? { ...x, description: it.name, unit: it.unit || x.unit, price: it.price ? String(it.price) : x.price, itemId: it.id } : x))); }} /></div></ModalPortal>
      )}
    </div></ModalPortal>
  );
}
