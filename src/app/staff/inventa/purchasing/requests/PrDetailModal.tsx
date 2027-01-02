"use client";

import { payTermsLabel } from "@/lib/pay-terms";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { fmtMoney } from "@/lib/format";
import { apiUrl } from "@/lib/url";
import PinPromptModal from "@/app/components/PinPromptModal";
import PurchaseFlowChart from "@/app/components/PurchaseFlowChart";
import TrackLinkButton from "@/app/components/TrackLinkButton";
import QuoteCompare from "@/app/components/QuoteCompare";
import ImportModal from "./ImportModal";
import TransferRefs, { RefPicker } from "./TransferRefs";
import NextStepBar from "./NextStepBar";
import LineLogo from "@/app/components/LineLogo";
import ApproverAssign from "./ApproverAssign";
import EditHistory from "./EditHistory";
import PayAccountPicker, { acctLabel, type PayAcct } from "./PayAccountPicker";
import { PAY_TERMS, type PayTerms } from "@/lib/pay-terms";
import { ApprovalCard, BudgetImpactCard } from "./PrInfographics";
import { api, KIND_LABEL, STATUS, type Detail, type Item, type Overview, type View } from "./types";

const URL_ = "/api/admin/accounta/purchasing";

// One PR with its items, budget effect, decision, PO, receiving and the ACCOUNTA bills linked to it — and the actions
// each person may take at the current step.
export default function PrDetailModal({ id, me, view = "pr", memoSkipDefault, onClose, onChanged, onEdit }: {
  id: number; me: Overview["me"]; view?: View; memoSkipDefault: string; onClose: () => void; onChanged: () => Promise<void> | void; onEdit: (id: number) => void;
}) {
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pin, setPin] = useState(false);
  const [rejecting, setRejecting] = useState(false); const [note, setNote] = useState("");
  const [po, setPo] = useState({ vendor: "", date: "", note: "" }); const [recvNote, setRecvNote] = useState("");
  const [recvVat, setRecvVat] = useState<string | null>(null);   // VAT as typed at the receipt; null = the order's own share
  const [recvLines, setRecvLines] = useState<Record<number, RecvLine>>({});   // line no → what really arrived (owner 2026-12-16)
  const todayBkk = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  // Only the bills of ONE day are ever listed for linking; it starts at today (owner 2027-01-02: avoids linking the wrong bill).
  const [billDay, setBillDay] = useState(todayBkk);
  const [picked, setPicked] = useState<number[]>([]);
  const [skip, setSkip] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const load = useCallback(async () => {
    const r = await api<Detail>(apiUrl(`${URL_}?id=${id}`));
    if (!r.ok) { setErr(r.j.message ?? "โหลดไม่สำเร็จ"); return; }
    setErr(null); setD(r.j); setPo((p) => ({ ...p, vendor: p.vendor || r.j.pr.vendorName }));
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  const [ownerOpen, setOwnerOpen] = useState(false);
  const [ownerPin, setOwnerPin] = useState("");
  const [ownerWhy, setOwnerWhy] = useState("");
  const [ownerSeq, setOwnerSeq] = useState("");
  const [ownerCodes, setOwnerCodes] = useState(false);
  async function act(body: Record<string, unknown>, after?: () => void) {
    setBusy(true); setErr(null);
    try {
      const r = await api(apiUrl(URL_), { method: "POST", body: { id, ...body } });
      if (!r.ok) { setErr(r.j.message ?? "ทำรายการไม่สำเร็จ"); return false; }
      after?.(); await load(); await onChanged(); return true;
    } finally { setBusy(false); }
  }

  if (!d) return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}><div className="bg-white rounded-2xl p-6 text-sm text-slate-500">{err ?? "กำลังโหลด…"}</div></div>;
  const { pr, items, bills, linkable, impact } = d; const poRow = d.po;
  const canAct = me.isApprover || me.adminBranchIds.includes(pr.branchId);
  // Nobody approves their own PR — except the system owner (the server rule in decidePr)
  const isEligible = !!d.authority?.eligible.some((e) => e.id === me.userId);
  const canDecide = isEligible;
  const alreadyDecided = !!d.authority?.approvals.some((a) => a.userId === me.userId);
  const st = pr.status;

  // Rendered on <body> so no sticky header / transformed ancestor can clip the top of the dialog (owner 2026-12-09).
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-start justify-center bg-black/50 p-3 overflow-y-auto overscroll-contain" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl max-w-3xl w-full my-4" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 pt-5 pb-3 border-b border-slate-100 flex items-start justify-between gap-3">
          <div>
            <div className="text-xs text-slate-400">{pr.prNo}{poRow ? ` · ${poRow.poNo}` : ""} · {pr.branchName}</div>
            <div className="text-lg font-bold text-slate-800">{pr.title}</div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <span className={`tag ${STATUS[st].cls}`}>{STATUS[st].label}</span>
              <span className={`tag ${pr.kind === "capex" ? "tag-info" : "tag-mute"}`}>{KIND_LABEL[pr.kind]}</span>
              <span className="text-xs text-slate-500">{pr.category}</span>
              {pr.overBudget && <span className="pill pill-rose">เกินงบ</span>}
            </div>
          </div>
          <button type="button" className="text-slate-400 hover:text-slate-600 text-xl leading-none" onClick={onClose} aria-label="ปิด">×</button>
        </div>

        <div className="px-6 py-4 space-y-4 text-sm">
          <NextStepBar prId={pr.id} status={st} view={view} />
          {d.flow && <PurchaseFlowChart flow={d.flow} />}
          {d.flow && <TrackLinkButton prId={pr.id} />}
          {view === "pr" && <QuoteCompare key={pr.id} scope="pr" refId={pr.id} onChanged={load} />}
          <div className="grid sm:grid-cols-2 gap-x-6 gap-y-1 text-slate-600">
            <div>ผู้ขอ: <b className="text-slate-800">{pr.requestedByName}</b>{pr.delegatedForName ? <span className="text-slate-500"> · คีย์แทน {pr.delegatedForName} (หัวหน้างานรับทราบแล้ว)</span> : null}</div>
            <div>ต้องการภายใน: <b className="text-slate-800">{pr.neededDate ?? "—"}</b></div>
            <div>ผู้ขาย: <b className="text-slate-800">{pr.vendorName || "—"}</b></div>
            <div>ส่งอนุมัติเมื่อ: <b className="text-slate-800">{pr.submittedAt ?? "—"}</b></div>
            {pr.lumpSum && <div className="sm:col-span-2 rounded-lg bg-sky-50 px-3 py-2"><span className="tag tag-info mr-1">ใส่ยอดรวม ไม่แยกรายการ</span><span className="text-slate-800 whitespace-pre-wrap">{pr.lumpNote}</span></div>}
            {pr.reason && <div className="sm:col-span-2">เหตุผล: <span className="text-slate-800">{pr.reason}</span></div>}
            {pr.overBudgetReason && <div className="sm:col-span-2 text-rose-700">เหตุผลขอเกินงบ: {pr.overBudgetReason}</div>}
          </div>

          <p className="-mb-2 text-[11px] text-slate-400 sm:hidden">เลื่อนซ้าย–ขวาเพื่อดูจำนวนและราคา →</p>
          <div className="overflow-x-auto -mx-1 px-1 pb-1">
          <table className="w-full min-w-[640px]">
            <thead><tr className="text-left text-xs text-slate-500 border-b"><th className="py-2 pr-3">#</th><th className="pr-4 min-w-[16rem]">รายการ</th><th className="px-3 text-right whitespace-nowrap">จำนวน</th><th className="px-3 text-right whitespace-nowrap">ราคา/หน่วย</th><th className="pl-3 text-right whitespace-nowrap">รวม</th></tr></thead>
            <tbody>{items.map((i) => <tr key={i.lineNo} className="border-b border-slate-100 last:border-0 align-top"><td className="py-2.5 pr-3 text-slate-400">{i.lineNo}</td><td className="pr-4 py-2.5 min-w-[16rem]">{i.description}{i.inventaItemId ? <span className="pill pill-emerald ml-1.5 align-middle">คลัง</span> : null}</td><td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">{i.qty}{i.unit ? ` ${i.unit}` : ""}</td><td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">{fmtMoney(i.unitPrice)}</td><td className="pl-3 py-2.5 text-right tabular-nums whitespace-nowrap">{fmtMoney(i.amount)}</td></tr>)}</tbody>
            <tfoot className="text-right text-slate-600">
              <tr><td colSpan={4} className="pt-2">ก่อน VAT</td><td className="pt-2 tabular-nums">{fmtMoney(pr.subtotal)}</td></tr>
              {pr.payTerms && <tr><td colSpan={4}>การชำระเงิน</td><td className="tabular-nums">{payTermsLabel(pr.payTerms, pr.creditDays)}</td></tr>}
              {pr.vatAmount > 0 && <tr><td colSpan={4}>VAT</td><td className="tabular-nums">{fmtMoney(pr.vatAmount)}</td></tr>}
              <tr className="font-bold text-slate-800"><td colSpan={4}>รวมทั้งสิ้น</td><td className="tabular-nums">฿{fmtMoney(pr.total)}</td></tr>
            </tfoot>
          </table>
          </div>

          {view === "pr" && <BudgetImpactCard impact={impact} pr={pr} />}

          {view === "pr" && d.edits && <EditHistory edits={d.edits} />}

          {/* who must approve, and where it stands */}
          {view === "pr" && d.authority && <ApprovalCard a={d.authority} status={st} pr={pr} />}
          {view === "pr" && d.fund?.over && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-900 text-sm">
              ⚠ ใบนี้เกินยอดที่เบิกมาไว้ในบัญชี {pr.payAccountName} อยู่ ฿{fmtMoney(d.fund.shortBy)} (เบิกมาแล้ว ฿{fmtMoney(d.fund.received)} · ผูกพันแล้ว ฿{fmtMoney(d.fund.committed)} · คงเหลือ ฿{fmtMoney(d.fund.remaining)}) — เป็นเพียงคำเตือน อนุมัติได้ ควรให้ฝ่ายจัดซื้อขอเบิกเพิ่ม
            </div>
          )}
          {pr.memoId && <div className="text-xs text-slate-500">เปิดจากบันทึกข้อความ (ลงนามครบแล้ว)</div>}

          {view === "pr" && pr.decidedAt && (
            <div className={`rounded-xl px-4 py-2 ${st === "rejected" ? "bg-rose-50 text-rose-800" : "bg-emerald-50 text-emerald-800"}`}>
              {st === "rejected" ? "ไม่อนุมัติ" : "อนุมัติ"}โดย {pr.decidedByName} · {pr.decidedAt}{pr.decisionNote ? ` — ${pr.decisionNote}` : ""}
            </div>
          )}

          {poRow && view === "pr" && (
            <div className="space-y-3 rounded-2xl border border-sky-200 bg-sky-50 p-4">
              <div>
                <div className="text-[15px] font-bold text-sky-900">ใบสั่งซื้อ {poRow.poNo} ออกแล้ว</div>
                <p className="mt-0.5 text-[13px] leading-relaxed text-sky-800">ขั้นตอนต่อไป: เปิดดู ส่งให้ผู้ขาย และสร้างไฟล์ PDF ได้ที่หน้าใบสั่งซื้อ</p>
              </div>
              <a href={apiUrl(`/staff/inventa/purchasing/orders?pr=${pr.id}`)} className="btn-primary flex min-h-[48px] w-full items-center justify-center gap-2 sm:w-auto sm:min-w-[260px] sm:px-8 !rounded-2xl text-[15px] font-semibold">
                <span>เปิดใบสั่งซื้อ (PO)</span>
                <svg aria-hidden viewBox="0 0 20 20" fill="currentColor" className="h-5 w-5"><path fillRule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clipRule="evenodd" /></svg>
              </a>
            </div>
          )}
          {poRow && view !== "pr" && (
            <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5"><span className="text-[17px] font-bold text-slate-800">ใบสั่งซื้อ {poRow.poNo}</span>{poRow.receivedAt && <span className="pill pill-emerald">รับของแล้ว</span>}</div>
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
                <div className="col-span-2"><dt className="text-xs text-slate-400">ผู้ขาย</dt><dd className="mt-0.5 font-semibold leading-snug text-slate-800">{poRow.vendorName}</dd></div>
                <div><dt className="text-xs text-slate-400">ยอดรวม</dt><dd className="mt-0.5 font-bold tabular-nums text-slate-800">฿{fmtMoney(poRow.total)}</dd></div>
                <div><dt className="text-xs text-slate-400">กำหนดส่ง</dt><dd className="mt-0.5 font-semibold tabular-nums text-slate-800">{poRow.expectedDate || "—"}</dd></div>
                <div className="col-span-2 sm:col-span-4"><dt className="text-xs text-slate-400">ออกเมื่อ</dt><dd className="mt-0.5 tabular-nums text-slate-600">{poRow.issuedAt}</dd></div>
              </dl>
              {poRow.note && <div className="rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-500">{poRow.note}</div>}
              {poRow.receivedAt && <div className="rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">รับของแล้ว {poRow.receivedAt}{poRow.receiveNote ? ` — ${poRow.receiveNote}` : ""}</div>}
              {poRow.stockAppliedAt && items.some((i) => i.inventaItemId) && <div className="text-xs text-emerald-700">เพิ่มเข้าคลัง INVENTA แล้ว ({poRow.stockAppliedAt}) · รายการที่ผูกกับสินค้าในคลัง</div>}
            </div>
          )}
          {poRow && view === "po" && d.poShare && <PoDocActions prId={pr.id} poNo={poRow.poNo} share={d.poShare} canSend={canAct} busy={busy} act={act} terms={pr.payTerms ?? null} creditDays={pr.creditDays ?? null} accounts={d.accounts ?? []} canAddAccount={me.isApprover} status={pr.status} candidates={d.payCandidates ?? []} refs={d.transferRefs ?? []} refRequired={!!d.refRequired} poTotal={poRow.total} />}
          {poRow && view === "po" && (pr.status === "ordered" || pr.status === "received") && <TransferRefs refs={d.transferRefs ?? []} total={poRow.total} required={!!d.refRequired} canAct={canAct} isOwner={!!me.isSuperAdmin} busy={busy} act={act} />}

          {poRow && view === "gr" && (
            <div>
              <div className="font-semibold text-slate-700 mb-1">บิลที่ผูก (ACCOUNTA)</div>
              {bills.length === 0 ? <div className="text-slate-400">ยังไม่ได้ผูกบิล — ผูกบิลแล้วยอดนี้จะเปลี่ยนจาก “ผูกพัน” เป็น “ใช้จริง”</div> : (
                <div className="overflow-x-auto rounded-xl border border-slate-100">
                  <table className="data-table is-compact min-w-[32rem]">
                    <thead><tr><th>วันที่บิล</th><th>ผู้ขาย / รายการ</th><th className="text-right">ยอด (บาท)</th>{canAct && <th aria-label="จัดการ" />}</tr></thead>
                    <tbody>
                      {bills.map((b) => (
                        <tr key={b.expenseId}>
                          <td className="whitespace-nowrap tabular-nums text-slate-600">{b.billDate}</td>
                          <td><span className="font-medium text-slate-800">{b.vendorName}</span> <span className="text-slate-600">{b.description}</span>{b.awaitingDoc && <span className="pill pill-amber ml-1">รอเอกสาร</span>}</td>
                          <td className="text-right tabular-nums font-medium text-slate-800">{fmtMoney(b.amount)}</td>
                          {canAct && <td className="whitespace-nowrap text-right">
                            {b.awaitingDoc && <button type="button" className="btn-sm is-ok mr-1.5" disabled={busy} onClick={() => window.confirm("ได้รับบิล/ใบกำกับภาษีฉบับจริงแล้ว? จะเอาป้าย “รอเอกสาร” ออก") && act({ action: "bill_received", expense_id: b.expenseId })}>ได้รับบิลแล้ว</button>}
                            <button type="button" className="btn-sm is-ghost !text-rose-600" disabled={busy} onClick={() => act({ action: "unlink_bill", expense_id: b.expenseId })}>เอาออก</button>
                          </td>}
                        </tr>
                      ))}
                    </tbody>
                    <tfoot><tr><td colSpan={2} className="px-3 py-2.5 text-sm font-semibold text-slate-700">รวมบิล <span className="text-xs font-normal text-slate-400">(ใบสั่งซื้อ ฿{fmtMoney(poRow.total)})</span></td><td className="px-3 py-2.5 text-right tabular-nums font-semibold text-slate-800">฿{fmtMoney(bills.reduce((t, b) => t + b.amount, 0))}</td>{canAct && <td />}</tr></tfoot>
                  </table>
                </div>
              )}
              {canAct && (d?.matches?.length ?? 0) > 0 && (
                <div className="mt-2 rounded-xl border border-violet-200 bg-violet-50/60 p-3">
                  <div className="text-xs font-semibold text-violet-900 mb-1">บิลจริงที่น่าจะตรงกับรายการ “รอเอกสาร” (ผู้ขายเดียวกัน ยอดใกล้เคียง) — กดจับคู่เพื่อใช้บิลจริงแทน ไม่นับยอดซ้ำ</div>
                  <ul className="divide-y divide-violet-100">
                    {d!.matches!.map((m) => (
                      <li key={`${m.placeholderId}-${m.bill.expenseId}`} className="py-1 flex items-center gap-2"><span className="w-24 text-slate-500">{m.bill.billDate}</span><span className="flex-1 truncate">{m.bill.vendorName} {m.bill.description}{m.exact && <span className="ml-1 text-[10px] bg-emerald-100 text-emerald-800 rounded-full px-1.5 py-px">ยอดตรง</span>}</span><span className="tabular-nums">{fmtMoney(m.bill.amount)}</span>
                        <button type="button" className="btn-sm !min-h-[30px] !px-2.5 !text-[12px] !text-violet-700" disabled={busy} onClick={() => window.confirm("จับคู่บิลนี้แทนรายการ “รอเอกสาร”? รายการที่ลงไว้ล่วงหน้าจะถูกลบ และใช้ยอดตามบิลจริง") && act({ action: "pair_bill", expense_id: m.placeholderId, real_expense_id: m.bill.expenseId })}>จับคู่</button></li>
                    ))}
                  </ul>
                </div>
              )}
              {canAct && linkable.length > 0 && (
                <div className="mt-2 rounded-xl border border-slate-200 p-3">
                  <div className="text-xs text-slate-500 mb-1">บิลที่ลงบัญชีแล้วของสาขา/หมวดนี้ที่ยังไม่ผูก — เลือกที่ตรงกับใบสั่งซื้อนี้</div>
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-2 text-sm font-semibold text-slate-800">แสดงบิลของวันที่
                      <input type="date" required className="input !w-auto !py-1.5 !text-base !font-semibold !border-2 !border-teal-500" value={billDay} max={todayBkk} onChange={(e) => { setBillDay(e.target.value || todayBkk); setPicked([]); }} />
                    </label>
                    {billDay !== todayBkk && <button type="button" className="btn-sm" onClick={() => { setBillDay(todayBkk); setPicked([]); }}>กลับไปวันนี้</button>}
                    <span className="text-xs text-slate-500">แสดงเฉพาะบิลของวันที่เลือกเท่านั้น เพื่อป้องกันผูกบิลผิดใบ</span>
                  </div>
                  {linkable.every((b) => b.billDate !== billDay) && <div className="mb-1 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">ไม่มีบิลของวันที่ {billDay} ที่ยังไม่ผูก ถ้าบิลที่ต้องการลงวันอื่น ให้เปลี่ยนวันที่ด้านบน</div>}
                  <div className="max-h-64 overflow-auto rounded-xl border border-slate-100">
                    <table className="data-table is-compact min-w-[34rem]">
                      <thead className="sticky top-0 z-10"><tr><th className="w-10" aria-label="เลือก" /><th>วันที่บิล</th><th>ผู้ขาย</th><th>รายการ</th><th className="text-right">ยอด (บาท)</th></tr></thead>
                      <tbody>
                        {linkable.filter((b) => b.billDate === billDay).map((b) => (
                          <tr key={b.expenseId} className={`cursor-pointer ${picked.includes(b.expenseId) ? "bg-teal-50" : ""}`} onClick={() => setPicked((p) => (p.includes(b.expenseId) ? p.filter((x) => x !== b.expenseId) : [...p, b.expenseId]))}>
                            <td><input type="checkbox" className="h-4 w-4 accent-teal-600" aria-label={`เลือกบิล ${b.vendorName}`} checked={picked.includes(b.expenseId)} onClick={(e) => e.stopPropagation()} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, b.expenseId] : p.filter((x) => x !== b.expenseId)))} /></td>
                            <td className="whitespace-nowrap tabular-nums text-slate-600">{b.billDate}</td>
                            <td className="font-medium text-slate-800">{b.vendorName || "—"}</td>
                            <td className="text-slate-600">{b.description || "—"}</td>
                            <td className="text-right tabular-nums font-medium text-slate-800">{fmtMoney(b.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <button type="button" className="btn-secondary text-sm mt-2" disabled={busy || picked.length === 0} onClick={() => act({ action: "link_bills", expense_ids: picked }, () => setPicked([]))}>ผูกบิลที่เลือก ({picked.length})</button>
                </div>
              )}
            </div>
          )}

          {st === "draft" && canAct && !pr.memoId && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-2" id="memo-skip-box">
              <div className="text-sm font-semibold text-amber-900">เหตุผลที่ข้ามบันทึกข้อความ <span className="font-normal text-amber-800">(ต้องกรอกก่อนส่งอนุมัติ)</span></div>
              <textarea className="input w-full" rows={2} maxLength={500} value={skip ?? (pr.memoSkipReason || memoSkipDefault)} onChange={(e) => setSkip(e.target.value)} aria-label="เหตุผลที่ข้ามบันทึกข้อความ" />
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="btn-secondary text-sm" disabled={busy || !((skip ?? (pr.memoSkipReason || memoSkipDefault)).trim())} onClick={() => act({ action: "set_memo_skip", memo_skip_reason: skip ?? (pr.memoSkipReason || memoSkipDefault) }, () => setSkip(null))}>บันทึกเหตุผล</button>
                <span className="text-xs text-amber-800">{(pr.memoSkipReason ?? "").trim() ? "บันทึกแล้ว — ส่งอนุมัติได้" : "ข้อความตั้งต้นใส่ไว้ให้แล้ว แก้ตามจริงได้ แล้วกดบันทึก"}</span>
              </div>
            </div>
          )}
          {err && <div className="text-rose-600">{err}</div>}

          {/* Everything can be edited until it is paid (owner 2027-01-02): the requester and whoever may approve */}
          {view === "pr" && ["submitted", "approved", "ordered"].includes(st) && (canAct || canDecide || pr.requestedBy === me.userId) && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
              {d.editLock
                ? <span className="text-slate-500">{d.editLock}</span>
                : <><button type="button" className="btn-secondary text-sm" disabled={busy} onClick={() => onEdit(pr.id)}>แก้ไขข้อมูล</button><span className="text-xs text-slate-500">แก้ไขได้ทุกอย่างจนกว่าจะชำระเงิน ต้องระบุเหตุผลและระบบบันทึกประวัติไว้{st === "submitted" ? " · ลายเซนที่ให้ไว้แล้วจะถูกล้าง" : ""}</span></>}
            </div>
          )}

          {/* actions for the current step */}
          <div className="border-t border-slate-100 pt-3 space-y-3">
            {view === "pr" && st === "draft" && canAct && (
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-primary text-sm" disabled={busy} onClick={() => act({ action: "submit" })}>ส่งอนุมัติ</button>
                <button type="button" className="btn-secondary text-sm" onClick={() => onEdit(pr.id)}>แก้ไข</button>
                <button type="button" className="btn-secondary text-sm" disabled={busy} onClick={() => window.confirm("ยกเลิกใบขอซื้อนี้?") && act({ action: "cancel" })}>ยกเลิก</button>
              </div>
            )}
            {view === "pr" && st === "submitted" && (
              <div className="space-y-2">
                {canDecide && d.boxes && d.accounts && <ApproverAssign id={id} pr={pr} boxes={d.boxes} total={pr.total} onChanged={async () => { await load(); await onChanged(); }} />}
                {canDecide && !rejecting && (
                  <>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className="btn-success text-sm" disabled={busy} onClick={() => setPin(true)}>อนุมัติ (ใส่ PIN)</button>
                    <button type="button" className="btn-danger text-sm" disabled={busy} onClick={() => setRejecting(true)}>ไม่อนุมัติ</button>
                  </div>
                  </>
                )}
                {rejecting && (
                  <div className="space-y-2">
                    <textarea className="input" rows={2} placeholder="เหตุผลที่ไม่อนุมัติ (จำเป็น)" value={note} onChange={(e) => setNote(e.target.value)} />
                    <div className="flex gap-2"><button type="button" className="btn-danger text-sm" disabled={busy || !note.trim()} onClick={() => act({ action: "decide", approve: false, note }, () => setRejecting(false))}>ยืนยันไม่อนุมัติ</button><button type="button" className="btn-secondary text-sm" onClick={() => setRejecting(false)}>กลับ</button></div>
                  </div>
                )}
                {canAct && <button type="button" className="btn-sm is-ghost" disabled={busy} onClick={() => window.confirm("ยกเลิกใบขอซื้อนี้?") && act({ action: "cancel" })}>ยกเลิกใบขอซื้อ</button>}
                {!canDecide && <div className="inline-block rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-600">{alreadyDecided ? "ท่านลงความเห็นแล้ว" : me.isApprover ? "ท่านไม่ใช่ผู้อนุมัติใบนี้" : "รอผู้บริหารพิจารณา"}</div>}
              </div>
            )}
            {view === "pr" && st === "rejected" && canAct && (
              <div className="flex gap-2"><button type="button" className="btn-secondary text-sm" disabled={busy} onClick={() => act({ action: "reopen" })}>เปิดแก้ไขใหม่</button><button type="button" className="btn-secondary text-sm" disabled={busy} onClick={() => window.confirm("ยกเลิกใบขอซื้อนี้?") && act({ action: "cancel" })}>ยกเลิก</button></div>
            )}
            {view !== "gr" && st === "approved" && canAct && (
              <div className="space-y-2">
                <div className="font-semibold text-slate-700">ออกใบสั่งซื้อ</div>
                <div className="grid gap-2 sm:grid-cols-3">
                  <input className="input" placeholder="ชื่อผู้ขาย" value={po.vendor} onChange={(e) => setPo({ ...po, vendor: e.target.value })} />
                  <input type="date" className="input" value={po.date} onChange={(e) => setPo({ ...po, date: e.target.value })} />
                  <input className="input" placeholder="หมายเหตุ (ถ้ามี)" value={po.note} onChange={(e) => setPo({ ...po, note: e.target.value })} />
                </div>
                <div className="flex gap-2"><button type="button" className="btn-primary text-sm" disabled={busy || !po.vendor.trim()} onClick={() => act({ action: "issue_po", vendor_name: po.vendor, expected_date: po.date || null, note: po.note })}>ออกใบสั่งซื้อ</button>
                  <button type="button" className="btn-secondary text-sm" disabled={busy} onClick={() => window.confirm("ยกเลิกใบขอซื้อนี้?") && act({ action: "cancel" })}>ยกเลิก</button></div>
              </div>
            )}
            {view === "po" && st === "ordered" && (
              <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                  <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-brand/10 text-brand">
                    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 8 12 3 3 8v8l9 5 9-5V8Z" /><path d="m3 8 9 5 9-5M12 13v8" /></svg>
                  </span>
                  <div>
                    <div className="font-bold text-slate-800">ขั้นถัดไป · รอรับสินค้า</div>
                    <div className="mt-0.5 text-sm leading-relaxed text-slate-500">เมื่อสินค้าถึงแล้ว ให้บันทึกรับสินค้า ระบบจะเพิ่มสต็อกให้</div>
                  </div>
                </div>
                <a className="btn-primary min-h-[44px] shrink-0 px-5 text-sm" href={apiUrl(`/staff/inventa/purchasing/receipts?pr=${pr.id}`)}>ไปที่บันทึกรับสินค้า →</a>
              </div>
            )}
            {me.isSuperAdmin && (
              <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-700">เครื่องมือเจ้าของระบบ (รายการทดสอบ)</span>
                  <button type="button" className="text-xs text-brand underline" onClick={() => setOwnerOpen((v) => !v)}>{ownerOpen ? "ซ่อน" : "แสดง"}</button>
                </div>
                {ownerOpen && (
                  <div className="space-y-2">
                    <p className="text-xs text-slate-500">ลบได้เฉพาะรายการที่ยังไม่ผูกบิลหรือบันทึกการชำระเงิน ระบบเก็บสำเนาข้อมูลที่ลบไว้พร้อมเหตุผล ลบแล้วเรียกคืนเองไม่ได้</p>
                    <div className="grid sm:grid-cols-2 gap-2">
                      <label className="text-xs text-slate-600">PIN ของคุณ<input type="password" inputMode="numeric" maxLength={4} className="input" value={ownerPin} onChange={(e) => setOwnerPin(e.target.value)} /></label>
                      <label className="text-xs text-slate-600">เหตุผลที่ลบ (อย่างน้อย 5 ตัวอักษร)<input className="input" maxLength={200} value={ownerWhy} onChange={(e) => setOwnerWhy(e.target.value)} /></label>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className="btn-secondary text-sm !text-rose-600" disabled={busy || ownerPin.length !== 4 || ownerWhy.trim().length < 5}
                        onClick={() => { if (window.confirm(`ลบ ${pr.prNo}${poRow ? ` และ ${poRow.poNo}` : ""} ออกจากระบบถาวรใช่หรือไม่`)) void act({ action: "erase_test", pin: ownerPin, cancel_reason: ownerWhy.trim() }, () => { setOwnerPin(""); onClose(); }); }}>ลบรายการนี้ถาวร</button>
                    </div>
                    <div className="flex flex-wrap items-end gap-2 border-t border-slate-200 pt-2">
                      <label className="text-xs text-slate-600">เปลี่ยนเลขที่เป็น (ลำดับ)<input type="number" min={1} max={9999} className="input !w-28" value={ownerSeq} onChange={(e) => setOwnerSeq(e.target.value)} /></label>
                      <label className="flex items-center gap-1.5 text-xs text-slate-600 pb-3"><input type="checkbox" checked={ownerCodes} onChange={(e) => setOwnerCodes(e.target.checked)} />เปลี่ยนรหัสโอนให้ใช้เลขว่างต่ำสุดด้วย</label>
                      <button type="button" className="btn-secondary text-sm mb-1" disabled={busy || ownerPin.length !== 4 || !ownerSeq}
                        onClick={() => { if (window.confirm(`เปลี่ยนเลขที่ ${pr.prNo} เป็นลำดับ ${ownerSeq} ใช่หรือไม่`)) void act({ action: "renumber", pin: ownerPin, seq: Number(ownerSeq), renumber_codes: ownerCodes }, () => setOwnerPin("")); }}>เปลี่ยนเลขที่</button>
                    </div>
                  </div>
                )}
              </div>
            )}
            {view === "po" && st === "ordered" && canAct && (() => {
              const moneyMoved = d.poShare?.payStatus === "paid" || (d.transferRefs ?? []).some((r) => r.status === "booked" || r.status === "cleared");
              return (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-100 bg-rose-50/50 px-4 py-3">
                  <span className="text-sm text-slate-600">
                    {moneyMoved
                      ? (me.isSuperAdmin ? "ใบสั่งซื้อนี้โอนเงินหรือบันทึกการชำระแล้ว super admin ยกเลิกได้โดยระบุเหตุผล ระบบจะคืนรายการชำระและรหัสโอนให้" : "ใบสั่งซื้อนี้โอนเงินหรือบันทึกการชำระแล้ว ต้องให้ super admin เป็นผู้ยกเลิกเท่านั้น")
                      : "ผู้ขายยกเลิกหรือสั่งผิด? ยกเลิกใบสั่งซื้อนี้ได้ ตราบที่ยังไม่รับสินค้า"}
                  </span>
                  {(!moneyMoved || me.isSuperAdmin) && (
                    <button type="button" className="btn-sm is-ghost !text-rose-600" disabled={busy} onClick={() => {
                      if (moneyMoved) {
                        const why = window.prompt(`ยกเลิกใบสั่งซื้อ ${poRow?.poNo ?? ""} ที่โอนเงินแล้ว — ระบุเหตุผล (อย่างน้อย 5 ตัวอักษร)`);
                        if (why && why.trim().length >= 5) void act({ action: "cancel", cancel_reason: why.trim() });
                        return;
                      }
                      if (window.confirm(`ยกเลิกใบสั่งซื้อ ${poRow?.poNo ?? ""}? ใบขอซื้อจะถูกยกเลิกด้วยและไม่สามารถเรียกคืนได้`)) void act({ action: "cancel" });
                    }}>ยกเลิกใบสั่งซื้อ</button>
                  )}
                </div>
              );
            })()}
            {view === "gr" && st === "ordered" && canAct && (
              <div className="space-y-2">
                <div className="text-xs text-slate-600">ขั้นที่ 1 · รับสินค้า — ของมาถึงแล้วกดรับ ระบบเพิ่มสต็อกให้ ยังไม่ลงบัญชี</div>
                {items.some((i) => i.inventaItemId) && <div className="text-xs text-emerald-800">รายการที่มีป้าย “คลัง” จะเพิ่มเข้าสต็อก INVENTA ของสาขาโดยอัตโนมัติ (ครั้งเดียว)</div>}
                <ReceiveLines items={items} value={recvLines} onChange={setRecvLines} orderVat={pr.vatAmount} orderSubtotal={pr.subtotal} vatText={recvVat} onVat={setRecvVat} />
                <input className="input w-full" maxLength={500} placeholder="หมายเหตุการรับของ (ถ้ามี) เช่น ของขาด 1 ถุง" value={recvNote} onChange={(e) => setRecvNote(e.target.value)} />
                <button type="button" className="btn-primary min-h-[44px] text-sm" disabled={busy} onClick={() => window.confirm("ยืนยันว่าได้รับสินค้าแล้ว? จำนวนและราคาที่กรอกจะใช้เพิ่มสต็อกและเป็นยอดตั้งต้นของบิล") && act({ action: "receive", note: recvNote, recv_vat: recvVat == null ? null : Math.max(0, Number(recvVat.replace(/,/g, "")) || 0), recv_lines: items.map((i) => { const l = recvLines[i.lineNo]; return { line_no: i.lineNo, qty: l ? Number(l.qty) : i.qty, unit_price: l ? Number(l.price) : i.unitPrice }; }) })}>รับสินค้า</button>
              </div>
            )}
            {view === "gr" && st === "received" && canAct && bills.length === 0 && (
              <div className="space-y-2">
                <div className="text-xs text-slate-600">ขั้นที่ 2 · เมื่อบิลมา นำเข้า ACCOUNTA — เลือกวันที่ สถานะบิล ราคาและหมวดรายบรรทัด และวิธีชำระเงิน</div>
                <button type="button" className="btn-primary text-sm" disabled={busy} onClick={() => setImporting(true)}>นำเข้า ACCOUNTA</button>
              </div>
            )}
            {view === "gr" && st === "received" && !(canAct && bills.length === 0) && <div className="text-slate-500">รับของแล้ว — ผูกบิลที่ลงบัญชีเพื่อปิดใบขอซื้อ</div>}
            {view === "gr" && st === "closed" && <div className={bills.some((b) => b.awaitingDoc) ? "text-amber-700" : "text-emerald-700"}>{bills.some((b) => b.awaitingDoc) ? "ปิดแล้ว — ยอดลง ACCOUNTA แล้ว แต่ยังรอบิลจริง กด “✓ ได้รับบิลแล้ว” ที่บิลด้านบนเมื่อได้รับเอกสาร" : "ปิดแล้ว — ผูกบิลครบ ยอดนี้เป็นยอดใช้จริงใน ACCOUNTA"}</div>}
          </div>
        </div>
      </div>
      {pin && (
        <PinPromptModal title="อนุมัติใบขอซื้อ" description={<p className="text-xs text-slate-600">{pr.prNo} · {pr.title} · ฿{fmtMoney(pr.total)}{impact.over ? " · เกินงบ" : ""}</p>} submitLabel="อนุมัติ" onClose={() => setPin(false)}
          onSubmit={async (p) => {
            const r = await api(apiUrl(URL_), { method: "POST", body: { id, action: "decide", approve: true, pin: p } });
            if (!r.ok) return { ok: false as const, message: r.j.message ?? "อนุมัติไม่สำเร็จ" };
            setPin(false);
            // The final approval issues the PO — go straight to the purchase-order menu (owner 2026-12-13)
            if (view === "pr" && (r.j.status === "approved" || r.j.status === "ordered")) { window.location.href = apiUrl(`/staff/inventa/purchasing/orders?pr=${id}`); return { ok: true as const }; }
            await load(); await onChanged(); return { ok: true as const };
          }} />
      )}
      {importing && d && <ImportModal pr={pr} items={items} d={d} canAddAccount={me.isApprover} onClose={() => setImporting(false)} onDone={async () => { await load(); await onChanged(); }} />}
    </div>,
    document.body
  );
}

/** The PO as a document: open the PDF, the vendor's copy (no prices), copy the link, or push it to the vendor's LINE group (owner 2026-12-11 — what the old INVENTA order page did). */
export function PoDocActions({ prId, poNo, share, canSend, busy, act, terms, creditDays, accounts, canAddAccount, status, candidates, refs = [], refRequired = false, poTotal = 0 }: { poTotal?: number; refs?: import("./TransferRefs").TRef[]; refRequired?: boolean; candidates?: Array<{ expenseId: number; billDate: string; paidDate: string; vendorName: string; description: string; amount: number }>; prId: number; poNo: string; share: { url: string | null; hasGroup: boolean; sentAt: string | null; payStatus?: string; paidDate?: string | null; payNote?: string | null; payAccountId?: number | null }; canSend: boolean; busy: boolean; act: (b: Record<string, unknown>) => Promise<boolean>; terms: PayTerms | null; creditDays: number | null; accounts: PayAcct[]; canAddAccount: boolean; status: string }) {
  const [copied, setCopied] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [payDate, setPayDate] = useState(new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10));
  const [payNote, setPayNote] = useState("");
  const [matchId, setMatchId] = useState("");   // "" = no match, book a new entry in ACCOUNTA
  const [refCode, setRefCode] = useState("");
  const dayMatches = (candidates ?? []).filter((c) => c.paidDate === payDate);
  const [payAcct, setPayAcct] = useState(share.payAccountId ? String(share.payAccountId) : "");
  const [days, setDays] = useState(String(creditDays ?? ""));
  const paid = share.payStatus === "paid";
  const lineShare = share.url ? `https://line.me/R/share?text=${encodeURIComponent(`ใบสั่งซื้อ ${poNo}\n${share.url}`)}` : null;
  async function copy() {
    if (!share.url) return;
    try { await navigator.clipboard.writeText(share.url); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { window.prompt("คัดลอกลิงก์นี้", share.url); }
  }
  return (
    <div className="space-y-2 rounded-xl border border-slate-200 p-3">
      <div className="font-semibold text-slate-700">ส่งใบสั่งซื้อให้ผู้ขาย</div>
      <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-slate-700">เงื่อนไขชำระเงิน:</span>
          {canSend && status === "ordered" ? (
            <>
              <select className="input !w-auto !py-1 text-sm" value={terms ?? ""} disabled={busy} aria-label="เงื่อนไขชำระเงิน"
                onChange={(e) => { const v = e.target.value as PayTerms | ""; if (v === "credit") { setDays(String(creditDays ?? "")); void act({ action: "po_terms", po_terms: "credit", po_credit_days: creditDays ?? 0 }); } else void act({ action: "po_terms", po_terms: v || null }); }}>
                <option value="">ยังไม่ระบุ — เลือกก่อนส่งให้ผู้ขาย</option>{PAY_TERMS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
              </select>
              {terms === "credit" && <label className="inline-flex items-center gap-1 text-sm text-slate-600">เครดิต <input className="input !w-20 !py-1 text-right" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))} onBlur={() => Number(days) !== (creditDays ?? 0) && void act({ action: "po_terms", po_terms: "credit", po_credit_days: Number(days) || 0 })} /> วัน</label>}
            </>
          ) : <b className="text-slate-800">{terms ? payTermsLabel(terms, creditDays) : "ยังไม่ระบุ"}</b>}
        </div>
        {terms === "advance" ? (
          <div className={`space-y-2 rounded-lg border p-2.5 ${paid ? "border-emerald-200 bg-emerald-50" : "border-amber-200 bg-amber-50"}`}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-slate-700">สถานะการชำระเงิน:</span>
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${paid ? "bg-emerald-600 text-white" : "bg-amber-500 text-white"}`}>{paid ? "ชำระแล้ว" : "รอชำระ"}</span>
              {paid && <span className="text-xs text-slate-600">{share.paidDate ? `เมื่อ ${share.paidDate}` : ""}{share.payNote ? ` · ${share.payNote}` : ""}</span>}
              {canSend && !payOpen && status === "ordered" && <button type="button" className="btn-secondary ml-auto text-xs" disabled={busy} onClick={() => { setPayOpen(true); if (share.payAccountId) setPayAcct(String(share.payAccountId)); }}>{paid ? "แก้ไขการชำระเงิน" : "บันทึกการชำระเงิน"}</button>}
            </div>
            {paid && share.payAccountId && (() => { const a = accounts.find((x) => x.id === share.payAccountId); return a ? <div className="text-xs text-slate-600">ชำระจากบัญชี: {acctLabel(a)}</div> : null; })()}
            {payOpen && (
              <div className="space-y-2">
                {accounts.length > 0 || canAddAccount ? <PayAccountPicker accounts={accounts} value={payAcct} onChange={setPayAcct} canAdd={canAddAccount} /> : null}
                <RefPicker refs={refs} amount={poTotal} value={refCode} onChange={setRefCode} required={refRequired} />
                <div className="flex flex-wrap gap-2">
                  <label className="text-xs text-slate-600">วันที่ชำระ<input type="date" className="input mt-1" value={payDate} onChange={(e) => { setPayDate(e.target.value); setMatchId(""); }} /></label>
                  <label className="min-w-[12rem] flex-1 text-xs text-slate-600">หมายเหตุ (ถ้ามี)<input className="input mt-1" maxLength={200} placeholder="เช่น โอนมัดจำครบจำนวน" value={payNote} onChange={(e) => setPayNote(e.target.value)} /></label>
                </div>
                <fieldset className="space-y-1.5 rounded-xl border border-slate-200 bg-white p-2.5">
                  <legend className="px-1 text-xs font-semibold text-slate-700">บันทึกใน ACCOUNTA</legend>
                  {dayMatches.length > 0 ? (
                    <>
                      <p className="text-xs text-slate-500">มีรายการที่ชำระในวันที่ {payDate} แล้ว ต้องการจับคู่กับรายการใดหรือไม่</p>
                      {dayMatches.map((c) => (
                        <label key={c.expenseId} className={`flex cursor-pointer items-start gap-2 rounded-xl border p-2 text-sm ${matchId === String(c.expenseId) ? "border-teal-500 bg-teal-50" : "border-slate-200"}`}>
                          <input type="radio" name="pay-match" className="mt-1 h-4 w-4 accent-teal-600" checked={matchId === String(c.expenseId)} onChange={() => setMatchId(String(c.expenseId))} />
                          <span className="min-w-0 flex-1"><span className="block truncate font-medium text-slate-800">{c.vendorName || "ไม่ระบุผู้ขาย"}{c.description ? ` · ${c.description}` : ""}</span><span className="text-xs tabular-nums text-slate-500">฿{c.amount.toLocaleString("th-TH", { minimumFractionDigits: 2 })}</span></span>
                        </label>
                      ))}
                      <label className={`flex cursor-pointer items-center gap-2 rounded-xl border p-2 text-sm ${matchId === "" ? "border-teal-500 bg-teal-50" : "border-slate-200"}`}>
                        <input type="radio" name="pay-match" className="h-4 w-4 accent-teal-600" checked={matchId === ""} onChange={() => setMatchId("")} />
                        <span className="text-slate-700">ไม่จับคู่ — สร้างรายการใหม่ใน ACCOUNTA</span>
                      </label>
                    </>
                  ) : <p className="text-xs text-slate-500">ไม่พบรายการที่ชำระในวันที่ {payDate} ระบบจะสร้างรายการใหม่ใน ACCOUNTA เป็นชำระแล้ว รอเอกสารบิล</p>}
                </fieldset>
                <div className="flex flex-wrap justify-end gap-2">
                  {paid && <button type="button" className="btn-secondary text-xs" disabled={busy} onClick={async () => { if (await act({ action: "po_pay", po_paid: false })) setPayOpen(false); }}>กลับเป็นรอชำระ</button>}
                  <button type="button" className="btn-secondary text-xs" onClick={() => setPayOpen(false)}>ยกเลิก</button>
                  <button type="button" className="btn-primary text-xs" disabled={busy || !payDate || (refRequired && !refCode) || (accounts.length > 0 && !payAcct)} onClick={async () => { if (await act({ action: "po_pay", po_paid: true, po_paid_date: payDate, po_pay_note: payNote.trim(), ...(refCode ? { po_ref_code: refCode } : {}), ...(payAcct ? { po_pay_account: Number(payAcct) } : {}), ...(matchId ? { po_match_expense: Number(matchId) } : {}) })) setPayOpen(false); }}>บันทึกว่าชำระแล้ว</button>
                </div>
              </div>
            )}
            {paid && share.sentAt && <p className="text-[11px] text-slate-500">เมื่ออัปเดตสถานะแล้ว กด "ส่งเข้ากลุ่ม LINE ผู้ขาย" อีกครั้งเพื่อแจ้งผู้ขายด้วยสถานะล่าสุด</p>}
          </div>
        ) : terms ? <p className="text-[11px] text-slate-500">ชำระเงินตอนบันทึกรับสินค้า — ที่นั่นเลือกบัญชีและวิธีชำระ</p> : <p className="text-[11px] text-slate-500">เลือกเงื่อนไขชำระเงินให้ตรงกับที่ตกลงกับผู้ขาย</p>}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3" aria-label="เอกสารใบสั่งซื้อ">
          <h3 className="text-sm font-semibold text-slate-800">เอกสารใบสั่งซื้อ</h3>
          <a className="flex min-h-[52px] items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 hover:border-brand hover:bg-slate-50" href={apiUrl(`/api/purchasing/po/${prId}/pdf`)} target="_blank" rel="noopener noreferrer">
            <span className="min-w-0"><span className="block text-sm font-semibold text-slate-800">ฉบับภายใน</span><span className="block text-xs text-slate-500">แสดงราคา ใช้ภายในองค์กร</span></span>
            <span className="shrink-0 text-xs font-semibold text-brand">เปิดเอกสาร ›</span>
          </a>
          {share.url && (
            <a className="flex min-h-[52px] items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 hover:border-brand hover:bg-slate-50" href={share.url} target="_blank" rel="noopener noreferrer">
              <span className="min-w-0"><span className="block text-sm font-semibold text-slate-800">ฉบับผู้ขาย</span><span className="block text-xs text-slate-500">ไม่แสดงราคา เปิดได้โดยไม่ต้องเข้าสู่ระบบ</span></span>
              <span className="shrink-0 text-xs font-semibold text-brand">เปิดเอกสาร ›</span>
            </a>
          )}
        </section>
        <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-3" aria-label="ส่งให้ผู้ขาย">
          <h3 className="text-sm font-semibold text-slate-800">ส่งให้ผู้ขาย</h3>
          {canSend && share.hasGroup ? (
            <button type="button" className="btn-line min-h-[48px] w-full text-sm" disabled={busy} onClick={() => window.confirm("ยืนยันส่งใบสั่งซื้อเข้ากลุ่ม LINE ของผู้ขาย?") && act({ action: "po_send" })}>
              <span className="inline-flex items-center justify-center gap-2"><LineLogo size={22} onGreen /><span>{share.sentAt ? "ส่งเข้ากลุ่ม LINE ของผู้ขายอีกครั้ง" : "ส่งเข้ากลุ่ม LINE ของผู้ขาย"}</span></span>
            </button>
          ) : <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">ผู้ขายรายนี้ยังไม่ได้ตั้งกลุ่ม LINE — คัดลอกลิงก์แล้วส่งให้ผู้ขายแทน</p>}
          {share.url && (
            <div className="grid grid-cols-2 gap-2">
              <button type="button" className="btn-secondary min-h-[44px] whitespace-nowrap !px-2 text-sm" onClick={copy}>{copied ? "คัดลอกแล้ว ✓" : "คัดลอกลิงก์"}</button>
              {lineShare && <a className="btn-secondary flex min-h-[44px] items-center justify-center whitespace-nowrap !px-2 text-sm" href={lineShare} target="_blank" rel="noopener noreferrer"><span className="inline-flex items-center gap-1.5 whitespace-nowrap"><LineLogo size={18} />ส่งทางไลน์</span></a>}
            </div>
          )}
          {share.sentAt ? <p className="flex items-center gap-1.5 text-xs font-medium text-emerald-700"><LineLogo size={16} />ส่งเข้ากลุ่ม LINE ของผู้ขายแล้วเมื่อ {share.sentAt}</p> : <p className="text-xs text-slate-500">ยังไม่เคยส่งเข้ากลุ่ม LINE ของผู้ขาย</p>}
        </section>
      </div>
      <p className="text-[11px] text-slate-500">ฉบับผู้ขายแสดงเฉพาะรายการ จำนวน และหน่วย ไม่แสดงราคา</p>
    </div>
  );
}


type RecvLine = { qty: string; price: string; amt?: string };   // amt = the line total as typed (so a half-typed decimal is not rewritten)

/** Step 1 of receiving: what really arrived and at what price. The order's quantity and price are the starting point; a price per kilo can differ every day. */
function ReceiveLines({ items, value, onChange, orderVat, orderSubtotal, vatText, onVat }: { items: Item[]; value: Record<number, RecvLine>; onChange: (v: Record<number, RecvLine>) => void; orderVat: number; orderSubtotal: number; vatText: string | null; onVat: (v: string | null) => void }) {
  const cur = (i: Item) => value[i.lineNo] ?? { qty: String(i.qty), price: String(i.unitPrice) };
  const set = (i: Item, patch: Partial<RecvLine>) => onChange({ ...value, [i.lineNo]: { ...cur(i), amt: undefined, ...patch } });
  const num = (t: string) => { const n = Number(t); return Number.isFinite(n) && n >= 0 ? n : 0; };
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const amountOf = (i: Item) => r2(num(cur(i).qty) * num(cur(i).price));
  const ordered = r2(items.reduce((t, i) => t + i.amount, 0)), now = r2(items.reduce((t, i) => t + amountOf(i), 0)), diff = r2(now - ordered);
  return (
    <div className="space-y-2 rounded-xl border border-slate-200 p-3">
      <div className="text-xs text-slate-600">กรอกจำนวนที่ได้รับจริงและราคาที่คิดจริง ใช้เป็นยอดตั้งต้นของบิลและต้นทุนในคลัง แก้ราคาต่อหน่วย หรือแก้ยอดรวมของรายการก็ได้ (เช่น เนื้อหมูที่ราคาต่อกิโลกรัมไม่เท่ากันทุกวัน)</div>
      <ul className="space-y-2">
        {items.map((i) => {
          const c = cur(i);
          const changed = num(c.qty) !== i.qty || num(c.price) !== i.unitPrice;
          return (
            <li key={i.lineNo} className={`rounded-xl border p-2.5 ${changed ? "border-amber-300 bg-amber-50/60" : "border-slate-200"}`}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm"><span className="font-medium text-slate-800">{i.description}</span><span className="text-xs text-slate-500">สั่ง {i.qty.toLocaleString("th-TH")} {i.unit} × ฿{fmtMoney(i.unitPrice)} = ฿{fmtMoney(i.amount)}</span></div>
              <div className="mt-1.5 grid grid-cols-3 gap-2">
                <label className="text-[11px] text-slate-500">ได้รับ ({i.unit || "หน่วย"})<input className="input mt-0.5 w-full text-right" inputMode="decimal" value={c.qty} onChange={(e) => set(i, { qty: e.target.value.replace(/[^0-9.]/g, "") })} /></label>
                <label className="text-[11px] text-slate-500">ราคาต่อหน่วย<input className="input mt-0.5 w-full text-right" inputMode="decimal" value={c.price} onChange={(e) => set(i, { price: e.target.value.replace(/[^0-9.]/g, "") })} /></label>
                <label className="text-[11px] text-slate-500">รวม (บาท)<input className="input mt-0.5 w-full text-right" inputMode="decimal" value={c.amt ?? String(amountOf(i))} onChange={(e) => { const t = e.target.value.replace(/[^0-9.]/g, ""); const a = num(t); const q = num(c.qty); set(i, { amt: t, price: q > 0 ? String(Math.round((a / q) * 10000) / 10000) : c.price }); }} /></label>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-sm">
        <span className="text-slate-600">รวมที่ได้รับจริง (ก่อน VAT) <b className="tabular-nums text-slate-800">฿{fmtMoney(now)}</b></span>
        <span className={`text-xs font-semibold tabular-nums ${diff === 0 ? "text-slate-400" : diff > 0 ? "text-rose-600" : "text-emerald-700"}`}>{diff === 0 ? "ตรงกับใบสั่งซื้อ" : `${diff > 0 ? "สูงกว่า" : "ต่ำกว่า"}ใบสั่งซื้อ ฿${fmtMoney(Math.abs(diff))}`}</span>
      </div>
      {/* VAT and grand total, typed like on the order (owner 2027-01-02) */}
      {(() => {
        const share = orderSubtotal > 0 ? r2(now * orderVat / orderSubtotal) : 0;
        const vat = vatText == null ? share : Math.min(now, Math.max(0, Number(vatText.replace(/,/g, "")) || 0));
        return (
          <div className="ml-auto w-full max-w-sm space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-sm">
            <div className="flex items-center justify-between text-slate-600"><span>ยอดก่อน VAT</span><span className="tabular-nums">฿{fmtMoney(now)}</span></div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-slate-500">VAT (฿)</span>
              <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                <input className="input !w-28 !py-1.5 text-right tabular-nums" inputMode="decimal" aria-label="ยอด VAT ที่ได้รับจริง" value={vatText ?? (share ? String(share) : "")} placeholder="0.00" onChange={(e) => onVat(e.target.value)} />
                <button type="button" className="chip" onClick={() => onVat("")}>ไม่มี</button>
                <button type="button" className="chip whitespace-nowrap" onClick={() => onVat(String(r2(now * 7 / 100)))}>7% ทั้งบิล</button>
                <button type="button" className="chip whitespace-nowrap" onClick={() => onVat(null)}>ตามใบสั่งซื้อ</button>
              </span>
            </div>
            <div className="flex items-center justify-between border-t border-slate-200 pt-2 text-base font-bold text-slate-800"><span>รวมทั้งสิ้น</span><span className="tabular-nums">฿{fmtMoney(r2(now + vat))}</span></div>
          </div>
        );
      })()}
    </div>
  );
}
