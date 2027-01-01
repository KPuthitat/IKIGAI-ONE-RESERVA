"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Choice, MyOffer } from "@/lib/leave-yearend";

const LABEL = { annual: "ลาพักร้อน", holiday: "วันหยุดประเพณีสะสม" } as const;
const STATE: Record<Choice["status"], string> = { pending: "รอผู้จัดการอนุมัติ", approved: "อนุมัติแล้ว", rejected: "ไม่อนุมัติ", cancelled: "ยกเลิก" };
const baht = (n: number) => `฿${n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function Offer({ o }: { o: MyOffer }) {
  const router = useRouter();
  const [carry, setCarry] = useState("0");
  const [cash, setCash] = useState("0");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  async function send() {
    setBusy(true); setErr("");
    const r = await fetch("/api/leave-yearend", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "request", type: o.leaveType, carryDays: Number(carry) || 0, cashDays: Number(cash) || 0 }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setErr(j.message ?? "ส่งไม่สำเร็จ"); return; }
    router.refresh();
  }
  const inp = "w-full rounded-xl border border-slate-300 px-3 py-2 text-sm";
  const { rule } = o;
  return (
    <div className="card space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold text-slate-800">{LABEL[o.leaveType]} ปี {o.fromYear + 543}</h2>
        <span className="text-sm text-slate-600">คงเหลือ <b>{o.daysLeft}</b> วัน</span>
      </div>
      {o.choice ? (
        <div className="text-sm text-slate-600">เลือกแล้ว: สะสม {o.choice.carryDays} วัน · รับเป็นเงิน {o.choice.cashDays} วัน{o.choice.cashAmount ? ` (${baht(o.choice.cashAmount)})` : ""} — {STATE[o.choice.status]}</div>
      ) : !o.open ? (
        <div className="text-sm text-slate-500">{o.daysLeft <= 0 ? "ไม่มีวันคงเหลือ" : "พ้นกำหนดการเลือกแล้ว"}</div>
      ) : (
        <>
          {rule.deadline && <div className="text-xs text-slate-500">เลือกได้ถึงวันที่ {rule.deadline}</div>}
          <div className="grid gap-3 sm:grid-cols-2">
            {rule.carryEnabled && <label className="text-sm">สะสมไว้ใช้ปีนี้ (วัน){rule.maxCarryDays > 0 && <span className="text-slate-400"> · สูงสุด {rule.maxCarryDays}</span>}<input inputMode="decimal" className={inp} value={carry} onChange={(e) => setCarry(e.target.value)} /></label>}
            {rule.cashEnabled && <label className="text-sm">ขอรับเป็นเงิน (วัน){rule.maxCashDays > 0 && <span className="text-slate-400"> · สูงสุด {rule.maxCashDays}</span>}<input inputMode="decimal" className={inp} value={cash} onChange={(e) => setCash(e.target.value)} /></label>}
          </div>
          <p className="text-xs text-slate-500">ใส่จำนวนวันเป็นทวีคูณของ 0.5 ผลรวมต้องไม่เกินวันคงเหลือ วันที่ไม่เลือกจะไม่ถูกยกไปและไม่ได้เป็นเงิน</p>
          {err && <div className="rounded-xl bg-rose-50 p-2 text-sm text-rose-700">{err}</div>}
          <button disabled={busy} className="btn-primary rounded-xl px-4 py-2" onClick={send}>ส่งให้ผู้จัดการอนุมัติ</button>
        </>
      )}
    </div>
  );
}

export default function YearEndClient({ offers, history }: { offers: MyOffer[]; history: Choice[] }) {
  const router = useRouter();
  return (
    <div className="space-y-4">
      {offers.length === 0 && <div className="card text-sm text-slate-500">ตอนนี้บริษัทยังไม่เปิดให้เลือกสิทธิ์วันลาคงเหลือ</div>}
      {offers.map((o) => <Offer key={o.leaveType} o={o} />)}
      {history.length > 0 && (
        <div className="card space-y-2">
          <h2 className="font-semibold text-slate-800">ประวัติการเลือก</h2>
          {history.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>{LABEL[c.leaveType]} ปี {c.fromYear + 543} · สะสม {c.carryDays} วัน · เป็นเงิน {c.cashDays} วัน{c.cashAmount ? ` ${baht(c.cashAmount)}` : ""} · {STATE[c.status]}{c.paidAt ? " · จ่ายแล้ว" : ""}{c.decisionNote ? ` · ${c.decisionNote}` : ""}</span>
              {c.status === "pending" && <button className="text-rose-600 hover:underline" onClick={async () => { await fetch("/api/leave-yearend", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "cancel", id: c.id }) }); router.refresh(); }}>ยกเลิก</button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
