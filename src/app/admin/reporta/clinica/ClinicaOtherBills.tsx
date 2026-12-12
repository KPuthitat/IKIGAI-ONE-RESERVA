"use client";

import { useCallback, useEffect, useState } from "react";
import { apiUrl } from "@/lib/url";
import { thaiDate } from "@/lib/revshare";

type Bill = { id: number; billDate: string; customer: string; docNo: string; description: string; amount: number; paidDate: string | null; channel: string | null };
type Dup = { billNo: string; billDate: string; payer: string; net: number };
const baht = (n: number) => `${Math.round(n).toLocaleString("th-TH")} บาท`;
const today = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

// ยอดวางบิลอื่นๆ (owner 2026-12-12): money billed to a company / agency that is NOT in the HIS files. Counted in the month's total, receivable and
// payer mix, and posted to ACCOUNTA as a receivable until marked paid. Amounts that ARE in HIS (even insurer-type) must not be keyed here.
export default function ClinicaOtherBills({ ym, onChanged }: { ym: string; onChanged: () => void }) {
  const [data, setData] = useState<{ month: Bill[]; open: Bill[]; monthTotal: number; openTotal: number; customers: string[]; channels: string[] } | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ billDate: today(), customer: "", docNo: "", description: "", amount: "" });
  const [pay, setPay] = useState<{ id: number; date: string; channel: string } | null>(null);
  const [dup, setDup] = useState<Dup | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await fetch(apiUrl(`/api/admin/reporta/clinica-other-bills?ym=${ym}`), { cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) setData(j);
    } catch { /* hidden until it loads */ }
  }, [ym]);
  useEffect(() => { void load(); }, [load]);

  async function post(body: Record<string, unknown>): Promise<boolean> {
    setBusy(true); setErr("");
    try {
      const r = await fetch(apiUrl("/api/admin/reporta/clinica-other-bills"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({})) as { message?: string; error?: string; duplicate?: Dup };
      if (!r.ok) {
        if (j.error === "possible_duplicate" && j.duplicate) setDup(j.duplicate); else setErr(j.message ?? "บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง");
        return false;
      }
      await load(); onChanged();
      return true;
    } catch { setErr("เชื่อมต่อไม่ได้ ลองใหม่อีกครั้ง"); return false; }
    finally { setBusy(false); }
  }

  async function add(force: boolean) {
    const ok = await post({ action: "add", ...form, amount: Number(form.amount), force });
    if (ok) { setDup(null); setForm({ ...form, docNo: "", description: "", amount: "" }); }
  }

  if (!data) return null;
  const inputCls = "w-full border border-slate-300 rounded-lg px-2 py-1.5 text-sm";
  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
      <button type="button" onClick={() => setOpen(!open)} className="w-full flex items-center justify-between text-left">
        <div>
          <p className="text-sm font-semibold text-slate-800">ยอดวางบิลอื่นๆ (คีย์เอง · นอกไฟล์ HIS)</p>
          <p className="text-[11px] text-slate-500">เดือนนี้ {baht(data.monthTotal)} · ค้างรับทั้งหมด {baht(data.openTotal)}</p>
        </div>
        <span className="text-slate-400 text-sm">{open ? "▲" : "▼"}</span>
      </button>

      {open && (
        <div className="space-y-3">
          <p className="text-[11px] text-slate-500">ใช้กับยอดที่วางบิลบริษัท/หน่วยงานแต่ไม่มีในไฟล์ HIS — ยอดที่อยู่ใน HIS แล้ว (เช่น ประกัน) จะเข้าเป็นลูกหนี้เองอยู่แล้ว ไม่ต้องคีย์ซ้ำ ยอดที่คีย์จะรวมในยอดบิลรวม/รอเบิก/สัดส่วนลูกค้า และขึ้น ACCOUNTA เป็นลูกหนี้จนกว่าจะกดรับชำระ</p>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-[11px] text-slate-600">วันที่วางบิล<input type="date" className={inputCls} value={form.billDate} onChange={(e) => setForm({ ...form, billDate: e.target.value })} /></label>
            <label className="text-[11px] text-slate-600">ยอดเงินรวม (บาท)<input type="number" inputMode="decimal" min="0" className={inputCls} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></label>
            <label className="text-[11px] text-slate-600 col-span-2">บริษัท/หน่วยงานที่วางบิล
              <input list="ob-customers" className={inputCls} value={form.customer} onChange={(e) => setForm({ ...form, customer: e.target.value })} />
              <datalist id="ob-customers">{data.customers.map((c) => <option key={c} value={c} />)}</datalist>
            </label>
            <label className="text-[11px] text-slate-600">เลขที่ใบวางบิล<input className={inputCls} value={form.docNo} onChange={(e) => setForm({ ...form, docNo: e.target.value })} /></label>
            <label className="text-[11px] text-slate-600">รายละเอียด<input className={inputCls} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
          </div>
          {dup && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 p-2 text-xs text-amber-800 space-y-1">
              <p>มีบิลใน HIS ที่คล้ายกัน: {dup.billNo} · {thaiDate(dup.billDate)} · {dup.payer} · {baht(dup.net)} — ถ้าเป็นยอดเดียวกัน ไม่ต้องคีย์ซ้ำ (จะนับรายได้สองครั้ง)</p>
              <div className="flex gap-2">
                <button type="button" disabled={busy} onClick={() => add(true)} className="px-3 py-1 rounded-lg bg-amber-600 text-white">เป็นคนละยอด · บันทึกต่อ</button>
                <button type="button" onClick={() => setDup(null)} className="px-3 py-1 rounded-lg border border-amber-300">ยกเลิก</button>
              </div>
            </div>
          )}
          {err && <p className="text-xs text-red-600">{err}</p>}
          <button type="button" disabled={busy || !form.customer.trim() || !(Number(form.amount) > 0)} onClick={() => add(false)} className="w-full py-2 rounded-xl bg-teal-600 text-white text-sm font-medium disabled:opacity-40">+ เพิ่มยอดวางบิล</button>

          {data.open.length > 0 && <List title={`ค้างรับ ${data.open.length} รายการ`} items={data.open} />}
          {data.month.length > 0 && <List title={`วางบิลเดือนนี้ ${data.month.length} รายการ`} items={data.month} />}
        </div>
      )}
    </div>
  );

  function List({ title, items }: { title: string; items: Bill[] }) {
    return (
      <div className="space-y-1.5">
        <p className="text-[11px] font-semibold text-slate-600">{title}</p>
        {items.map((b) => (
          <div key={b.id} className="rounded-lg border border-slate-200 p-2 text-xs space-y-1">
            <div className="flex justify-between gap-2">
              <span className="font-medium text-slate-800">{b.customer}</span>
              <span className="font-semibold">{baht(b.amount)}</span>
            </div>
            <p className="text-slate-500">{thaiDate(b.billDate)}{b.docNo ? ` · ${b.docNo}` : ""}{b.description ? ` · ${b.description}` : ""}</p>
            {b.paidDate ? (
              <p className="text-emerald-700">รับชำระ {thaiDate(b.paidDate)}{b.channel ? ` · เข้า ${b.channel}` : ""}{" "}
                <button type="button" className="underline text-slate-500" disabled={busy} onClick={() => post({ action: "unpay", id: b.id })}>ยกเลิกรับชำระ</button></p>
            ) : pay?.id === b.id ? (
              <div className="flex flex-wrap gap-1.5 items-center">
                <input type="date" className="border border-slate-300 rounded px-1.5 py-1" value={pay.date} onChange={(e) => setPay({ ...pay, date: e.target.value })} />
                <select className="border border-slate-300 rounded px-1.5 py-1" value={pay.channel} onChange={(e) => setPay({ ...pay, channel: e.target.value })}>
                  <option value="">เงินเข้าช่องทาง…</option>
                  {data!.channels.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
                <button type="button" disabled={busy || !pay.channel} className="px-2 py-1 rounded bg-emerald-600 text-white disabled:opacity-40" onClick={async () => { if (await post({ action: "pay", id: b.id, paidDate: pay.date, channel: pay.channel })) setPay(null); }}>ยืนยัน</button>
                <button type="button" className="px-2 py-1 rounded border border-slate-300" onClick={() => setPay(null)}>ยกเลิก</button>
              </div>
            ) : (
              <div className="flex gap-3">
                <button type="button" className="text-teal-700 underline" onClick={() => setPay({ id: b.id, date: today() < b.billDate ? b.billDate : today(), channel: "" })}>รับชำระแล้ว</button>
                <button type="button" className="text-red-600 underline" disabled={busy} onClick={() => { if (confirm("ลบรายการนี้?")) void post({ action: "delete", id: b.id }); }}>ลบ</button>
              </div>
            )}
          </div>
        ))}
      </div>
    );
  }
}
