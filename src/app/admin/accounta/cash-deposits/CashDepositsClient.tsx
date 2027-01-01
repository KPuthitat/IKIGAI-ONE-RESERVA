"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Deposit, DrawerPosition } from "@/lib/cash-deposits";

const baht = (n: number) => `฿${n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const STATUS: Record<Deposit["status"], { label: string; cls: string }> = {
  declared: { label: "รอผู้จัดการยืนยัน", cls: "bg-amber-100 text-amber-800" },
  confirmed: { label: "ยืนยันแล้ว", cls: "bg-emerald-100 text-emerald-800" },
  rejected: { label: "ไม่รับ", cls: "bg-rose-100 text-rose-800" },
  cancelled: { label: "ยกเลิก", cls: "bg-slate-100 text-slate-600" }
};

export default function CashDepositsClient(p: { position: DrawerPosition; deposits: Deposit[]; movements: Array<{ id: number; date: string; amount: number; note: string }>; banks: Array<{ id: number; name: string }>; today: string; meId: number; isOwner: boolean }) {
  const router = useRouter();
  const st = p.position.settings;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [f, setF] = useState({ coversThrough: p.position.latestSalesDay ?? p.today, amount: p.position.undeposited ? String(p.position.undeposited) : "", slipRef: "", diffReason: "", note: "", bankAccountId: String(st.bankAccountId ?? "") });
  const [s, setS] = useState({ enabled: st.enabled, maxAmount: String(st.maxAmount), maxDays: String(st.maxDays), bankAccountId: String(st.bankAccountId ?? "") });
  const [conf, setConf] = useState<{ id: number; depositDate: string; amount: string; note: string } | null>(null);

  async function call(body: Record<string, unknown>): Promise<boolean> {
    setBusy(true); setErr("");
    const r = await fetch("/api/admin/accounta/cash-deposits", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setErr(j.message ?? "ทำรายการไม่สำเร็จ"); return false; }
    router.refresh(); return true;
  }
  const num = (v: string) => Number(v.replace(/,/g, ""));
  const inp = "w-full rounded-xl border border-slate-300 px-3 py-2 text-sm";

  return (
    <div className="space-y-4">
      {err && <div className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{err}</div>}

      {!st.enabled ? (
        <div className="card text-sm text-slate-600">สาขานี้ยังไม่ได้เปิดระบบนำฝากเงินสด {p.isOwner ? "เปิดได้ที่การตั้งค่าด้านล่าง" : "ให้เจ้าของระบบเปิดก่อน"}</div>
      ) : (
        <div className="card space-y-2">
          <div className="text-sm text-slate-500">เงินสดสะสมในลิ้นชักที่ยังไม่ได้นำฝาก (จากยอดขายช่องทางเงินสด)</div>
          <div className="text-3xl font-bold text-slate-800">{baht(p.position.undeposited)}</div>
          {p.position.oldestDay && <div className="text-sm text-slate-500">ค้างตั้งแต่ {p.position.oldestDay} ({p.position.daysHeld} วัน){p.position.inFlight > 0 && ` · แจ้งนำฝากรอยืนยัน ${baht(p.position.inFlight)}`}</div>}
          {p.position.warnings.map((w) => <div key={w} className="rounded-xl bg-rose-50 p-2 text-sm text-rose-700">{w}</div>)}
        </div>
      )}

      {st.enabled && (
        <div className="card space-y-3">
          <h2 className="font-semibold text-slate-800">แจ้งนำฝาก</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm">ครอบคลุมยอดขายเงินสดถึงวันที่<input type="date" className={inp} max={p.today} value={f.coversThrough} onChange={(e) => setF({ ...f, coversThrough: e.target.value })} /></label>
            <label className="text-sm">ยอดที่นำฝาก (บาท)<input inputMode="decimal" className={inp} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
            <label className="text-sm">เลขที่อ้างอิงบนใบนำฝาก (สลิป)<input className={inp} value={f.slipRef} onChange={(e) => setF({ ...f, slipRef: e.target.value })} /></label>
            <label className="text-sm">บัญชีธนาคารที่ฝาก
              <select className={inp} value={f.bankAccountId} onChange={(e) => setF({ ...f, bankAccountId: e.target.value })}><option value="">เลือกบัญชี</option>{p.banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
            </label>
          </div>
          <label className="block text-sm">เหตุผล (กรณียอดฝากไม่ตรงกับยอดขายเงินสดที่ครอบคลุม)<input className={inp} value={f.diffReason} onChange={(e) => setF({ ...f, diffReason: e.target.value })} /></label>
          <button disabled={busy} className="btn-primary rounded-xl px-4 py-2" onClick={() => call({ action: "declare", coversThrough: f.coversThrough, amount: num(f.amount), slipRef: f.slipRef, diffReason: f.diffReason, note: f.note, bankAccountId: f.bankAccountId ? Number(f.bankAccountId) : null })}>แจ้งนำฝาก</button>
        </div>
      )}

      <div className="card space-y-3">
        <h2 className="font-semibold text-slate-800">รายการนำฝาก</h2>
        {p.deposits.length === 0 && <div className="text-sm text-slate-500">ยังไม่มีรายการ</div>}
        {p.deposits.map((d) => (
          <div key={d.id} className="space-y-1 rounded-xl border border-slate-200 p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <b>{baht(d.declared)}</b><span className={`rounded-full px-2 py-0.5 text-xs ${STATUS[d.status].cls}`}>{STATUS[d.status].label}</span>
            </div>
            <div className="text-slate-500">ครอบคลุมถึง {d.coversThrough} · ยอดขายเงินสดที่ครอบคลุม {baht(d.expected)} · อ้างอิง {d.slipRef} · แจ้งโดย {d.declaredByName}</div>
            {d.diffReason && <div className="text-amber-700">เหตุผลที่ยอดต่าง: {d.diffReason}</div>}
            {d.status === "confirmed" && <div className="text-slate-500">ฝากวันที่ {d.depositDate} ยอดตามสลิป {baht(d.confirmedAmount ?? 0)} · ยืนยันโดย {d.confirmedByName} · {d.bankLineId ? "จับคู่กับสเตทเมนต์แล้ว" : "ยังไม่พบในสเตทเมนต์"}</div>}
            {d.status === "rejected" && <div className="text-rose-700">เหตุผลที่ไม่รับ: {d.rejectReason}</div>}
            {d.status === "declared" && (conf?.id === d.id ? (
              <div className="grid gap-2 sm:grid-cols-3">
                <input type="date" className={inp} value={conf.depositDate} max={p.today} onChange={(e) => setConf({ ...conf, depositDate: e.target.value })} />
                <input className={inp} inputMode="decimal" placeholder="ยอดตามสลิป" value={conf.amount} onChange={(e) => setConf({ ...conf, amount: e.target.value })} />
                <input className={inp} placeholder="หมายเหตุ (จำเป็นถ้ายอดต่าง)" value={conf.note} onChange={(e) => setConf({ ...conf, note: e.target.value })} />
                <button disabled={busy} className="btn-primary rounded-xl px-4 py-2" onClick={async () => { if (await call({ action: "confirm", id: d.id, depositDate: conf.depositDate, amount: num(conf.amount), note: conf.note })) setConf(null); }}>ยืนยันว่าฝากแล้ว</button>
                <button className="rounded-xl border px-4 py-2" onClick={() => setConf(null)}>ปิด</button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button className="rounded-xl border px-3 py-1.5" onClick={() => setConf({ id: d.id, depositDate: p.today, amount: String(d.declared), note: "" })}>ตรวจสลิปและยืนยัน</button>
                <button className="rounded-xl border px-3 py-1.5" onClick={() => { const r = window.prompt("เหตุผลที่ไม่รับ (อย่างน้อย 5 ตัวอักษร)"); if (r) call({ action: "reject", id: d.id, reason: r }); }}>ไม่รับ</button>
                <button className="rounded-xl border px-3 py-1.5" onClick={() => call({ action: "cancel", id: d.id })}>ยกเลิก (ผู้แจ้งเท่านั้น)</button>
              </div>
            ))}
          </div>
        ))}
      </div>

      <div className="card space-y-2">
        <h2 className="font-semibold text-slate-800">สมุดกระแสเงินสด</h2>
        {p.movements.length === 0 && <div className="text-sm text-slate-500">ยังไม่มีรายการเคลื่อนไหว</div>}
        {p.movements.map((m) => <div key={m.id} className="flex justify-between gap-2 text-sm"><span>{m.date} · {m.note}</span><b>{baht(m.amount)}</b></div>)}
      </div>

      {p.isOwner && (
        <div className="card space-y-3">
          <h2 className="font-semibold text-slate-800">การตั้งค่าสาขานี้ (เจ้าของระบบ)</h2>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={s.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} />เปิดระบบนำฝากเงินสด (เริ่มนับยอดจากวันที่เปิดครั้งแรก)</label>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-sm">วงเงินสูงสุดในลิ้นชัก (0 = ไม่จำกัด)<input inputMode="decimal" className={inp} value={s.maxAmount} onChange={(e) => setS({ ...s, maxAmount: e.target.value })} /></label>
            <label className="text-sm">ไม่ได้ฝากเกินกี่วันจึงเตือน (0 = ไม่จำกัด)<input inputMode="numeric" className={inp} value={s.maxDays} onChange={(e) => setS({ ...s, maxDays: e.target.value })} /></label>
            <label className="text-sm">บัญชีธนาคารที่ฝากเป็นปกติ
              <select className={inp} value={s.bankAccountId} onChange={(e) => setS({ ...s, bankAccountId: e.target.value })}><option value="">ไม่กำหนด</option>{p.banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
            </label>
          </div>
          <button disabled={busy} className="btn-primary rounded-xl px-4 py-2" onClick={() => call({ action: "save_settings", enabled: s.enabled, maxAmount: num(s.maxAmount) || 0, maxDays: Math.round(num(s.maxDays) || 0), bankAccountId: s.bankAccountId ? Number(s.bankAccountId) : null })}>บันทึกการตั้งค่า</button>
        </div>
      )}
    </div>
  );
}
