"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import type { SpecialPayment } from "@/lib/special-payments";
import { FormSection, Field } from "@/app/components/FormKit";
import EmptyState from "@/app/components/EmptyState";

export type StaffOption = { id: number; name: string; type: string | null };

const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const fmtDate = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return `${d} ${MONTHS[m - 1]} ${y + 543}`; };
const money = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const KIND = { aid: "การช่วยเหลือ", advance: "เบิกล่วงหน้า", other: "กรณีอื่นๆ" } as const;
const KIND_HINT = {
  aid: "จ่ายเพิ่ม นับเป็นรายได้และคิดภาษีตามประเภทของพนักงาน",
  advance: "เบิกจากเงินที่ทำได้จริงแล้วในเดือนนี้ ภาษีคิดจากยอดเต็ม",
  other: "การจ่ายนอกรอบกรณีอื่น ๆ นับเป็นรายได้และคิดภาษีเหมือนการช่วยเหลือ ระบุรายละเอียดในช่องเหตุผล"
} as const;
const shiftMonth = (ym: string, by: number) => { const [y, m] = ym.split("-").map(Number); const d = new Date(Date.UTC(y, m - 1 + by, 1)); return d.toISOString().slice(0, 7); };

type Limit = { earned: number; taken: number; available: number; basis: string; workedDays: number };

export default function Client({ month, today, staff, payments }: { month: string; today: string; staff: StaffOption[]; payments: SpecialPayment[] }) {
  const router = useRouter();
  const [userId, setUserId] = useState<number | "">("");
  const [kind, setKind] = useState<"aid" | "advance" | "other">("aid");
  const [paidOn, setPaidOn] = useState(today);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [limit, setLimit] = useState<Limit | null>(null);
  const [justAdded, setJustAdded] = useState<number | null>(null);
  const [voiding, setVoiding] = useState<number | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [voidPin, setVoidPin] = useState("");

  useEffect(() => {
    setLimit(null);
    if (kind !== "advance" || userId === "" || !paidOn) return;
    let live = true;
    fetch(apiUrl(`/api/admin/persona/special-payments/limit?user_id=${userId}&date=${paidOn}`), { cache: "no-store" })
      .then((r) => r.json()).then((j) => { if (live && j.limit) setLimit(j.limit); }).catch(() => {});
    return () => { live = false; };
  }, [kind, userId, paidOn, payments.length]);

  async function submit() {
    setBusy(true); setMsg(null);
    const r = await fetch(apiUrl("/api/admin/persona/special-payments"), { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ user_id: userId, kind, paid_on: paidOn, amount: Number(amount), reason, admin_pin: pin }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) {
      setMsg({ ok: false, text: (j.message ?? "บันทึกไม่สำเร็จ") + (j.available != null && j.error === "advance_exceeds_limit" ? ` (เบิกได้อีกไม่เกิน ${money(j.available)} บาท)` : "") });
      return;
    }
    // Saved: the form clears (no banner), and the new row is shown in the history below — in the month of its payment date (owner 2026-12-02).
    setUserId(""); setAmount(""); setReason(""); setPin(""); setMsg(null);
    if (j.id) setJustAdded(Number(j.id));
    const savedMonth = paidOn.slice(0, 7);
    if (savedMonth !== month) router.push(`?month=${savedMonth}`); else router.refresh();
  }

  async function doVoid(id: number) {
    setBusy(true); setMsg(null);
    const r = await fetch(apiUrl(`/api/admin/persona/special-payments/${id}/void`), { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: voidReason, admin_pin: voidPin }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: j.message ?? "ยกเลิกไม่สำเร็จ" }); return; }
    setVoiding(null); setVoidReason(""); setVoidPin("");
    setMsg({ ok: true, text: "ยกเลิกรายการเรียบร้อยแล้ว" });
    router.refresh();
  }

  const [y, m] = month.split("-").map(Number);
  const live = payments.filter((p) => !p.voidedAt);
  const totalAid = live.filter((p) => p.kind === "aid").reduce((a, p) => a + p.amount, 0);
  const totalAdv = live.filter((p) => p.kind === "advance").reduce((a, p) => a + p.amount, 0);
  const canSubmit = userId !== "" && Number(amount) > 0 && reason.trim().length >= 3 && pin.trim() !== "" && !busy;

  return (
    <div className="space-y-5 max-w-3xl">
      <div>
        <h1 className="text-xl font-bold text-slate-900">รอบจ่ายกรณีพิเศษ</h1>
        <p className="text-sm text-slate-500 mt-1">บันทึกการจ่ายเงินให้พนักงานนอกรอบเงินเดือน โดยเลือกว่าเป็นการช่วยเหลือหรือการเบิกล่วงหน้า พร้อมระบุเหตุผล ระบบจะนำไปรวมในรายได้และหักออกจากยอดโอนในรอบเงินเดือนให้โดยอัตโนมัติ</p>
      </div>

      <section className="card">
        <FormSection title="เพิ่มรอบจ่ายกรณีพิเศษ">
          <p className="text-sm text-slate-500">เลือกประเภทการจ่าย</p>
          <div className="grid sm:grid-cols-3 gap-2.5">
            {(["aid", "advance", "other"] as const).map((k) => (
              <button key={k} type="button" onClick={() => setKind(k)} aria-pressed={kind === k}
                className={`rounded-2xl border-[1.5px] px-4 py-3 text-left transition ${kind === k ? "border-brand bg-brand/10" : "border-[color:var(--card-border)] bg-white hover:bg-[color:var(--surface-field)]"}`}>
                <span className={`block font-bold ${kind === k ? "text-brand-dark" : "text-slate-800"}`}>{KIND[k]}</span>
                <span className="block text-xs font-normal text-slate-500 mt-0.5">{KIND_HINT[k]}</span>
              </button>
            ))}
          </div>
          <Field label="พนักงาน">
            <select value={userId} onChange={(e) => setUserId(e.target.value ? Number(e.target.value) : "")}>
              <option value="">เลือกพนักงาน</option>
              {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
          <div className="grid sm:grid-cols-2 gap-2.5">
            <Field label="วันที่จ่ายเงิน" hint={paidOn ? fmtDate(paidOn) : undefined}>
              <input type="date" max={today} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
            </Field>
            <Field label="จำนวนเงิน (บาท)">
              <input type="number" inputMode="decimal" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
          </div>
          {kind === "advance" && userId !== "" && (
            <div className="rounded-2xl bg-[color:var(--surface-field)] border border-[color:var(--card-border)] px-4 py-3 text-sm text-slate-700">
              {!limit ? "กำลังคำนวณวงเงิน" : limit.basis === "none"
                ? "ไม่สามารถคำนวณวงเงินได้ เนื่องจากพนักงานไม่มีเงินเดือนหรืออัตราค่าจ้างรายชั่วโมงที่ตั้งไว้"
                : <>ทำงานแล้ว {limit.workedDays} วัน คิดเป็นรายได้ {money(limit.earned)} บาท เบิกไปแล้ว {money(limit.taken)} บาท <b>เบิกได้อีกไม่เกิน {money(limit.available)} บาท</b></>}
            </div>
          )}
          <Field label="เหตุผล">
            <textarea rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder={kind === "advance" ? "เช่น ขอเบิกเงินล่วงหน้า หักจากเงินเดือนสิ้นเดือน" : kind === "other" ? "ระบุประเภทและรายละเอียดของการจ่าย เช่น โบนัสพิเศษประจำเดือน" : "เช่น เงินช่วยเหลือพนักงานกรณีทางบ้านประสบอุทกภัย"} />
          </Field>
          <Field label="PIN ผู้ดูแลระบบ" className="sm:max-w-[14rem]">
            <input type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)} />
          </Field>
          {msg && <div className={`text-sm ${msg.ok ? "text-emerald-700" : "text-rose-700"}`}>{msg.text}</div>}
          <button type="button" className="btn-primary" disabled={!canSubmit} onClick={submit}>{busy ? "กำลังบันทึก" : "บันทึกรายการ"}</button>
        </FormSection>
      </section>

      <section className="card space-y-3">
        <div className="flex items-center justify-between gap-2">
          <button type="button" className="btn-secondary !py-1 !px-3 whitespace-nowrap" onClick={() => router.push(`?month=${shiftMonth(month, -1)}`)}>เดือนก่อน</button>
          <h2 className="font-semibold text-slate-800">เดือน{MONTHS[m - 1]} {y + 543}</h2>
          <button type="button" className="btn-secondary !py-1 !px-3 whitespace-nowrap" onClick={() => router.push(`?month=${shiftMonth(month, 1)}`)}>เดือนถัดไป</button>
        </div>
        <div className="flex items-center justify-end gap-2 text-xs flex-wrap">
          <span className="text-slate-500">ส่งสรุปให้บัญชี (ใช้ตรวจกับ statement):</span>
          <a className="btn-secondary !py-1 !px-3" href={apiUrl(`/api/admin/persona/special-payments/export?month=${month}&format=xlsx`)}>ดาวน์โหลด Excel</a>
          <a className="btn-secondary !py-1 !px-3" href={apiUrl(`/api/admin/persona/special-payments/export?month=${month}&format=csv`)}>CSV</a>
        </div>
        <div className="grid grid-cols-2 gap-2 text-sm">
          <div className="kpi kpi-ok"><div className="kpi-label">เงินช่วยเหลือและกรณีอื่นๆ รวม</div><div className="text-lg font-extrabold tabular-nums text-slate-800">{money(totalAid)} บาท</div></div>
          <div className="kpi kpi-info"><div className="kpi-label">เบิกล่วงหน้ารวม</div><div className="text-lg font-extrabold tabular-nums text-slate-800">{money(totalAdv)} บาท</div></div>
        </div>
        {payments.length === 0 ? <EmptyState className="border-0 shadow-none">ยังไม่มีรายการในเดือนนี้</EmptyState> : (
          <ul className="divide-y divide-slate-100">
            {payments.map((p) => (
              <li key={p.id} className={`py-3 text-sm ${p.voidedAt ? "opacity-60" : ""} ${p.id === justAdded ? "bg-emerald-50 -mx-2 px-2 rounded-lg" : ""}`}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="font-medium text-slate-900">{p.userName} · {p.other ? KIND.other : KIND[p.kind]}{p.id === justAdded && <span className="ml-2 text-[11px] font-semibold text-emerald-700">เพิ่มล่าสุด</span>}</div>
                    <div className="text-slate-500">{fmtDate(p.paidOn)}</div>
                    <div className="text-slate-700 mt-0.5">{p.reason}</div>
                    {p.voidedAt && <div className="text-rose-700 mt-0.5">ยกเลิกแล้ว: {p.voidReason}</div>}
                  </div>
                  <div className="text-right whitespace-nowrap">
                    <div className={`font-bold ${p.voidedAt ? "line-through text-slate-400" : "text-slate-900"}`}>{money(p.amount)} บาท</div>
                    {!p.voidedAt && voiding !== p.id && <button type="button" className="text-xs text-rose-700 underline mt-1" onClick={() => { setVoiding(p.id); setVoidReason(""); setVoidPin(""); }}>ยกเลิกรายการ</button>}
                  </div>
                </div>
                {voiding === p.id && (
                  <div className="mt-2 space-y-2 rounded-lg bg-rose-50 p-3">
                    <input className="w-full border border-slate-300 rounded-lg px-3 py-2 bg-white" placeholder="เหตุผลที่ยกเลิก" value={voidReason} onChange={(e) => setVoidReason(e.target.value)} />
                    <div className="flex gap-2">
                      <input type="password" inputMode="numeric" placeholder="PIN" className="w-28 border border-slate-300 rounded-lg px-3 py-2 bg-white" value={voidPin} onChange={(e) => setVoidPin(e.target.value)} />
                      <button type="button" className="btn-primary" disabled={busy || voidReason.trim().length < 3 || !voidPin} onClick={() => doVoid(p.id)}>ยืนยันยกเลิก</button>
                      <button type="button" className="btn-secondary" onClick={() => setVoiding(null)}>ปิด</button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
