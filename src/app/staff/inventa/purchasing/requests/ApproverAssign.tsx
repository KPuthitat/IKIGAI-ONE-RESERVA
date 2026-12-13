"use client";

import { useEffect, useState } from "react";
import { fmtMoney } from "@/lib/format";
import { apiUrl } from "@/lib/url";
import { api, type Detail } from "./types";

const URL_ = "/api/admin/accounta/purchasing";
type Acct = NonNullable<Detail["accounts"]>[number];
/** One line that tells the accounts apart: bank · type · last 4 digits — then the account's name (many accounts share the company name). */
const acctLabel = (a: Acct) => `${[a.bank, a.type].filter(Boolean).join(" · ") || "บัญชีธนาคาร"} ····${a.last4 ?? "—"} — ${a.name}`;

// Before approving (owner 2026-12-12): the requester may have keyed the wrong category or left the paying account empty, so the approver chooses the paying account
// (and can add one that is missing) and the budget box the request is charged to, seeing what is left in each box. Saved straight away; approving needs an account.
export default function ApproverAssign({ id, pr, boxes, accounts, total, isApprover, onChanged }: {
  id: number; pr: { category: string; payAccountId: number | null; total: number };
  boxes: NonNullable<Detail["boxes"]>; accounts: NonNullable<Detail["accounts"]>; total: number; isApprover: boolean; onChanged: () => Promise<void> | void;
}) {
  const [category, setCategory] = useState(pr.category);
  const [account, setAccount] = useState<string>(pr.payAccountId ? String(pr.payAccountId) : "");
  const [list, setList] = useState(accounts);
  const [adding, setAdding] = useState(false);
  const [nf, setNf] = useState({ name: "", bank: "", type: "", no: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setCategory(pr.category); setAccount(pr.payAccountId ? String(pr.payAccountId) : ""); }, [pr.category, pr.payAccountId]);
  useEffect(() => setList(accounts), [accounts]);

  async function save(next: { category?: string; account?: string }) {
    setBusy(true); setErr(null);
    const r = await api(apiUrl(URL_), { method: "POST", body: { id, action: "assign", assign_category: next.category ?? category, assign_account: (next.account ?? account) ? Number(next.account ?? account) : null } });
    setBusy(false);
    if (!r.ok) { setErr(r.j.message ?? "บันทึกไม่สำเร็จ"); return; }
    await onChanged();
  }
  async function addAccount() {
    setBusy(true); setErr(null);
    const r = await api<{ id: number; accounts: typeof list }>(apiUrl(URL_), { method: "POST", body: { action: "add_account", acct_name: nf.name, acct_bank: nf.bank, acct_type: nf.type, acct_no: nf.no } });
    setBusy(false);
    if (!r.ok) { setErr(r.j.message ?? "เพิ่มบัญชีไม่สำเร็จ"); return; }
    setList(r.j.accounts); setAdding(false); setNf({ name: "", bank: "", type: "", no: "" });
    setAccount(String(r.j.id)); await save({ account: String(r.j.id) });
  }

  const box = boxes.find((b) => b.category === category);
  const cur = box?.remaining ?? 0;
  const after = Math.round((cur - total) * 100) / 100;
  return (
    <div className="space-y-3 rounded-xl border-2 border-sky-200 bg-sky-50/50 p-3">
      <div>
        <div className="text-sm font-bold text-slate-800">ตรวจก่อนอนุมัติ · บัญชีที่ชำระและกล่องงบที่ตัด</div>
        <div className="text-[11px] text-slate-500">ผู้ขออาจลงไม่ถูก — เลือกให้ถูกก่อนอนุมัติ ระบบบันทึกทันทีที่เลือก (เปลี่ยนบัญชีอาจเปลี่ยนผู้ที่อนุมัติได้ตามกติกาของบัญชี)</div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs font-medium text-slate-600">บัญชีที่ชำระ {!account && <span className="text-rose-600">* ต้องเลือก</span>}
          <select className="input mt-1 w-full" value={account} disabled={busy} onChange={(e) => { setAccount(e.target.value); void save({ account: e.target.value }); }}>
            <option value="">ยังไม่ระบุ</option>{list.map((a) => <option key={a.id} value={a.id}>{acctLabel(a)}</option>)}
          </select>
          {(() => { const a = list.find((x) => String(x.id) === account); return a ? <span className="mt-1 block rounded-lg bg-white px-2 py-1.5 text-[11px] leading-snug text-slate-600"><b className="text-slate-800">{[a.bank, a.type].filter(Boolean).join(" · ") || "บัญชีธนาคาร"}</b>{a.last4 ? ` · เลขท้าย ${a.last4}` : ""}<br />ชื่อบัญชี: {a.name}</span> : null; })()}
          {isApprover && !adding && <button type="button" className="mt-1 text-xs font-semibold text-brand hover:underline" onClick={() => setAdding(true)}>+ เพิ่มบัญชีที่ชำระ</button>}
        </label>
        <label className="block text-xs font-medium text-slate-600">ตัดงบจากกล่อง (หมวดค่าใช้จ่าย)
          <select className="input mt-1 w-full" value={category} disabled={busy} onChange={(e) => { setCategory(e.target.value); void save({ category: e.target.value }); }}>
            {boxes.map((b) => <option key={b.category} value={b.category}>{b.category} · {b.hasBudget || b.scope === "month" ? `เหลือ ฿${fmtMoney(b.remaining)}` : "ยังไม่ตั้งงบ"}</option>)}
          </select>
        </label>
      </div>
      {adding && (
        <div className="space-y-2 rounded-lg bg-white p-3">
          <label className="block text-[11px] text-slate-500">ชื่อบัญชี
            <input className="input mt-0.5 w-full" placeholder="เช่น KBANK ออมทรัพย์ ····1234" value={nf.name} onChange={(e) => setNf({ ...nf, name: e.target.value })} />
          </label>
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="block text-[11px] text-slate-500">ธนาคาร
              <input className="input mt-0.5 w-full" placeholder="เช่น ไทยพาณิชย์" value={nf.bank} onChange={(e) => setNf({ ...nf, bank: e.target.value })} />
            </label>
            <label className="block text-[11px] text-slate-500">ประเภทบัญชี <span className="text-slate-400">(เลือกหรือพิมพ์เอง)</span>
              <input className="input mt-0.5 w-full" list="pay-account-types" placeholder="เลือก / พิมพ์" value={nf.type} onChange={(e) => setNf({ ...nf, type: e.target.value })} />
              <datalist id="pay-account-types"><option value="ออมทรัพย์" /><option value="กระแสรายวัน" /><option value="เดินสะพัด" /><option value="ฝากประจำ" /></datalist>
            </label>
            <label className="block text-[11px] text-slate-500">เลขที่บัญชี
              <input className="input mt-0.5 w-full" inputMode="numeric" placeholder="เลขที่บัญชี" value={nf.no} onChange={(e) => setNf({ ...nf, no: e.target.value })} />
            </label>
          </div>
          <div className="flex gap-2"><button type="button" className="btn-primary text-sm" disabled={busy || !nf.name.trim()} onClick={() => void addAccount()}>บันทึกบัญชี</button><button type="button" className="btn-secondary text-sm" onClick={() => setAdding(false)}>ยกเลิก</button></div>
        </div>
      )}
      <div className={`rounded-lg px-3 py-2 text-sm ${after < 0 ? "bg-rose-50 text-rose-800" : "bg-white text-slate-700"}`}>
        กล่อง <b>{category}</b> {box?.scope === "month" ? "(งบเดือนนี้)" : "(งบทั้งปี)"}: เหลือ ฿{fmtMoney(cur)} → หลังอนุมัติใบนี้ (฿{fmtMoney(total)}) เหลือ <b>฿{fmtMoney(after)}</b>{after < 0 ? " — เกินงบ" : ""}
      </div>
      {err && <div className="text-sm text-rose-600">{err}</div>}
    </div>
  );
}
