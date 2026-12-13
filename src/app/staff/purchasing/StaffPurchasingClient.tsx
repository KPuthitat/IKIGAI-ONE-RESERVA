"use client";

import SendPrBar from "@/app/staff/inventa/purchasing/requests/SendPrBar";
import { useCallback, useEffect, useState } from "react";
import { apiUrl } from "@/lib/url";
import ItemCodeAdd from "@/app/components/ItemCodeAdd";
import { humanizeApiError } from "@/lib/error-messages";

type Delegation = { id: number; status: string; supervisorName: string | null; note: string; requestedAt: string; validDate: string | null };
type Quota = { remaining: number; spent: number; suggestedToday: number; isPurchaseDay: boolean; weekdayLabel: string; windowFrom: string | null; windowTo: string | null } | null;
type PrRow = { id: number; prNo: string; title: string; status: string; total: number; overBudget: boolean; delegatedForName: string | null; canReceive?: boolean; lineSentAt?: string | null; lumpSum?: boolean };
type State = {
  branch: { id: number; name: string };
  access: { isAdmin: boolean; canKey: boolean; today: string };
  category: string | null;
  delegation: { active: Delegation | null; pending: Delegation | null };
  quota: Quota; vendors: Array<{ id: number; name: string }>; prs: PrRow[]; memoSkipDefault?: string;
};
type Line = { description: string; qty: string; unit: string; price: string; itemId?: number | null };
type CatalogItem = { id: number; name: string; unit: string; price: number };

const baht = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 0 });
const STATUS_TH: Record<string, string> = { draft: "ร่าง", submitted: "รออนุมัติ", approved: "อนุมัติแล้ว", rejected: "ไม่อนุมัติ", ordered: "สั่งซื้อแล้ว", received: "รับของแล้ว", closed: "ปิด", cancelled: "ยกเลิก" };
const emptyLine = (): Line => ({ description: "", qty: "1", unit: "", price: "" });

export default function StaffPurchasingClient() {
  const [s, setS] = useState<State | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  // PR form
  const [title, setTitle] = useState("");
  const [vendorId, setVendorId] = useState<number | 0>(0);
  const [vendorName, setVendorName] = useState("");
  const [needed, setNeeded] = useState("");
  const [vat, setVat] = useState<0 | 7>(0);
  const [reason, setReason] = useState("");
  // why no Memo (owner 2026-12-08): starts with the prepared text; null = "not edited, use the prepared text"
  const [skip, setSkip] = useState<string | null>(null);
  const [over, setOver] = useState("");
  const [needOver, setNeedOver] = useState(false);   // the server asked for an over-budget reason
  const [lines, setLines] = useState<Line[]>([emptyLine()]);
  const [editId, setEditId] = useState<number | null>(null);
  // amount + text by default (owner 2026-12-11): the requester sets how much is asked today; itemised lines are an add-on
  const [lump, setLump] = useState(true); const [lumpAmount, setLumpAmount] = useState(""); const [lumpNote, setLumpNote] = useState("");
  const [recv, setRecv] = useState<{ id: number; date: string; note: string } | null>(null);
  // pick-from-list ordering: the chosen vendor's items (link from the LINE purchasing group carries ?vendor=)
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [picks, setPicks] = useState<Record<number, string>>({});
  const [sendPick, setSendPick] = useState<Set<number>>(new Set());

  const load = useCallback(async () => {
    try {
      const res = await fetch(apiUrl("/api/staff/purchasing"), { cache: "no-store" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setErr(humanizeApiError(j, "โหลดไม่สำเร็จ")); return; }
      setS(j as State); setErr(null);
    } catch { setErr("เชื่อมต่อไม่สำเร็จ"); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const v = Number(new URLSearchParams(window.location.search).get("vendor"));
    if (Number.isInteger(v) && v > 0) setVendorId(v);
  }, []);
  useEffect(() => {
    setPicks({});
    if (!vendorId) { setCatalog([]); return; }
    let alive = true;
    fetch(apiUrl(`/api/staff/purchasing?vendor=${vendorId}`), { cache: "no-store" })
      .then((r) => r.json()).then((j) => { if (alive) setCatalog(Array.isArray(j.catalog) ? j.catalog : []); })
      .catch(() => { if (alive) setCatalog([]); });
    return () => { alive = false; };
  }, [vendorId]);
  function addPicked() {
    const add: Line[] = catalog.filter((c) => Number(picks[c.id]) > 0).map((c) => ({ description: c.name, qty: String(Number(picks[c.id])), unit: c.unit, price: c.price ? String(c.price) : "", itemId: c.id }));
    if (add.length === 0) return;
    setLines((a) => [...a.filter((l) => l.description.trim()), ...add]);
    if (!title.trim() && s) setTitle(`สั่งของ ${s.vendors.find((v) => v.id === vendorId)?.name ?? ""} ${s.access.today}`.trim());
    setPicks({});
  }

  async function post(body: Record<string, unknown>, okText?: string): Promise<{ ok: boolean; j: Record<string, unknown> }> {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(apiUrl("/api/staff/purchasing"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) {
        // The quote comparison (≥ 2 vendors) is entered on the ACCOUNTA page by the supervisor; the draft stays and keeps its quota deduction.
        if (j.error === "over_budget_reason_required") setNeedOver(true);
        const text = j.error === "compare_required"
          ? `บันทึกเป็นร่างแล้ว (หักโควตาแล้ว) แต่ส่งอนุมัติยังไม่ได้ — ${humanizeApiError(j, "ต้องมีใบเสนอราคา")} · ให้หัวหน้างานเพิ่มใบเสนอราคาและส่งอนุมัติที่หน้า ACCOUNTA → งบ/ใบขอซื้อ/ใบสั่งซื้อ`
          : humanizeApiError(j, "ไม่สำเร็จ");
        setMsg({ ok: false, text }); return { ok: false, j };
      }
      if (okText) setMsg({ ok: true, text: okText });
      await load();
      return { ok: true, j };
    } catch { setMsg({ ok: false, text: "เชื่อมต่อไม่สำเร็จ ลองใหม่อีกครั้ง" }); return { ok: false, j: {} }; }
    finally { setBusy(false); }
  }

  const total = (lump ? Number(lumpAmount.replace(/,/g, "")) || 0 : lines.reduce((t, l) => t + (Number(l.qty) || 0) * (Number(l.price) || 0), 0)) * (1 + vat / 100);
  const reset = () => { setNeedOver(false); setTitle(""); setVendorId(0); setVendorName(""); setNeeded(""); setVat(0); setReason(""); setSkip(null); setOver(""); setLines([emptyLine()]); setEditId(null); setLump(true); setLumpAmount(""); setLumpNote(""); };

  function prBody(thenSubmit = false) {
    return {
      action: "save_pr",
      then_submit: thenSubmit,
      pr: {
        ...(editId ? { id: editId } : {}), branch_id: s!.branch.id, category: s!.category ?? "", title: title.trim(), reason: reason.trim(),
        needed_date: needed || null, vendor_id: vendorId || null, vendor_name: vendorId ? undefined : vendorName.trim(), vat_rate: vat,
        over_budget_reason: over.trim(), memo_skip_reason: (skip ?? s?.memoSkipDefault ?? "").trim(),
        ...(lump ? { lump_amount: Number(lumpAmount.replace(/,/g, "")) || 0, lump_note: lumpNote.trim() } : {}),
        items: lump ? [] : lines.filter((l) => l.description.trim()).map((l) => ({ description: l.description.trim(), qty: Number(l.qty) || 0, unit: l.unit.trim(), unit_price: Number(l.price) || 0, inventa_item_id: l.itemId ?? null }))
      }
    };
  }

  async function saveDraft() {
    const r = await post(prBody(), "บันทึกร่างแล้ว — หักจากโควตาแล้ว");
    if (r.ok) reset();
  }
  async function saveAndSubmit() {
    const r = await post(prBody(true));
    if (!r.ok) return;
    const id = r.j.id as number;
    setEditId(id);   // a failed submit keeps the saved draft: saving again updates it instead of creating a second PR
    const sub = await post({ action: "submit", id }, "ส่งอนุมัติแล้ว — แจ้งผู้อนุมัติและกลุ่ม HOD แล้ว");
    if (sub.ok) reset();
  }

  if (err) return <div className="card text-sm text-rose-600">{err}</div>;
  if (!s) return <div className="card text-sm text-slate-500">กำลังโหลด…</div>;

  const { access, delegation, quota } = s;
  const remainingOver = quota ? quota.remaining < 0 : false;

  return (
    <div className="space-y-4">
      {msg && <div className={`text-sm rounded-lg px-3 py-2 ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{msg.text}</div>}

      {!access.canKey && (
        <div className="card space-y-3">
          <h2 className="font-semibold text-slate-800">ขอให้หัวหน้างานรับทราบก่อนคีย์ใบขอซื้อ</h2>
          {delegation.pending ? (
            <>
              <p className="text-sm text-slate-600">ส่งคำขอแล้ว รอหัวหน้างานกดรับทราบ (ด้วย PIN) — ระบบแจ้งทาง LINE ให้แล้ว เมื่อรับทราบ หน้านี้จะเปิดให้คีย์ใบขอซื้อได้ถึงเที่ยงคืนวันนี้</p>
              <div className="flex gap-2">
                <button className="btn btn-secondary text-sm" onClick={load}>เช็กสถานะ</button>
                <button className="btn btn-secondary text-sm" disabled={busy} onClick={() => post({ action: "cancel_request", id: delegation.pending!.id }, "ยกเลิกคำขอแล้ว")}>ยกเลิกคำขอ</button>
              </div>
            </>
          ) : (
            <>
              <p className="text-sm text-slate-600">หัวหน้างานของสาขาไม่ว่างหรือมอบหมายให้คุณคีย์แทน? กดขอให้หัวหน้างานรับทราบ ระบบจะ LINE แจ้งหัวหน้า เมื่อหัวหน้ากดรับทราบด้วย PIN คุณจึงคีย์ใบขอซื้อวัตถุดิบได้ (ถึงเที่ยงคืนวันนี้ · ออกใบสั่งซื้อรับของ ผูกบิล และอนุมัติยังเป็นของผู้บริหาร)</p>
              <input className="input" placeholder="หมายเหตุถึงหัวหน้างาน (ถ้ามี เช่น หัวหน้าลาป่วย)" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
              <button className="btn btn-primary text-sm" disabled={busy} onClick={() => post({ action: "request", note: note.trim() || undefined }, "ส่งคำขอแล้ว — แจ้งหัวหน้างานทาง LINE")}>ขอให้หัวหน้างานรับทราบ</button>
            </>
          )}
        </div>
      )}

      {access.canKey && !access.isAdmin && delegation.active && (
        <div className="rounded-lg bg-emerald-50 text-emerald-800 text-sm px-3 py-2">
          {delegation.active.supervisorName} รับทราบแล้ว · คีย์ใบขอซื้อแทนได้ถึงเที่ยงคืนวันนี้ ({s.access.today})
        </div>
      )}

      {access.canKey && quota && (
        <div className={`card space-y-2 ${remainingOver ? "!border-rose-300" : ""}`}>
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <div className="text-xs text-slate-500">โควตาคงเหลือทั้งเดือน</div>
              <div className={`text-3xl font-bold tabular-nums ${remainingOver ? "text-rose-600" : "text-emerald-700"}`}>{baht(quota.remaining)} <span className="text-sm font-medium">บาท</span></div>
              <div className="text-[11px] text-slate-500">ใช้ไปแล้ว {baht(quota.spent)} บาท</div>
            </div>
            <div className="text-right">
              <div className="text-xs text-slate-500">ยอดสั่งซื้อแนะนำวันนี้{quota.isPurchaseDay ? ` (วัน${quota.weekdayLabel} · ครอบคลุมทั้งสัปดาห์)` : ""}</div>
              <div className="text-3xl font-bold tabular-nums text-slate-800">{baht(quota.suggestedToday)} <span className="text-sm font-medium">บาท</span></div>
            </div>
          </div>
          {remainingOver && <div className="text-sm text-rose-700 bg-rose-50 rounded-lg px-3 py-2">เกินโควตาแล้ว — ใบขอซื้อที่คีย์เพิ่มต้องใส่เหตุผลก่อนส่ง และผู้อนุมัติ/กลุ่ม HOD จะเห็นว่าเกิน</div>}
        </div>
      )}
      {access.canKey && !quota && <div className="card text-sm text-slate-500">สาขานี้ยังไม่ได้เปิดโควตาวัตถุดิบ — คีย์ใบขอซื้อได้ แต่จะไม่มียอดคงเหลือให้ดู</div>}

      {access.canKey && (
        <div className="card space-y-3">
          <h2 className="font-semibold text-slate-800">{editId ? "แก้ใบขอซื้อ" : "คีย์ใบขอซื้อวัตถุดิบ"}</h2>
          {!s.category && <div className="text-sm text-rose-600">ยังไม่พบหมวด "ต้นทุนสินค้า/วัตถุดิบ" ในระบบบัญชี — แจ้งผู้ดูแล</div>}
          <input className="input" placeholder="เรื่อง / รายการหลัก เช่น วัตถุดิบประจำสัปดาห์" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
          <div className="grid sm:grid-cols-2 gap-2">
            <select className="input" value={vendorId} onChange={(e) => setVendorId(Number(e.target.value))}>
              <option value={0}>— พิมพ์ชื่อผู้ขายเอง —</option>
              {s.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
            {!vendorId && <input className="input" placeholder="ชื่อผู้ขาย" maxLength={200} value={vendorName} onChange={(e) => setVendorName(e.target.value)} />}
            <input type="date" className="input" value={needed} onChange={(e) => setNeeded(e.target.value)} title="วันที่ต้องการของ" />
            <select className="input" value={vat} onChange={(e) => setVat(Number(e.target.value) === 7 ? 7 : 0)}>
              <option value={0}>ไม่มี VAT</option><option value={7}>VAT 7%</option>
            </select>
          </div>
          <div className="flex justify-end"><button type="button" className="text-xs text-brand underline" onClick={() => setLump((v) => !v)}>{lump ? "+ แยกเป็นรายการ" : "ใช้ยอดรวมแทน"}</button></div>
          {lump && (
            <div className="space-y-2 rounded-lg border border-sky-200 bg-sky-50/60 p-3">
              <input className="input text-right" inputMode="decimal" placeholder="ยอดที่ขอซื้อวันนี้ (บาท ก่อน VAT)" value={lumpAmount} onChange={(e) => setLumpAmount(e.target.value.replace(/[^\d.,]/g, ""))} />
              <textarea className="input" rows={3} maxLength={1000} placeholder="รายละเอียดที่ต้องการซื้อ (บันทึกข้อความ)" value={lumpNote} onChange={(e) => setLumpNote(e.target.value)} />
            </div>
          )}
          {!lump && catalog.length > 0 && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-2 space-y-1.5">
              <div className="text-sm font-semibold text-emerald-800">เลือกสินค้าของร้านนี้ ({catalog.length} รายการ) — ใส่จำนวนที่ต้องการ</div>
              <div className="max-h-72 overflow-y-auto divide-y divide-emerald-100">
                {catalog.map((c) => (
                  <div key={c.id} className="flex items-center gap-2 py-1 text-sm">
                    <div className="flex-1 min-w-0 truncate">{c.name}<span className="text-[11px] text-slate-400"> {c.unit}{c.price ? ` · ฿${baht(c.price)}` : ""}</span></div>
                    <input className="input !w-20 !py-1 text-right" inputMode="decimal" placeholder="0" value={picks[c.id] ?? ""} onChange={(e) => setPicks((p) => ({ ...p, [c.id]: e.target.value }))} />
                  </div>
                ))}
              </div>
              <button type="button" className="btn btn-secondary text-sm" disabled={!Object.values(picks).some((v) => Number(v) > 0)} onClick={addPicked}>เพิ่มลงใบขอซื้อ</button>
              <p className="text-[11px] text-slate-400">ราคาที่เติมให้เป็นราคาล่าสุดของร้าน แก้ได้ในรายการด้านล่าง · ไม่มีสินค้าที่ต้องการ พิมพ์เพิ่มเองได้</p>
            </div>
          )}
          {!lump && <div className="space-y-2">
            {lines.map((l, i) => (
              <div key={i} className="grid grid-cols-12 gap-1.5">
                <input className="input col-span-12 sm:col-span-5" placeholder="รายการ" maxLength={200} value={l.description} onChange={(e) => setLines((a) => a.map((x, j) => j === i ? { ...x, description: e.target.value } : x))} />
                <input className="input col-span-3 sm:col-span-2" inputMode="decimal" placeholder="จำนวน" value={l.qty} onChange={(e) => setLines((a) => a.map((x, j) => j === i ? { ...x, qty: e.target.value } : x))} />
                <input className="input col-span-3 sm:col-span-2" placeholder="หน่วย" maxLength={20} value={l.unit} onChange={(e) => setLines((a) => a.map((x, j) => j === i ? { ...x, unit: e.target.value } : x))} />
                <input className="input col-span-4 sm:col-span-2" inputMode="decimal" placeholder="ราคา/หน่วย" value={l.price} onChange={(e) => setLines((a) => a.map((x, j) => j === i ? { ...x, price: e.target.value } : x))} />
                <button type="button" className="col-span-2 sm:col-span-1 text-rose-500 text-sm" onClick={() => setLines((a) => a.length > 1 ? a.filter((_, j) => j !== i) : a)}>ลบ</button>
              </div>
            ))}
            <ItemCodeAdd onItem={(it) => setLines((a) => {
              const hit = a.findIndex((l) => l.itemId === it.id);
              if (hit >= 0) return a.map((l, k) => (k === hit ? { ...l, qty: String((Number(l.qty) || 0) + 1) } : l));   // the same item again: one more, not a second line
              const line: Line = { description: it.name, qty: "1", unit: it.unit, price: it.price ? String(it.price) : "", itemId: it.id };
              const empty = a.findIndex((l) => !l.description.trim() && !l.price.trim());
              return empty >= 0 ? a.map((l, k) => (k === empty ? line : l)) : [...a, line];
            })} />
            <button type="button" className="text-sm text-brand underline" onClick={() => setLines((a) => [...a, emptyLine()])}>+ เพิ่มรายการ</button>
          </div>}
          <textarea className="input" rows={2} placeholder="เหตุผล / หมายเหตุ (ถ้ามี)" maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} />
          <label className="block text-xs text-slate-600">เหตุผลที่ไม่ทำบันทึกข้อความ (ข้ามบันทึกข้อความ) — ใช้ข้อความตั้งต้นได้ หรือแก้ตามจริง
            <textarea className="input mt-1" rows={2} maxLength={500} value={skip ?? s?.memoSkipDefault ?? ""} onChange={(e) => setSkip(e.target.value)} />
          </label>
          {(remainingOver || needOver) && <textarea className="input" rows={2} placeholder="เหตุผลที่ต้องสั่งเกินโควตา/งบ (จำเป็นถ้าเกิน)" maxLength={1000} value={over} onChange={(e) => setOver(e.target.value)} />}
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="text-sm">รวม <b>{baht(total)}</b> บาท{quota ? <span className={total > quota.remaining ? "text-rose-600" : "text-slate-500"}> · คงเหลือหลังใบนี้ {baht(quota.remaining - total)} บาท</span> : null}</div>
            <div className="flex gap-2">
              <button className="btn btn-secondary text-sm" disabled={busy || !title.trim()} onClick={saveDraft}>บันทึกร่าง</button>
              <button className="btn btn-primary text-sm" disabled={busy || !title.trim()} onClick={saveAndSubmit}>บันทึกและส่งอนุมัติ</button>
            </div>
          </div>
          <p className="text-[11px] text-slate-400">ร่างที่บันทึกแล้วหักจากโควตาทันที · ส่งอนุมัติแล้วแจ้งผู้อนุมัติและกลุ่ม HOD ของสาขา</p>
        </div>
      )}

      {recv && (
        <div className="card space-y-2 border-emerald-300">
          <h2 className="font-semibold text-slate-800">รับของ — ตัดเข้าบัญชี</h2>
          <p className="text-xs text-slate-500">กดเมื่อได้ของแล้ว แม้ซัพพลายเออร์ยังไม่ส่งบิล ยอดจะเข้า ACCOUNTA ทันทีพร้อมป้าย “รอเอกสาร” แอดมินจับคู่บิลจริงให้ภายหลัง</p>
          <label className="block text-xs text-slate-600">วันที่ได้รับของ<input type="date" className="input mt-1" max={access.today} value={recv.date} onChange={(e) => setRecv({ ...recv, date: e.target.value })} /></label>
          <input className="input" maxLength={500} placeholder="หมายเหตุ (ถ้ามี) เช่น ของขาด 1 ถุง" value={recv.note} onChange={(e) => setRecv({ ...recv, note: e.target.value })} />
          <div className="flex gap-2 justify-end">
            <button className="btn btn-secondary text-sm" onClick={() => setRecv(null)}>ยกเลิก</button>
            <button className="btn btn-primary text-sm" disabled={busy || !recv.date} onClick={async () => { const r = await post({ action: "receive", id: recv.id, receive_date: recv.date, note: recv.note }, "ตัดเข้าบัญชีแล้ว — ป้าย “รอเอกสาร” จนกว่าจะได้บิลจริง"); if (r.ok) setRecv(null); }}>ยืนยันรับของ</button>
          </div>
        </div>
      )}

      {access.canKey && (
        <div className="card space-y-2">
          <h2 className="font-semibold text-slate-800">ใบขอซื้อที่ฉันคีย์เดือนนี้ ({s.prs.length})</h2>
          {s.prs.length === 0 && <p className="text-sm text-slate-500">ยังไม่มี</p>}
          {s.prs.map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-2 text-sm border-t border-slate-100 pt-2">
              {(p.status === "draft" || p.status === "submitted") && (
                <input type="checkbox" className="h-5 w-5 shrink-0" aria-label={`เลือก ${p.prNo} เพื่อส่งเข้ากลุ่ม`} checked={sendPick.has(p.id)} onChange={() => setSendPick((x) => { const n = new Set(x); if (n.has(p.id)) n.delete(p.id); else n.add(p.id); return n; })} />
              )}
              <div className="min-w-0 flex-1">
                <div><b>{p.prNo}</b> · {p.title}</div>
                <div className="text-[11px] text-slate-500">฿{baht(p.total)} · {STATUS_TH[p.status] ?? p.status}{p.overBudget ? " · เกินโควตา/งบ" : ""}{(p.status === "draft" || p.status === "submitted") ? (p.lineSentAt ? " · ส่งเข้ากลุ่มแล้ว" : " · ยังไม่ส่งเข้ากลุ่ม") : ""}{p.delegatedForName ? ` · คีย์แทน ${p.delegatedForName}` : ""}</div>
              </div>
              {p.canReceive && <button className="btn btn-primary text-xs" disabled={busy} onClick={() => setRecv({ id: p.id, date: s.access.today, note: "" })}>รับของ · ตัดเข้าบัญชี</button>}
              {p.status === "draft" && (
                <button className="btn btn-secondary text-xs" disabled={busy} onClick={async () => { const r = await post({ action: "submit", id: p.id }, "ส่งอนุมัติแล้ว"); if (!r.ok) return; }}>ส่งอนุมัติ</button>
              )}
            </div>
          ))}
          <SendPrBar ids={[...sendPick]} endpoint="staff" onDone={async () => { setSendPick(new Set()); await load(); }} />
        </div>
      )}
    </div>
  );
}
