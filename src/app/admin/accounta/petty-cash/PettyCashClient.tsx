"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import type { PettyEntry, PettyFund } from "@/lib/petty-cash";
import type { Topup } from "@/lib/petty-topup";
import type { KbizPayment } from "@/lib/petty-bank";

const baht = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MON = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const thDate = (d: string) => { const [y, m, dd] = d.split("-").map(Number); return `${dd} ${MON[m - 1]} ${y + 543}`; };

const TOPUP_STATE: Record<Topup["status"], string> = { requested: "รออนุมัติ", approved: "อนุมัติแล้ว รอโอนและบันทึก", rejected: "ไม่อนุมัติ", cancelled: "ยกเลิก", booked: "เติมเงินแล้ว" };

export default function PettyCashClient({ staff, fund, balance, entries, categories, today, topups, requestRoom, directBlocked, banks, kbiz, meId, isOwner }: {
  staff: Array<{ id: number; name: string }>; fund: PettyFund | null; balance: number; entries: PettyEntry[]; categories: string[]; today: string;
  topups: Topup[]; requestRoom: number; directBlocked: boolean; banks: Array<{ id: number; name: string }>; kbiz: { accountName: string; payments: KbizPayment[] } | null; meId: number; isOwner: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState(!fund);
  const [holder, setHolder] = useState<number | "">(fund?.holderUserId ?? "");
  const [limit, setLimit] = useState(String(fund?.limitAmount ?? ""));
  const [cap, setCap] = useState(String(fund?.itemCap ?? ""));
  const [active, setActive] = useState(fund?.active ?? true);
  const [sp, setSp] = useState({ date: today, description: "", vendor: "", category: "", amount: "" });
  const [tu, setTu] = useState({ date: today, amount: "" });
  const [rq, setRq] = useState({ amount: "", note: "" });
  const [bk, setBk] = useState<{ id: number; date: string; bank: string } | null>(null);
  const [kbCode, setKbCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [voidId, setVoidId] = useState<number | null>(null);
  const [reason, setReason] = useState("");

  async function post(body: Record<string, unknown>, done?: () => void) {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(apiUrl("/api/admin/accounta/petty-cash"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setMsg({ ok: false, text: j.message ?? "ไม่สำเร็จ" }); return; }
      setMsg({ ok: true, text: "บันทึกแล้ว" }); done?.(); router.refresh();
    } finally { setBusy(false); }
  }

  const limitN = fund?.limitAmount ?? 0;
  const pct = limitN > 0 ? Math.min(100, Math.max(0, (balance / limitN) * 100)) : 0;
  const low = limitN > 0 && balance < limitN * 0.2;
  const room = Math.max(0, limitN - balance);

  return (
    <div className="space-y-4">
      {msg && <div className={`rounded-xl px-3 py-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{msg.text}</div>}

      <div className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-bold text-slate-800 text-sm">การตั้งค่าเงินสดย่อย</h2>
          {fund && !editing && <button type="button" className="btn-sm" onClick={() => setEditing(true)}>แก้ไข</button>}
        </div>
        {!editing && fund ? (
          <dl className="grid gap-2 text-sm sm:grid-cols-3">
            <div><dt className="text-[11px] text-slate-500">ผู้ถือเงิน</dt><dd className="font-semibold text-slate-800">{fund.holderName ?? "ยังไม่ได้ตั้ง"}</dd></div>
            <div><dt className="text-[11px] text-slate-500">วงเงิน</dt><dd className="font-semibold tabular-nums text-slate-800">฿{baht(fund.limitAmount)}</dd></div>
            <div><dt className="text-[11px] text-slate-500">เพดานต่อรายการ</dt><dd className="font-semibold tabular-nums text-slate-800">{fund.itemCap > 0 ? `฿${baht(fund.itemCap)}` : "ไม่จำกัด"}</dd></div>
          </dl>
        ) : (
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-xs text-slate-600">ผู้ถือเงินสดย่อย (คนเดียว)
              <select className="input mt-1 w-full" value={holder} onChange={(e) => setHolder(e.target.value ? Number(e.target.value) : "")}>
                <option value="">เลือกผู้ถือเงิน</option>
                {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select></label>
            <label className="text-xs text-slate-600">วงเงิน (บาท)
              <input className="input mt-1 w-full" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} /></label>
            <label className="text-xs text-slate-600">เพดานต่อรายการ (บาท ว่างหรือ 0 = ไม่จำกัด)
              <input className="input mt-1 w-full" inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} /></label>
            <label className="flex items-center gap-2 text-sm text-slate-700 sm:col-span-3">
              <input type="checkbox" className="h-4 w-4" checked={active} onChange={(e) => setActive(e.target.checked)} /> เปิดใช้งานเงินสดย่อยของสาขานี้</label>
            <div className="flex gap-2 sm:col-span-3">
              <button type="button" disabled={busy || holder === "" || !(Number(limit) > 0)} className="btn-primary"
                onClick={() => post({ action: "save_fund", holderUserId: holder === "" ? null : holder, limitAmount: Number(limit) || 0, itemCap: Number(cap) || 0, active }, () => setEditing(false))}>บันทึกการตั้งค่า</button>
              {fund && <button type="button" className="btn-secondary" onClick={() => setEditing(false)}>ยกเลิก</button>}
            </div>
          </div>
        )}
      </div>

      {fund && kbiz && (
        <>
          <div className="card space-y-1 !border-sky-200 !bg-sky-50">
            <div className="text-sm font-semibold text-slate-800">เงินสดย่อยจ่ายผ่าน KBiz จากบัญชี {kbiz.accountName}</div>
            <p className="text-xs text-slate-600">ไม่มีกล่องเงินสด ทุกรายการจ่ายคือการโอนจากบัญชีนี้ กรอกรายการแล้วระบบออกรหัส PT-… ให้คัดลอกไปใส่ในบันทึกการโอนของ KBiz ระบบจะจับคู่กับสเตทเมนต์ให้เองเมื่อนำเข้า ยอดที่ต้องเหลือในบัญชีตั้งที่หน้าตัดยอดรายวัน</p>
          </div>
          {fund.active && (
            <div className="card space-y-3">
              <h2 className="font-bold text-slate-800 text-sm">บันทึกการจ่ายผ่าน KBiz</h2>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-xs text-slate-600">วันที่โอน<input type="date" className="input mt-1 w-full" max={today} value={sp.date} onChange={(e) => setSp({ ...sp, date: e.target.value })} /></label>
                <label className="text-xs text-slate-600">จำนวนเงิน (บาท){fund.itemCap > 0 ? ` · ไม่เกิน ${baht(fund.itemCap)}` : ""}<input className="input mt-1 w-full" inputMode="decimal" value={sp.amount} onChange={(e) => setSp({ ...sp, amount: e.target.value })} /></label>
                <label className="text-xs text-slate-600 sm:col-span-2">รายการที่จ่าย<input className="input mt-1 w-full" maxLength={300} value={sp.description} onChange={(e) => setSp({ ...sp, description: e.target.value })} /></label>
                <label className="text-xs text-slate-600">ร้านค้า (ถ้ามี)<input className="input mt-1 w-full" maxLength={200} value={sp.vendor} onChange={(e) => setSp({ ...sp, vendor: e.target.value })} /></label>
                <label className="text-xs text-slate-600">หมวดหมู่
                  <select className="input mt-1 w-full" value={sp.category} onChange={(e) => setSp({ ...sp, category: e.target.value })}>
                    <option value="">เลือกหมวดหมู่</option>{categories.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select></label>
              </div>
              <button type="button" className="btn-primary" disabled={busy || !(Number(sp.amount) > 0) || !sp.description.trim() || !sp.category}
                onClick={async () => { setBusy(true); setMsg(null); try { const r = await fetch(apiUrl("/api/admin/accounta/petty-cash"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "kbiz_pay", amount: Number(sp.amount), date: sp.date, description: sp.description, vendorName: sp.vendor || null, category: sp.category || null }) }); const j = await r.json().catch(() => ({})); if (!r.ok) { setMsg({ ok: false, text: j.message ?? "ไม่สำเร็จ" }); return; } setKbCode(j.code); setCopied(false); setSp({ ...sp, description: "", vendor: "", amount: "" }); router.refresh(); } finally { setBusy(false); } }}>บันทึกและออกรหัสโอน</button>
              {kbCode && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-300 bg-emerald-50 p-3">
                  <div className="text-sm">รหัสโอน <b className="font-mono text-lg text-emerald-700">{kbCode}</b> ใส่ในบันทึกการโอนของ KBiz</div>
                  <button type="button" className="btn-secondary" onClick={() => { void navigator.clipboard?.writeText(kbCode); setCopied(true); }}>{copied ? "คัดลอกแล้ว" : "คัดลอกรหัส"}</button>
                </div>
              )}
            </div>
          )}
          <div className="card">
            <h2 className="mb-3 font-bold text-slate-800 text-sm">รายการจ่ายผ่าน KBiz</h2>
            {kbiz.payments.length === 0 ? <p className="text-sm text-slate-400">ยังไม่มีรายการ</p> : (
              <div className="space-y-2">
                {kbiz.payments.map((e) => (
                  <div key={e.id} className={`rounded-2xl border px-3 py-2 text-sm ${e.voided ? "border-slate-200 bg-slate-50 text-slate-400" : "border-slate-200 bg-white"}`}>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="text-xs text-slate-500">{thDate(e.payDate)}</span>
                      <span className={`font-semibold ${e.voided ? "line-through" : "text-slate-800"}`}>{e.description}</span>
                      {e.category && <span className="tag">{e.category}</span>}
                      <span className={`ml-auto font-bold tabular-nums ${e.voided ? "line-through" : "text-rose-700"}`}>฿{baht(e.amount)}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="font-mono text-brand">{e.code}</span>
                      {e.voided ? <span className="tag tag-bad">ยกเลิกแล้ว · {e.voidReason}</span> : <span className={`tag ${e.matched ? "tag-ok" : ""}`}>{e.matched ? "จับคู่สเตทเมนต์แล้ว" : "รอสเตทเมนต์"}{e.paidByName ? ` · ${e.paidByName}` : ""}</span>}
                      {!e.voided && !e.matched && fund.active && voidId !== e.id && <button type="button" className="text-rose-600 hover:underline" onClick={() => { setVoidId(e.id); setReason(""); }}>ยกเลิก</button>}
                    </div>
                    {voidId === e.id && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <input className="input min-w-[200px] flex-1" placeholder="เหตุผลที่ยกเลิก (อย่างน้อย 5 ตัวอักษร)" value={reason} maxLength={300} onChange={(ev) => setReason(ev.target.value)} />
                        <button type="button" className="btn-sm is-ghost" onClick={() => setVoidId(null)}>ไม่ยกเลิก</button>
                        <button type="button" className="btn-sm" disabled={busy || reason.trim().length < 5} onClick={() => post({ action: "kbiz_void", id: e.id, reason }, () => setVoidId(null))}>ยืนยันยกเลิก</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {fund && !kbiz && (
        <>
          <div className={`card space-y-2 ${low ? "!border-amber-300 !bg-amber-50" : ""}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <div className="text-[11px] font-semibold text-slate-500">เงินสดย่อยคงเหลือ (เงินที่ควรมีในกล่อง)</div>
                <div className={`text-3xl font-extrabold tabular-nums ${low ? "text-amber-700" : "text-slate-800"}`}>฿{baht(balance)}</div>
              </div>
              <div className="text-xs text-slate-500">วงเงิน ฿{baht(limitN)} · เติมได้อีก ฿{baht(room)}</div>
            </div>
            <div className="h-2.5 overflow-hidden rounded-full bg-slate-100"><div className={`h-full rounded-full ${low ? "bg-amber-500" : "bg-emerald-500"}`} style={{ width: `${pct}%` }} /></div>
            {low && <p className="text-xs text-amber-800">เหลือน้อยกว่าร้อยละ 20 ของวงเงิน ควรเติมเงิน</p>}
            {!fund.active && <p className="text-xs text-rose-700">เงินสดย่อยของสาขานี้ปิดใช้งานอยู่ บันทึกรายการใหม่ไม่ได้</p>}
          </div>

          {fund.active && (
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
              <div className="card space-y-3">
                <h2 className="font-bold text-slate-800 text-sm">บันทึกการจ่ายเงินสดย่อย</h2>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-xs text-slate-600">วันที่จ่าย<input type="date" className="input mt-1 w-full" value={sp.date} onChange={(e) => setSp({ ...sp, date: e.target.value })} /></label>
                  <label className="text-xs text-slate-600">จำนวนเงิน (บาท)<input className="input mt-1 w-full" inputMode="decimal" value={sp.amount} onChange={(e) => setSp({ ...sp, amount: e.target.value })} /></label>
                  <label className="text-xs text-slate-600 sm:col-span-2">รายการที่จ่าย<input className="input mt-1 w-full" maxLength={300} value={sp.description} onChange={(e) => setSp({ ...sp, description: e.target.value })} /></label>
                  <label className="text-xs text-slate-600">ร้านค้า (ถ้ามี)<input className="input mt-1 w-full" maxLength={200} value={sp.vendor} onChange={(e) => setSp({ ...sp, vendor: e.target.value })} /></label>
                  <label className="text-xs text-slate-600">หมวดหมู่
                    <select className="input mt-1 w-full" value={sp.category} onChange={(e) => setSp({ ...sp, category: e.target.value })}>
                      <option value="">เลือกหมวดหมู่</option>{categories.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select></label>
                </div>
                <p className="text-[11px] text-slate-500">บันทึกแล้วจะมีตราประทับ “จ่ายแล้ว” พร้อมชื่อผู้บันทึก แก้ไขไม่ได้ และลงรายจ่ายใน ACCOUNTA ให้อัตโนมัติ (ติดสถานะรอใบเสร็จ)</p>
                <button type="button" className="btn-primary" disabled={busy || !(Number(sp.amount) > 0) || !sp.description.trim() || !sp.category}
                  onClick={() => post({ action: "spend", amount: Number(sp.amount), date: sp.date, description: sp.description, vendorName: sp.vendor || null, category: sp.category || null },
                    () => setSp({ ...sp, description: "", vendor: "", amount: "" }))}>บันทึกการจ่าย</button>
              </div>

              <div className="card space-y-3">
                <h2 className="font-bold text-slate-800 text-sm">ขอเติมเงินสดย่อย</h2>
                <p className="text-xs text-slate-500">ผู้จัดการอนุมัติแล้วระบบออกรหัสโอน (PC-…) ให้ใส่ในรายการโอนจากบัญชีธนาคาร จากนั้นบันทึกการโอนเพื่อให้เงินเข้ากองเงินสดย่อย การเติมเงินเป็นกระแสเงินสด ไม่ใช่รายรับหรือรายจ่าย ขอได้อีกไม่เกิน ฿{baht(Math.max(0, requestRoom))}</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-xs text-slate-600">จำนวนเงิน (บาท)<input className="input mt-1 w-full" inputMode="decimal" value={rq.amount} onChange={(e) => setRq({ ...rq, amount: e.target.value })} /></label>
                  <label className="text-xs text-slate-600">หมายเหตุ (ไม่บังคับ)<input className="input mt-1 w-full" value={rq.note} onChange={(e) => setRq({ ...rq, note: e.target.value })} /></label>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn-secondary" disabled={requestRoom <= 0} onClick={() => setRq({ ...rq, amount: String(Math.round(requestRoom * 100) / 100) })}>ขอให้เต็มวงเงิน</button>
                  <button type="button" className="btn-primary" disabled={busy || !(Number(rq.amount) > 0)} onClick={() => post({ action: "request_topup", amount: Number(rq.amount), note: rq.note || undefined }, () => setRq({ amount: "", note: "" }))}>ส่งคำขอเติมเงิน</button>
                </div>
                {topups.length > 0 && (
                  <div className="space-y-2 border-t border-slate-100 pt-3">
                    {topups.map((t) => (
                      <div key={t.id} className="space-y-1 rounded-xl border border-slate-200 p-3 text-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2"><b>฿{baht(t.amount)}</b><span className="text-xs text-slate-500">{TOPUP_STATE[t.status]}</span></div>
                        <div className="text-xs text-slate-500">ขอโดย {t.requestedByName}{t.note ? ` · ${t.note}` : ""}{t.decidedByName ? ` · ตัดสินโดย ${t.decidedByName}` : ""}{t.rejectReason ? ` · ${t.rejectReason}` : ""}</div>
                        {t.refCode && <div className="text-sm">รหัสโอน <b className="font-mono text-brand">{t.refCode}</b> <span className="text-xs text-slate-500">(ใส่ในช่องบันทึกช่วยจำของการโอน)</span></div>}
                        {t.status === "booked" && <div className="text-xs text-slate-500">โอนวันที่ {t.transferDate ? thDate(t.transferDate) : "-"} จาก {t.bankAccountName} · {t.bankLineId ? "จับคู่กับสเตทเมนต์แล้ว" : "ยังไม่พบในสเตทเมนต์"}</div>}
                        {t.status === "requested" && (
                          <div className="flex flex-wrap gap-2">
                            <button type="button" className="btn-sm" disabled={busy} onClick={() => post({ action: "approve_topup", id: t.id })}>อนุมัติและออกรหัสโอน</button>
                            <button type="button" className="btn-sm" disabled={busy} onClick={() => { const r = window.prompt("เหตุผลที่ไม่อนุมัติ (อย่างน้อย 5 ตัวอักษร)"); if (r) post({ action: "reject_topup", id: t.id, reason: r }); }}>ไม่อนุมัติ</button>
                            <button type="button" className="btn-sm" disabled={busy} onClick={() => post({ action: "cancel_topup", id: t.id })}>ยกเลิก (ผู้ขอเท่านั้น)</button>
                          </div>
                        )}
                        {t.status === "approved" && (bk?.id === t.id ? (
                          <div className="grid gap-2 sm:grid-cols-3">
                            <input type="date" className="input" max={today} value={bk.date} onChange={(e) => setBk({ ...bk, date: e.target.value })} />
                            <select className="input" value={bk.bank} onChange={(e) => setBk({ ...bk, bank: e.target.value })}><option value="">บัญชีที่โอนออก</option>{banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
                            <div className="flex gap-2"><button type="button" className="btn-primary" disabled={busy || !bk.bank} onClick={() => post({ action: "book_topup", id: t.id, transferDate: bk.date, bankAccountId: Number(bk.bank) }, () => setBk(null))}>บันทึกการโอน</button><button type="button" className="btn-sm" onClick={() => setBk(null)}>ปิด</button></div>
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            <button type="button" className="btn-primary" onClick={() => setBk({ id: t.id, date: today, bank: "" })}>โอนแล้ว บันทึกการโอน</button>
                            <button type="button" className="btn-sm" disabled={busy} onClick={() => { const r = window.prompt("เหตุผลที่ถอนการอนุมัติ (อย่างน้อย 5 ตัวอักษร)"); if (r) post({ action: "withdraw_topup", id: t.id, reason: r }); }}>ถอนการอนุมัติ</button>
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {!directBlocked && <div className="card space-y-3">
                <h2 className="font-bold text-slate-800 text-sm">เติมเงินสดย่อย</h2>
                <p className="text-xs text-slate-500">เติมกลับให้เต็มวงเงินเท่านั้น เติมได้อีกไม่เกิน ฿{baht(room)}</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-xs text-slate-600">วันที่เติม<input type="date" className="input mt-1 w-full" value={tu.date} onChange={(e) => setTu({ ...tu, date: e.target.value })} /></label>
                  <label className="text-xs text-slate-600">จำนวนเงิน (บาท)<input className="input mt-1 w-full" inputMode="decimal" value={tu.amount} onChange={(e) => setTu({ ...tu, amount: e.target.value })} /></label>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn-secondary" onClick={() => setTu({ ...tu, amount: String(Math.round(room * 100) / 100) })} disabled={room <= 0}>เติมให้เต็มวงเงิน</button>
                  <button type="button" className="btn-primary" disabled={busy || !(Number(tu.amount) > 0)}
                    onClick={() => post({ action: "topup", amount: Number(tu.amount), date: tu.date, note: null }, () => setTu({ ...tu, amount: "" }))}>บันทึกการเติมเงิน</button>
                </div>
              </div>}
            </div>
          )}

          <div className="card">
            <h2 className="mb-3 font-bold text-slate-800 text-sm">รายการเงินสดย่อย</h2>
            {entries.length === 0 ? <p className="text-sm text-slate-400">ยังไม่มีรายการ</p> : (
              <div className="space-y-2">
                {entries.map((e) => (
                  <div key={e.id} className={`rounded-2xl border px-3 py-2 text-sm ${e.voided ? "border-slate-200 bg-slate-50 text-slate-400" : "border-slate-200 bg-white"}`}>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="text-xs text-slate-500">{thDate(e.entryDate)}</span>
                      <span className={`font-semibold ${e.voided ? "line-through" : "text-slate-800"}`}>{e.description}</span>
                      {e.category && <span className="tag">{e.category}</span>}
                      {e.vendorName && <span className="text-xs text-slate-500">{e.vendorName}</span>}
                      <span className={`ml-auto font-bold tabular-nums ${e.voided ? "line-through" : e.kind === "topup" ? "text-emerald-700" : "text-rose-700"}`}>{e.kind === "topup" ? "เติม " : "จ่าย "}฿{baht(e.amount)}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                      {e.voided
                        ? <span className="tag tag-bad">ยกเลิกแล้ว{e.voidedByName ? ` โดย ${e.voidedByName}` : ""} · {e.voidReason}</span>
                        : <span className="tag tag-ok">{e.kind === "topup" ? "เติมแล้ว" : "จ่ายแล้ว"}{e.paidByName ? ` · ${e.paidByName}` : ""}</span>}
                      {!e.voided && fund.active && voidId !== e.id && <button type="button" className="text-rose-600 hover:underline" onClick={() => { setVoidId(e.id); setReason(""); }}>ยกเลิกรายการ</button>}
                    </div>
                    {voidId === e.id && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <input className="input min-w-[200px] flex-1" placeholder="เหตุผลที่ยกเลิก" value={reason} maxLength={300} onChange={(ev) => setReason(ev.target.value)} />
                        <button type="button" className="btn-sm is-ghost" onClick={() => setVoidId(null)}>ไม่ยกเลิก</button>
                        <button type="button" className="btn-sm" disabled={busy || reason.trim().length < 3}
                          onClick={() => post({ action: "void", entryId: e.id, reason }, () => setVoidId(null))}>ยืนยันยกเลิก</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
