"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Choice, Rule } from "@/lib/leave-yearend";

const LABEL = { annual: "ลาพักร้อน", holiday: "วันหยุดประเพณีสะสม" } as const;
const STATE: Record<Choice["status"], string> = { pending: "รออนุมัติ", approved: "อนุมัติแล้ว", rejected: "ไม่อนุมัติ", cancelled: "ยกเลิก" };
const baht = (n: number) => `฿${n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const inp = "rounded-xl border border-slate-300 px-3 py-2 text-sm";

async function post(body: Record<string, unknown>): Promise<string | null> {
  const r = await fetch("/api/admin/persona/leave-yearend", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return r.ok ? null : (j.message ?? "ทำรายการไม่สำเร็จ");
}

function RuleCard({ rule, isOwner }: { rule: Rule; isOwner: boolean }) {
  const router = useRouter();
  const [s, setS] = useState({ carry: rule.carryEnabled, maxCarry: String(rule.maxCarryDays), cash: rule.cashEnabled, maxCash: String(rule.maxCashDays), deadline: rule.deadline ?? "" });
  const [err, setErr] = useState("");
  return (
    <div className="card space-y-3">
      <h2 className="font-semibold text-slate-800">{LABEL[rule.leaveType]}</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={!isOwner} checked={s.carry} onChange={(e) => setS({ ...s, carry: e.target.checked })} />เปิดให้สะสมไว้ใช้ปีถัดไป</label>
          <label className="block text-sm">สะสมได้สูงสุดกี่วัน (0 = ไม่จำกัด)<input disabled={!isOwner} inputMode="decimal" className={`${inp} w-full`} value={s.maxCarry} onChange={(e) => setS({ ...s, maxCarry: e.target.value })} /></label>
        </div>
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={!isOwner} checked={s.cash} onChange={(e) => setS({ ...s, cash: e.target.checked })} />เปิดให้ขอรับเป็นเงิน</label>
          <label className="block text-sm">รับเป็นเงินได้สูงสุดกี่วัน (0 = ไม่จำกัด)<input disabled={!isOwner} inputMode="decimal" className={`${inp} w-full`} value={s.maxCash} onChange={(e) => setS({ ...s, maxCash: e.target.value })} /></label>
        </div>
      </div>
      <label className="block text-sm">เลือกได้ถึงวันที่ (ไม่ใส่ = ไม่มีกำหนด)<input disabled={!isOwner} type="date" className={`${inp} w-full sm:w-56`} value={s.deadline} onChange={(e) => setS({ ...s, deadline: e.target.value })} /></label>
      {err && <div className="rounded-xl bg-rose-50 p-2 text-sm text-rose-700">{err}</div>}
      {isOwner ? <button className="btn-primary rounded-xl px-4 py-2" onClick={async () => { const m = await post({ action: "save_rule", type: rule.leaveType, carryEnabled: s.carry, maxCarryDays: Number(s.maxCarry) || 0, cashEnabled: s.cash, maxCashDays: Number(s.maxCash) || 0, deadline: s.deadline || null }); setErr(m ?? ""); if (!m) router.refresh(); }}>บันทึกกติกา</button>
        : <div className="text-xs text-slate-500">เจ้าของระบบเป็นผู้ตั้งกติกา</div>}
    </div>
  );
}

export default function AdminYearEndClient({ rules, choices, fromYear, isOwner }: { rules: Rule[]; choices: Choice[]; fromYear: number; isOwner: boolean }) {
  const router = useRouter();
  const [err, setErr] = useState("");
  async function act(body: Record<string, unknown>) { const m = await post(body); setErr(m ?? ""); if (!m) router.refresh(); }
  const cashDue = choices.filter((c) => c.status === "approved" && (c.cashAmount ?? 0) > 0 && !c.paidAt).reduce((s, c) => s + (c.cashAmount ?? 0), 0);
  return (
    <div className="space-y-4">
      {err && <div className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{err}</div>}
      <div className="grid gap-4 lg:grid-cols-2">{rules.map((r) => <RuleCard key={r.leaveType} rule={r} isOwner={isOwner} />)}</div>
      <div className="card space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-semibold text-slate-800">รายการที่พนักงานเลือก (วันลาคงเหลือของปี {fromYear + 543})</h2>
          {cashDue > 0 && <span className="text-sm text-amber-700">ยอดเงินที่รอจ่าย {baht(cashDue)}</span>}
        </div>
        {choices.length === 0 && <div className="text-sm text-slate-500">ยังไม่มีรายการ</div>}
        {choices.map((c) => (
          <div key={c.id} className="space-y-1 rounded-xl border border-slate-200 p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2"><b>{c.name}</b><span className="text-slate-500">{STATE[c.status]}{c.paidAt ? " · จ่ายแล้ว" : ""}</span></div>
            <div className="text-slate-600">{LABEL[c.leaveType]} · สะสม {c.carryDays} วัน · ขอรับเป็นเงิน {c.cashDays} วัน{c.cashAmount ? ` = ${baht(c.cashAmount)} (วันละ ${baht(c.rate ?? 0)})` : ""}{c.decidedByName ? ` · โดย ${c.decidedByName}` : ""}{c.decisionNote ? ` · ${c.decisionNote}` : ""}</div>
            {c.status === "pending" && (
              <div className="flex flex-wrap gap-2">
                <button className="rounded-xl border px-3 py-1.5" onClick={() => act({ action: "decide", id: c.id, approve: true })}>อนุมัติ</button>
                <button className="rounded-xl border px-3 py-1.5" onClick={() => { const n = window.prompt("เหตุผลที่ไม่อนุมัติ"); if (n) act({ action: "decide", id: c.id, approve: false, note: n }); }}>ไม่อนุมัติ</button>
              </div>
            )}
            {c.status === "approved" && (c.cashAmount ?? 0) > 0 && !c.paidAt && <button className="rounded-xl border px-3 py-1.5" onClick={() => { if (window.confirm(`ยืนยันว่าจ่ายเงิน ${baht(c.cashAmount ?? 0)} ให้ ${c.name} แล้ว?`)) act({ action: "mark_paid", id: c.id }); }}>จ่ายแล้ว</button>}
          </div>
        ))}
      </div>
    </div>
  );
}
