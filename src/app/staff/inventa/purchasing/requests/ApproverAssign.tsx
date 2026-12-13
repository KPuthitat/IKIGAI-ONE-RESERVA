"use client";

import { useEffect, useState } from "react";
import { fmtMoney } from "@/lib/format";
import { apiUrl } from "@/lib/url";
import { api, type Detail } from "./types";

const URL_ = "/api/admin/accounta/purchasing";

// Before approving (owner 2026-12-12 → 2026-12-14): the requester may have keyed the wrong category, so the approver chooses the budget box the request is
// charged to, seeing what is left in each box. Saved straight away. The paying account is NOT chosen here any more — it is chosen where the money is really paid (PO / goods receipt).
export default function ApproverAssign({ id, pr, boxes, total, onChanged }: {
  id: number; pr: { category: string; total: number };
  boxes: NonNullable<Detail["boxes"]>; total: number; onChanged: () => Promise<void> | void;
}) {
  const [category, setCategory] = useState(pr.category);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setCategory(pr.category); }, [pr.category]);

  async function save(next: string) {
    setBusy(true); setErr(null);
    const r = await api(apiUrl(URL_), { method: "POST", body: { id, action: "assign", assign_category: next } });
    setBusy(false);
    if (!r.ok) { setErr(r.j.message ?? "บันทึกไม่สำเร็จ"); return; }
    await onChanged();
  }
  const box = boxes.find((b) => b.category === category);
  const cur = box?.remaining ?? 0;
  const after = Math.round((cur - total) * 100) / 100;
  return (
    <div className="space-y-3 rounded-xl border-2 border-sky-200 bg-sky-50/50 p-3">
      <div>
        <div className="text-sm font-bold text-slate-800">ตรวจก่อนอนุมัติ · กล่องงบที่ตัด</div>
        <div className="text-[11px] text-slate-500">ผู้ขออาจลงหมวดไม่ถูก — เลือกกล่องงบให้ถูกก่อนอนุมัติ ระบบบันทึกทันทีที่เลือก ส่วนบัญชีที่ชำระเลือกตอนชำระเงินจริง (ใบสั่งซื้อหรือบันทึกรับสินค้า)</div>
      </div>
      <label className="block text-xs font-medium text-slate-600">ตัดงบจากกล่อง (หมวดค่าใช้จ่าย)
        <select className="input mt-1 w-full" value={category} disabled={busy} onChange={(e) => { setCategory(e.target.value); void save(e.target.value); }}>
          {boxes.map((b) => <option key={b.category} value={b.category}>{b.category} · {b.hasBudget || b.scope === "month" ? `เหลือ ฿${fmtMoney(b.remaining)}` : "ยังไม่ตั้งงบ"}</option>)}
        </select>
      </label>
      <div className={`rounded-lg px-3 py-2 text-sm ${after < 0 ? "bg-rose-50 text-rose-800" : "bg-white text-slate-700"}`}>
        กล่อง <b>{category}</b> {box?.scope === "month" ? "(งบเดือนนี้)" : "(งบทั้งปี)"}: เหลือ ฿{fmtMoney(cur)} → หลังอนุมัติใบนี้ (฿{fmtMoney(total)}) เหลือ <b>฿{fmtMoney(after)}</b>{after < 0 ? " — เกินงบ" : ""}
      </div>
      {err && <div className="text-sm text-rose-600">{err}</div>}
    </div>
  );
}
