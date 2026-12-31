"use client";
import { useState } from "react";
import { fmtMoney } from "@/lib/format";

// Transfer reference codes of one purchase (owner 2026-12-31): issue a code per transfer, copy it into the bank transfer's memo,
// then record the payment with that code. The bank statement line carrying the same code is matched to the payment automatically.
export type TRef = { id: number; code: string; amount: number; status: "issued" | "booked" | "cleared" | "void"; note: string; issuedAt: string; issuedByName: string | null; voidReason: string | null };
const STATUS: Record<TRef["status"], { label: string; cls: string }> = {
  issued: { label: "รอโอน", cls: "bg-amber-100 text-amber-800" },
  booked: { label: "บันทึกจ่ายแล้ว รอตรงกับสเตทเมนต์", cls: "bg-sky-100 text-sky-800" },
  cleared: { label: "ตรงกับสเตทเมนต์แล้ว", cls: "bg-emerald-100 text-emerald-800" },
  void: { label: "ยกเลิก", cls: "bg-slate-200 text-slate-600" }
};

export async function copyText(t: string): Promise<boolean> { try { await navigator.clipboard.writeText(t); return true; } catch { window.prompt("คัดลอกรหัสนี้", t); return false; } }

export function CopyCode({ code }: { code: string }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="rounded-lg bg-slate-900 px-2.5 py-1 font-mono text-sm font-bold tracking-wide text-white" onClick={async () => { if (await copyText(code)) { setDone(true); setTimeout(() => setDone(false), 1500); } }}>{done ? "คัดลอกแล้ว" : code}</button>;
}

export default function TransferRefs({ refs, total, required, canAct, isOwner, busy, act }: {
  refs: TRef[]; total: number; required: boolean; canAct: boolean; isOwner: boolean; busy: boolean; act: (b: Record<string, unknown>) => Promise<boolean>;
}) {
  const live = refs.filter((r) => r.status !== "void");
  const left = Math.round((total - live.reduce((s, r) => s + r.amount, 0)) * 100) / 100;
  const [amt, setAmt] = useState(""); const [note, setNote] = useState("");
  const [voiding, setVoiding] = useState<number | null>(null); const [why, setWhy] = useState("");
  const amount = Number(amt.replace(/,/g, ""));
  return (
    <div className="space-y-2 rounded-xl border border-slate-200 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <div className="font-semibold text-slate-700">รหัสอ้างอิงโอน</div>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${required ? "bg-rose-600 text-white" : "bg-slate-200 text-slate-600"}`}>{required ? "บังคับใช้" : "ยังไม่บังคับ"}</span>
        {isOwner && <button type="button" className="btn-secondary ml-auto text-xs" disabled={busy} onClick={() => { if (window.confirm(required ? "ปิดกติกาบังคับใช้รหัสอ้างอิงโอนใช่ไหม" : "เปิดกติกา: ต่อไปบันทึกจ่ายแบบโอนต้องมีรหัส และรายการโอนออกในสเตทเมนต์ที่ไม่มีรหัสจะถูกตรวจสอบ ยืนยันใช่ไหม")) void act({ action: "set_ref_required", ref_on: !required }); }}>{required ? "ปิดกติกาบังคับ" : "เปิดกติกาบังคับ"}</button>}
      </div>
      <p className="text-xs text-slate-500">ออกรหัสก่อนโอนทุกครั้ง แล้วคัดลอกไปแปะในช่องบันทึกช่วยจำของรายการโอนในแอปธนาคาร ตอนบันทึกการจ่ายให้เลือกรหัสนี้ ระบบจะจับคู่กับสเตทเมนต์ให้เอง</p>
      {refs.length === 0 && <p className="text-xs text-slate-500">ยังไม่มีรหัสของใบสั่งซื้อนี้</p>}
      {refs.map((r) => (
        <div key={r.id} className={`flex flex-wrap items-center gap-2 rounded-lg border p-2 ${r.status === "void" ? "border-slate-200 opacity-60" : "border-slate-200"}`}>
          {r.status === "void" ? <span className="font-mono text-sm font-bold text-slate-500 line-through">{r.code}</span> : <CopyCode code={r.code} />}
          <span className="tabular-nums text-slate-800">฿{fmtMoney(r.amount)}</span>
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span>
          <span className="text-[11px] text-slate-500">{r.note ? `${r.note} · ` : ""}{r.issuedByName ?? ""}{r.voidReason ? ` · เหตุผลที่ยกเลิก: ${r.voidReason}` : ""}</span>
          {canAct && r.status === "issued" && (voiding === r.id
            ? <span className="ml-auto flex flex-wrap gap-1.5"><input className="input !py-1 text-xs" placeholder="เหตุผลที่ยกเลิก" maxLength={200} value={why} onChange={(e) => setWhy(e.target.value)} /><button type="button" className="btn-secondary text-xs" disabled={busy || why.trim().length < 5} onClick={async () => { if (await act({ action: "void_ref", ref_id: r.id, ref_reason: why.trim() })) { setVoiding(null); setWhy(""); } }}>ยืนยันยกเลิก</button></span>
            : <button type="button" className="btn-secondary ml-auto text-xs" onClick={() => setVoiding(r.id)}>ยกเลิกรหัส</button>)}
        </div>
      ))}
      {canAct && left > 0 && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-slate-600">ยอดที่จะโอนครั้งนี้ (บาท) <span className="text-slate-400">คงเหลือที่ยังไม่ออกรหัส ฿{fmtMoney(left)}</span>
            <input className="input mt-1 text-right" inputMode="decimal" placeholder={String(left)} value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^\d.,]/g, ""))} /></label>
          <label className="min-w-[10rem] flex-1 text-xs text-slate-600">หมายเหตุ (ถ้ามี)<input className="input mt-1" maxLength={200} placeholder="เช่น มัดจำ งวดที่ 1" value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <button type="button" className="btn-primary text-sm" disabled={busy} onClick={async () => { const v = amt.trim() ? amount : left; if (!(v > 0)) return; if (await act({ action: "issue_ref", ref_amount: v, ref_note: note.trim() })) { setAmt(""); setNote(""); } }}>ออกรหัสโอน</button>
        </div>
      )}
      {canAct && left <= 0 && live.length > 0 && <p className="text-xs text-slate-500">ออกรหัสครบยอดใบสั่งซื้อแล้ว</p>}
    </div>
  );
}

/** Pick the code of the transfer being recorded: only codes still waiting for their payment, for exactly this amount. */
export function RefPicker({ refs, amount, value, onChange, required }: { refs: TRef[]; amount: number; value: string; onChange: (code: string) => void; required: boolean }) {
  const open = refs.filter((r) => r.status === "issued");
  const fit = open.filter((r) => Math.abs(r.amount - amount) < 0.005);
  return (
    <label className="block text-xs font-medium text-slate-600">รหัสอ้างอิงโอน {required ? <span className="text-rose-600">* ต้องเลือก</span> : <span className="text-slate-400">(ถ้ามี)</span>}
      <select className="input mt-1" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{fit.length ? "เลือกรหัส" : `ไม่มีรหัสยอด ฿${fmtMoney(amount)} — ออกรหัสที่ใบสั่งซื้อก่อน`}</option>
        {fit.map((r) => <option key={r.id} value={r.code}>{r.code} · ฿{fmtMoney(r.amount)}{r.note ? ` · ${r.note}` : ""}</option>)}
      </select>
    </label>
  );
}
