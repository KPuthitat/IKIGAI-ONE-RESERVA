"use client";

import { useEffect, useState } from "react";
import { apiUrl } from "@/lib/url";
import { api, type Detail } from "./types";

export type PayAcct = NonNullable<Detail["accounts"]>[number];
/** One line that tells the accounts apart: bank · type · last 4 digits — then the account's name (many accounts share the company name). */
export const acctLabel = (a: PayAcct) => {
  const detail = `${[a.bank, a.type].filter(Boolean).join(" · ") || "บัญชีธนาคาร"} ····${a.last4 ?? "—"}`;
  return a.nickname ? `${a.nickname} — ${detail}` : `${detail} — ${a.name}`;   // the nickname (KBiz, SCB ออมทรัพย์) leads when set
};

// The paying-account choice (owner 2026-12-14): used where money is really paid — the PO paid in advance and the goods receipt. Same look as the old approval panel.
export default function PayAccountPicker({ accounts, value, onChange, canAdd, label = "บัญชีที่ชำระ" }: { accounts: PayAcct[]; value: string; onChange: (v: string) => void; canAdd: boolean; label?: string }) {
  const [list, setList] = useState(accounts);
  const [adding, setAdding] = useState(false);
  const [nf, setNf] = useState({ name: "", nick: "", bank: "", type: "", no: "" });
  const [nick, setNick] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setList(accounts), [accounts]);
  async function addAccount() {
    setBusy(true); setErr(null);
    const r = await api<{ id: number; accounts: PayAcct[] }>(apiUrl("/api/admin/accounta/purchasing"), { method: "POST", body: { action: "add_account", acct_name: nf.name, acct_nickname: nf.nick, acct_bank: nf.bank, acct_type: nf.type, acct_no: nf.no } });
    setBusy(false);
    if (!r.ok) { setErr(r.j.message ?? "เพิ่มบัญชีไม่สำเร็จ"); return; }
    setList(r.j.accounts); setAdding(false); setNf({ name: "", nick: "", bank: "", type: "", no: "" }); onChange(String(r.j.id));
  }
  async function saveNick() {
    if (!value || nick == null) return;
    setBusy(true); setErr(null);
    const r = await api<{ accounts: PayAcct[] }>(apiUrl("/api/admin/accounta/purchasing"), { method: "POST", body: { action: "set_account_nickname", acct_id: Number(value), acct_nickname: nick } });
    setBusy(false);
    if (!r.ok) { setErr(r.j.message ?? "บันทึกชื่อเล่นไม่สำเร็จ"); return; }
    setList(r.j.accounts); setNick(null);
  }
  const a = list.find((x) => String(x.id) === value);
  return (
    <div className="space-y-2">
      <label className="block text-xs font-medium text-slate-600">{label} {!value && <span className="text-rose-600">* ต้องเลือก</span>}
        <select className="input mt-1 w-full" value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">เลือกบัญชี</option>{list.map((x) => <option key={x.id} value={x.id}>{acctLabel(x)}</option>)}
        </select>
      </label>
      {a && <span className="block rounded-lg bg-white px-2 py-1.5 text-[11px] leading-snug text-slate-600"><b className="text-slate-800">{[a.bank, a.type].filter(Boolean).join(" · ") || "บัญชีธนาคาร"}</b>{a.last4 ? ` · เลขท้าย ${a.last4}` : ""}<br />ชื่อบัญชี: {a.name}</span>}
      {a && canAdd && (nick == null
        ? <button type="button" className="text-xs font-semibold text-brand hover:underline" onClick={() => setNick(a.nickname ?? "")}>{a.nickname ? "แก้ชื่อเล่นบัญชี" : "ตั้งชื่อเล่นบัญชี"}</button>
        : <div className="flex flex-wrap items-center gap-2"><input className="input w-56" maxLength={40} placeholder="เช่น KBiz หรือ SCB ออมทรัพย์" value={nick} onChange={(e) => setNick(e.target.value)} /><button type="button" className="btn-primary text-sm" disabled={busy} onClick={() => void saveNick()}>บันทึกชื่อเล่น</button><button type="button" className="btn-secondary text-sm" onClick={() => setNick(null)}>ยกเลิก</button></div>)}
      {err && !adding && <div className="text-xs text-rose-600">{err}</div>}
      {canAdd && !adding && <button type="button" className="text-xs font-semibold text-brand hover:underline" onClick={() => setAdding(true)}>+ เพิ่มบัญชีที่ชำระ</button>}
      {adding && (
        <div className="space-y-2 rounded-lg bg-white p-3">
          <label className="block text-[11px] text-slate-500">ชื่อเล่นบัญชี <span className="text-slate-400">(ใช้เรียกในรายการเลือก)</span><input className="input mt-0.5 w-full" maxLength={40} placeholder="เช่น KBiz หรือ SCB ออมทรัพย์" value={nf.nick} onChange={(e) => setNf({ ...nf, nick: e.target.value })} /></label>
          <label className="block text-[11px] text-slate-500">ชื่อบัญชี<input className="input mt-0.5 w-full" placeholder="ชื่อเจ้าของบัญชีตามสมุดบัญชี" value={nf.name} onChange={(e) => setNf({ ...nf, name: e.target.value })} /></label>
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="block text-[11px] text-slate-500">ธนาคาร<input className="input mt-0.5 w-full" placeholder="เช่น ไทยพาณิชย์" value={nf.bank} onChange={(e) => setNf({ ...nf, bank: e.target.value })} /></label>
            <label className="block text-[11px] text-slate-500">ประเภทบัญชี <span className="text-slate-400">(เลือกหรือพิมพ์เอง)</span>
              <input className="input mt-0.5 w-full" list="pay-account-types" placeholder="เลือก / พิมพ์" value={nf.type} onChange={(e) => setNf({ ...nf, type: e.target.value })} />
              <datalist id="pay-account-types"><option value="ออมทรัพย์" /><option value="กระแสรายวัน" /><option value="เดินสะพัด" /><option value="ฝากประจำ" /></datalist></label>
            <label className="block text-[11px] text-slate-500">เลขที่บัญชี<input className="input mt-0.5 w-full" inputMode="numeric" placeholder="เลขที่บัญชี" value={nf.no} onChange={(e) => setNf({ ...nf, no: e.target.value })} /></label>
          </div>
          {err && <div className="text-xs text-rose-600">{err}</div>}
          <div className="flex gap-2"><button type="button" className="btn-primary text-sm" disabled={busy || !nf.name.trim()} onClick={() => void addAccount()}>บันทึกบัญชี</button><button type="button" className="btn-secondary text-sm" onClick={() => setAdding(false)}>ยกเลิก</button></div>
        </div>
      )}
    </div>
  );
}
