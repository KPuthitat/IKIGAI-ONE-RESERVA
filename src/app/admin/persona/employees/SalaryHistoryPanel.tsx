"use client";

import { useEffect, useState } from "react";
import { apiUrl } from "@/lib/url";

type Change = { id: number; kind: "monthly" | "hourly"; oldAmount: number | null; newAmount: number; effectiveDate: string; reason: string | null; source: "edit" | "manual"; recordedByName: string | null; recordedAt: string; changePct: number | null };

const money = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const thDate = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return `${d} ${MONTHS[m - 1]} ${y + 543}`; };

// ประวัติการปรับเงินเดือน (owner 2026-12-04): previous → current, effective date, reason. Record only — payroll still reads the current value.
export default function SalaryHistoryPanel({
  employeeId, kind, changed, current, original, effectiveDate, setEffectiveDate, reason, setReason
}: {
  employeeId: number; kind: "monthly" | "hourly";
  changed: boolean;                       // the salary field on screen differs from what is saved
  current: string; original: string;      // text of the field now / as saved
  effectiveDate: string; setEffectiveDate: (v: string) => void; reason: string; setReason: (v: string) => void;
}) {
  const [rows, setRows] = useState<Change[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ old: "", nu: "", date: "", reason: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function load() {
    const r = await fetch(apiUrl(`/api/admin/persona/employees/${employeeId}/salary-history`), { cache: "no-store" });
    if (r.ok) setRows((await r.json()).history); else setRows([]);
  }
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [employeeId]);

  async function addPast() {
    setBusy(true); setErr(null);
    const r = await fetch(apiUrl(`/api/admin/persona/employees/${employeeId}/salary-history`), { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, old_amount: f.old.trim() === "" ? null : Number(f.old), new_amount: Number(f.nu), effective_date: f.date, reason: f.reason || null }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setErr(j.message ?? "บันทึกไม่สำเร็จ"); return; }
    setRows(j.history); setAdding(false); setF({ old: "", nu: "", date: "", reason: "" });
  }
  // The newest record is not the pay rate in use (owner 2027-01-02): apply it, then reload so the salary box and pay lines show the new rate.
  async function apply(id: number) {
    if (!window.confirm("ใช้รายการนี้เป็นอัตราปัจจุบัน และคำนวณเงินเดือนงวดที่ยังเป็นฉบับร่างและอยู่ในช่วงวันที่มีผลใหม่ใช่หรือไม่")) return;
    setBusy(true); setErr(null);
    const r = await fetch(apiUrl(`/api/admin/persona/employees/${employeeId}/salary-history`), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ row: id }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setErr(j.message ?? "ดำเนินการไม่สำเร็จ"); return; }
    window.location.reload();
  }
  async function remove(id: number) {
    if (!window.confirm("ลบรายการที่บันทึกย้อนหลังนี้ใช่หรือไม่")) return;
    const r = await fetch(apiUrl(`/api/admin/persona/employees/${employeeId}/salary-history?row=${id}`), { method: "DELETE" });
    const j = await r.json().catch(() => ({}));
    if (r.ok) setRows(j.history);
  }

  const label = kind === "monthly" ? "เงินเดือน" : "เรตรายชั่วโมง";
  const unit = kind === "monthly" ? "บาท/เดือน" : "บาท/ชม.";
  const mine = (rows ?? []).filter((x) => x.kind === kind);
  const latest = mine[0];
  const notApplied = !changed && original !== "" && latest != null && Number(original) !== latest.newAmount && latest.effectiveDate <= new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/60 px-3 py-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h5 className="text-sm font-semibold text-slate-700">ประวัติการปรับ{label}</h5>
        <button type="button" onClick={() => setAdding((v) => !v)} className="text-xs text-brand underline">{adding ? "ปิด" : "+ เพิ่มรายการย้อนหลัง"}</button>
      </div>

      {changed && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 space-y-2">
          <p className="text-xs text-amber-900">
            ปรับ{label}จาก <b>{original === "" ? "—" : money(Number(original))}</b> เป็น <b>{current === "" ? "—" : money(Number(current))}</b> {unit} — ระบบจะบันทึกลงประวัติเมื่อกดบันทึก
          </p>
          <div className="grid sm:grid-cols-2 gap-2">
            <label className="text-xs text-slate-600">วันที่มีผล (วันที่ปรับ)<input type="date" className="input" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} /></label>
            <label className="text-xs text-slate-600">เหตุผล (ถ้ามี)<input className="input" maxLength={300} placeholder="เช่น ปรับประจำปี / ผ่านทดลองงาน" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          </div>
          <p className="text-[11px] text-amber-800">การคำนวณเงินเดือนยังใช้ค่าปัจจุบันตามเดิม วันที่มีผลใช้เพื่อบันทึกประวัติเท่านั้น</p>
        </div>
      )}

      {adding && (
        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 space-y-2">
          <p className="text-xs text-slate-500">บันทึกการปรับที่เกิดขึ้นแล้วในอดีต (ไม่เปลี่ยน{label}ปัจจุบัน)</p>
          <div className="grid sm:grid-cols-4 gap-2">
            <label className="text-xs text-slate-600">{label}เดิม<input type="number" step="0.01" min="0" className="input" value={f.old} onChange={(e) => setF({ ...f, old: e.target.value })} placeholder="ไม่ทราบให้เว้นว่าง" /></label>
            <label className="text-xs text-slate-600">{label}ใหม่<input type="number" step="0.01" min="0" className="input" value={f.nu} onChange={(e) => setF({ ...f, nu: e.target.value })} /></label>
            <label className="text-xs text-slate-600">วันที่มีผล<input type="date" className="input" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
            <label className="text-xs text-slate-600">เหตุผล<input className="input" maxLength={300} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
          </div>
          {err && <p className="text-xs text-rose-600">{err}</p>}
          <button type="button" className="btn-primary !py-1.5" disabled={busy || !f.nu || !f.date} onClick={() => void addPast()}>บันทึกรายการย้อนหลัง</button>
        </div>
      )}

      {notApplied && latest && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 space-y-1.5">
          <p className="text-xs text-rose-900">ประวัติล่าสุดบันทึก{label} <b>{money(latest.newAmount)}</b> มีผลตั้งแต่ {thDate(latest.effectiveDate)} แต่{label}ที่ใช้อยู่จริงคือ <b>{money(Number(original))}</b> {unit}</p>
          <button type="button" disabled={busy} onClick={() => void apply(latest.id)} className="btn-primary !py-1.5">ใช้เป็น{label}ปัจจุบัน</button>
        </div>
      )}
      {err && <p className="text-xs text-rose-600">{err}</p>}

      {rows == null ? <p className="text-xs text-slate-500">กำลังโหลด…</p> : mine.length === 0 ? (
        <p className="text-xs text-slate-500">ยังไม่มีประวัติการปรับ{label} — เมื่อมีการเปลี่ยน{label}ในหน้านี้ ระบบจะบันทึกให้อัตโนมัติ</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead><tr className="text-left text-slate-500"><th className="py-1 pr-2">วันที่มีผล</th><th className="pr-2 text-right">เดิม</th><th className="pr-2 text-right">ใหม่</th><th className="pr-2 text-right">เปลี่ยนแปลง</th><th className="pr-2">เหตุผล</th><th className="pr-2">บันทึกโดย</th><th /></tr></thead>
            <tbody>
              {mine.map((c) => (
                <tr key={c.id} className="border-t border-slate-200 align-top">
                  <td className="py-1.5 pr-2 whitespace-nowrap font-medium text-slate-700">{thDate(c.effectiveDate)}</td>
                  <td className="pr-2 text-right tabular-nums">{c.oldAmount == null ? "—" : money(c.oldAmount)}</td>
                  <td className="pr-2 text-right tabular-nums font-semibold">{money(c.newAmount)}</td>
                  <td className={`pr-2 text-right tabular-nums ${c.oldAmount == null ? "text-slate-400" : c.newAmount >= c.oldAmount ? "text-emerald-700" : "text-rose-600"}`}>
                    {c.oldAmount == null ? "เริ่มต้น" : `${c.newAmount >= c.oldAmount ? "+" : ""}${money(c.newAmount - c.oldAmount)}${c.changePct != null ? ` (${c.changePct > 0 ? "+" : ""}${c.changePct}%)` : ""}`}
                  </td>
                  <td className="pr-2 text-slate-600">{c.reason ?? ""}{c.source === "manual" ? <span className="ml-1 text-[10px] text-slate-400">(ย้อนหลัง)</span> : null}</td>
                  <td className="pr-2 text-slate-500 whitespace-nowrap">{c.recordedByName ?? "—"}<div className="text-[10px] text-slate-400">{c.recordedAt.slice(0, 10)}</div></td>
                  <td className="text-right">{c.source === "manual" && <button type="button" onClick={() => void remove(c.id)} className="text-rose-500 hover:underline">ลบ</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
