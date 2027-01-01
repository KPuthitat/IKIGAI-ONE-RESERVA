"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { fmtMoney } from "@/lib/format";
import { apiUrl } from "@/lib/url";
import { api, KIND_LABEL, STATUS, type Kind, type Overview, type Pr, type Usage, type View } from "./types";
import PrFormModal from "./PrFormModal";
import PrDetailModal from "./PrDetailModal";
import BudgetModal from "./BudgetModal";
import SendPrBar from "./SendPrBar";
import LineLogo from "@/app/components/LineLogo";

type Tab = "pending" | "active" | "done" | "all";
type TabDef = { key: Tab; label: string; match: (p: Pr) => boolean };
// Each step of the flow has its own list and its own tabs (owner 2026-12-11): ใบขอซื้อ → ใบสั่งซื้อ → บันทึกรับสินค้า.
const TABS_BY_VIEW: Record<View, TabDef[]> = {
  pr: [
    { key: "pending", label: "รออนุมัติ", match: (p) => p.status === "submitted" },
    { key: "active", label: "ร่าง · ไม่อนุมัติ · อนุมัติแล้ว", match: (p) => ["draft", "approved", "rejected"].includes(p.status) },
    { key: "done", label: "ออกใบสั่งซื้อแล้ว · ปิด · ยกเลิก", match: (p) => ["ordered", "received", "closed", "cancelled"].includes(p.status) },
    { key: "all", label: "ทั้งหมด", match: () => true }
  ],
  po: [
    { key: "pending", label: "รอออกใบสั่งซื้อ", match: (p) => p.status === "approved" },
    { key: "active", label: "สั่งซื้อแล้ว · รอรับสินค้า", match: (p) => p.status === "ordered" },
    { key: "done", label: "รับสินค้าแล้ว · ปิด", match: (p) => ["received", "closed"].includes(p.status) },
    { key: "all", label: "ทั้งหมด", match: (p) => ["approved", "ordered", "received", "closed"].includes(p.status) }
  ],
  gr: [
    { key: "pending", label: "รอรับสินค้า", match: (p) => p.status === "ordered" },
    { key: "active", label: "รับแล้ว · รอบิล", match: (p) => p.status === "received" },
    { key: "done", label: "ปิดแล้ว", match: (p) => p.status === "closed" },
    { key: "all", label: "ทั้งหมด", match: (p) => ["ordered", "received", "closed"].includes(p.status) }
  ]
};
const VIEW_TEXT: Record<View, { list: string; empty: string }> = {
  pr: { list: "ใบขอซื้อ (PR)", empty: "ไม่มีใบขอซื้อ" },
  po: { list: "ใบสั่งซื้อ (PO)", empty: "ไม่มีใบสั่งซื้อ" },
  gr: { list: "บันทึกรับสินค้า", empty: "ไม่มีรายการรอรับสินค้า" }
};

const TH_MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const monthOf = (p: Pr) => Number((p.createdAt ?? "").slice(5, 7)) || 0;   // by the day the request was made (owner 2027-01-02: list split by month)

function Bar({ used, budget }: { used: number; budget: number }) {
  const pct = budget > 0 ? Math.min(100, Math.round((used / budget) * 100)) : used > 0 ? 100 : 0;
  const over = used > budget;
  return <div className="h-1.5 w-24 rounded-full bg-slate-100 overflow-hidden"><div className={`h-full ${over ? "bg-rose-500" : pct > 80 ? "bg-amber-500" : "bg-emerald-500"}`} style={{ width: `${pct}%` }} /></div>;
}

export default function PurchasingClient({ openPrId, view = "pr" }: { openPrId: number | null; view?: View }) {
  const router = useRouter();   // refresh the server-drawn menu badges after every change
  const TABS = TABS_BY_VIEW[view];
  const [year, setYear] = useState(new Date().getFullYear());
  const [data, setData] = useState<Overview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("pending");
  const [month, setMonth] = useState<number | "all">("all");
  const [form, setForm] = useState<{ edit: number | null } | null>(null);
  const [detailId, setDetailId] = useState<number | null>(openPrId);
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());

  const load = useCallback(async () => {
    const r = await api<Overview>(apiUrl(`/api/admin/accounta/purchasing?year=${year}`));
    if (!r.ok) { setErr(r.j.message ?? "โหลดข้อมูลไม่สำเร็จ"); return; }
    setErr(null); setData(r.j);
  }, [year]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setMonth("all"); }, [tab, year]);
  // land on the tab that has something to do the first time the data arrives
  useEffect(() => { if (data && !data.prs.some((p) => TABS[0].match(p))) setTab((t) => (t === "pending" ? "active" : t)); }, [data?.year]); // eslint-disable-line react-hooks/exhaustive-deps

  // The branch is the one chosen in the top bar (owner 2027-01-02: no second branch picker on this page); only when the person has no active branch here do we show every branch.
  const branchFilter: number | "all" = data?.activeBranchId != null && data.branches.some((b) => b.id === data.activeBranchId) ? data.activeBranchId : "all";
  const usage = useMemo(() => (data?.usage ?? []).filter((u) => branchFilter === "all" || u.branchId === branchFilter), [data, branchFilter]);
  const sums = useMemo(() => {
    const z = () => ({ budget: 0, actual: 0, committed: 0, remaining: 0 });
    const s: Record<Kind, ReturnType<typeof z>> = { opex: z(), capex: z() };
    for (const u of usage) { const t = s[u.kind]; t.budget += u.budget; t.actual += u.actual; t.committed += u.committed; t.remaining += u.remaining; }
    return s;
  }, [usage]);
  const prs = useMemo(() => (data?.prs ?? []).filter((p) => (branchFilter === "all" || p.branchId === branchFilter) && TABS.find((t) => t.key === tab)!.match(p)), [data, tab, branchFilter]);
  const monthCounts = useMemo(() => { const c = new Map<number, number>(); for (const p of prs) c.set(monthOf(p), (c.get(monthOf(p)) ?? 0) + 1); return c; }, [prs]);
  const shown = useMemo(() => prs.filter((p) => month === "all" || monthOf(p) === month), [prs, month]);
  // newest month first, each with its own heading and total
  const groups = useMemo(() => {
    const m = new Map<number, Pr[]>();
    for (const p of shown) (m.get(monthOf(p)) ?? m.set(monthOf(p), []).get(monthOf(p))!).push(p);
    return [...m.entries()].sort((a, b) => b[0] - a[0]).map(([mo, rows]) => ({ mo, rows, total: rows.reduce((t, r) => t + r.total, 0) }));
  }, [shown]);
  const pendingCount = (data?.prs ?? []).filter((p) => (branchFilter === "all" || p.branchId === branchFilter) && TABS[0].match(p)).length;   // the badge follows the branch picked, so it never counts another branch's request
  const branchName = (id: number) => data?.branches.find((b) => b.id === id)?.name ?? `#${id}`;

  if (err) return <div className="card text-sm text-rose-600">{err}</div>;
  if (!data) return <div className="card text-sm text-slate-400">กำลังโหลด…</div>;

  return (
    <div className="space-y-4">
      <div className="card flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1 rounded-xl bg-slate-50 p-1">
          <button type="button" aria-label="ปีก่อนหน้า" className="chip" onClick={() => setYear((y) => y - 1)}>◀</button>
          <div className="w-24 text-center font-bold text-slate-800">ปี {year + 543}</div>
          <button type="button" aria-label="ปีถัดไป" className="chip" onClick={() => setYear((y) => y + 1)}>▶</button>
        </div>
        <div className="flex-1" />
        {view === "pr" && data.me.isApprover && <button type="button" className="btn-sm !min-h-[44px] !px-4 !text-sm" onClick={() => setBudgetOpen(true)}>ตั้ง/แก้งบประมาณ</button>}
        {view === "pr" && !data.me.positionOnly && <button type="button" className="btn-primary !min-h-[44px] text-sm" onClick={() => setForm({ edit: null })}>+ สร้างใบขอซื้อ (PR)</button>}
      </div>

      {view === "pr" && !data.me.positionOnly && (
        <a href={apiUrl("/admin/accounta/budget-boxes")} className="card flex items-center justify-between gap-3 hover:bg-slate-50">
          <span className="min-w-0"><span className="block font-semibold text-slate-800">งบประมาณรายหมวด → กล่องงบประมาณ (ACCOUNTA)</span><span className="block text-xs text-slate-500">ดูงบคงเหลือของแต่ละหมวดและกล่องกำไรได้ที่ ACCOUNTA · ใบขอซื้อแต่ละใบยังแสดงผลต่องบของหมวดนั้นในหน้ารายละเอียด</span></span>
          <span aria-hidden className="text-brand">›</span>
        </a>
      )}

      <div className="card">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="font-semibold text-slate-700 mr-2">{VIEW_TEXT[view].list}</div>
          {TABS.map((t) => (
            <button key={t.key} type="button" aria-pressed={tab === t.key} className={`chip ${tab === t.key ? "chip-active" : ""}`} onClick={() => setTab(t.key)}>
              {t.label}{t.key === "pending" && pendingCount > 0 && <span className="chip-count ml-1">{pendingCount}</span>}
            </button>
          ))}
        </div>
        {prs.length > 0 && (
          <div className="-mx-1 mb-3 flex gap-1.5 overflow-x-auto px-1 pb-1" role="group" aria-label="เลือกเดือน">
            <button type="button" aria-pressed={month === "all"} className={`chip shrink-0 ${month === "all" ? "chip-active" : ""}`} onClick={() => setMonth("all")}>ทุกเดือน</button>
            {[...monthCounts.keys()].sort((a, b) => a - b).map((mo) => (
              <button key={mo} type="button" aria-pressed={month === mo} className={`chip shrink-0 ${month === mo ? "chip-active" : ""}`} onClick={() => setMonth(mo)}>
                {TH_MONTHS[mo - 1] ?? "ไม่ระบุ"}<span className="chip-count ml-1">{monthCounts.get(mo)}</span>
              </button>
            ))}
          </div>
        )}
        {shown.length === 0 ? <div className="text-sm text-slate-400 py-6 text-center">{VIEW_TEXT[view].empty}</div> : (
          <div>
            {/* phone: one card per document, grouped by month — no sideways scrolling */}
            <div className="space-y-4 md:hidden">
              {groups.map((g) => (
                <section key={g.mo}>
                  <div className="mb-2 flex items-baseline justify-between gap-2 px-1">
                    <h3 className="text-sm font-bold text-slate-700">{TH_MONTHS[g.mo - 1] ?? "ไม่ระบุเดือน"} {year + 543}</h3>
                    <span className="text-xs text-slate-500">{g.rows.length} รายการ · {fmtMoney(g.total)}</span>
                  </div>
                  <ul className="space-y-2">
                    {g.rows.map((p) => (
                      <li key={p.id} className="flex items-stretch gap-2">
                        {view === "pr" && !data.me.positionOnly && (p.status === "draft" || p.status === "submitted") && (
                          <label className="flex w-9 shrink-0 items-center justify-center" onClick={(e) => e.stopPropagation()}>
                            <input type="checkbox" className="h-5 w-5" aria-label={`เลือก ${p.prNo} เพื่อส่งเข้ากลุ่ม`} checked={picked.has(p.id)} onChange={() => setPicked((st) => { const n = new Set(st); if (n.has(p.id)) n.delete(p.id); else n.add(p.id); return n; })} />
                          </label>
                        )}
                        <button type="button" onClick={() => setDetailId(p.id)} className="min-h-[64px] w-full min-w-0 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-left shadow-sm active:bg-slate-50">
                          <div className="flex items-start justify-between gap-2">
                            <span className="font-semibold text-brand">{view !== "pr" && p.poNo ? p.poNo : p.prNo}</span>
                            <span className={`tag shrink-0 whitespace-nowrap ${STATUS[p.status].cls}`}>{STATUS[p.status].label}</span>
                          </div>
                          <div className="mt-1 break-words text-sm text-slate-800">{p.title}</div>
                          <div className="mt-1.5 flex items-end justify-between gap-2">
                            <span className="min-w-0 text-xs text-slate-500">{p.category}{(view === "pr" ? p.requestedByName : p.vendorName) ? ` · ${view === "pr" ? p.requestedByName : p.vendorName}` : ""}</span>
                            <span className="shrink-0 font-bold tabular-nums text-slate-800">{fmtMoney(p.total)}</span>
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
            <div className="hidden overflow-x-auto -mx-1 px-1 pb-1 md:block">
            <table className="data-table is-compact">
              <thead><tr>{view === "pr" && <th className="w-8 py-2" aria-label="เลือกส่งเข้ากลุ่ม" />}<th className="py-2 pr-5 whitespace-nowrap">{view === "pr" ? "เลขที่" : "ใบสั่งซื้อ / ใบขอซื้อ"}</th><th className="pr-5 min-w-[16rem]">เรื่อง</th><th className="pr-5 whitespace-nowrap">สาขา</th><th className="pr-5 min-w-[12rem]">ประเภท/หมวด</th><th className="pr-5 text-right whitespace-nowrap">ยอดรวม</th><th className="pr-5 whitespace-nowrap">{view === "pr" ? "ผู้ขอ" : "ผู้ขาย"}</th><th className="whitespace-nowrap">สถานะ</th></tr></thead>
              <tbody>
                {groups.map((g) => (
                  <Fragment key={g.mo}>
                  <tr className="bg-slate-50"><td colSpan={view === "pr" ? 8 : 7} className="py-2 pl-2 text-xs font-bold text-slate-600">{TH_MONTHS[g.mo - 1] ?? "ไม่ระบุเดือน"} {year + 543} · {g.rows.length} รายการ · {fmtMoney(g.total)}</td></tr>
                {g.rows.map((p) => (
                  <tr key={p.id} onClick={() => setDetailId(p.id)} className="border-b border-slate-100 last:border-0 hover:bg-slate-50 cursor-pointer">
                    {view === "pr" && <td className="w-8" onClick={(e) => e.stopPropagation()}>{(p.status === "draft" || p.status === "submitted") && !data.me.positionOnly && (
                      <input type="checkbox" className="h-5 w-5" aria-label={`เลือก ${p.prNo} เพื่อส่งเข้ากลุ่ม`} checked={picked.has(p.id)} onChange={() => setPicked((s) => { const n = new Set(s); if (n.has(p.id)) n.delete(p.id); else n.add(p.id); return n; })} />)}</td>}
                    <td className="py-3 pr-5 whitespace-nowrap font-medium text-brand">{view !== "pr" && p.poNo ? p.poNo : p.prNo}{view === "pr" ? (p.poNo && <span className="block text-[11px] text-slate-400">{p.poNo}</span>) : <span className="block text-[11px] text-slate-400">{p.prNo}</span>}</td>
                    <td className="pr-5 min-w-[16rem]">{p.title}{view === "pr" && (p.status === "draft" || p.status === "submitted") && <span className={`pill ml-1 ${p.lineSentAt ? "pill-emerald" : "pill-slate"}`}>{p.lineSentAt ? <span className="inline-flex items-center gap-1"><LineLogo size={13} onGreen />ส่งเข้ากลุ่มแล้ว</span> : "ยังไม่ส่งเข้ากลุ่ม"}</span>}{p.overBudget && <span className="pill pill-rose ml-1">เกินงบ</span>}</td>
                    <td className="pr-5 whitespace-nowrap">{p.branchName}</td>
                    <td className="pr-5 text-xs min-w-[12rem]"><span className={`tag whitespace-nowrap ${p.kind === "capex" ? "tag-info" : "tag-mute"} mr-1`}>{KIND_LABEL[p.kind]}</span><span className="block mt-1 text-slate-600">{p.category}</span></td>
                    <td className="pr-5 text-right tabular-nums whitespace-nowrap">{fmtMoney(p.total)}</td>
                    <td className="pr-5 whitespace-nowrap">{view === "pr" ? p.requestedByName : (p.vendorName || "—")}</td>
                    <td className="whitespace-nowrap"><span className={`tag whitespace-nowrap ${STATUS[p.status].cls}`}>{STATUS[p.status].label}</span></td>
                  </tr>
                ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        )}
      </div>

      {view === "pr" && <SendPrBar ids={[...picked]} endpoint="admin" onDone={async () => { setPicked(new Set()); await load(); }} />}
      {form && <PrFormModal data={data} editId={form.edit} defaultBranch={data.activeBranchId ?? (branchFilter === "all" ? (data.me.adminBranchIds[0] ?? data.branches[0]?.id) : branchFilter)}
        onClose={() => setForm(null)} onSaved={async (id) => { setForm(null); await load(); setDetailId(id); }} />}
      {detailId != null && <PrDetailModal id={detailId} view={view} me={data.me} memoSkipDefault={data.memoSkipDefault ?? ""} onClose={() => setDetailId(null)} onChanged={async () => { await load(); router.refresh(); }} onEdit={(id) => { setDetailId(null); setForm({ edit: id }); }} />}
      {budgetOpen && <BudgetModal data={data} onClose={() => setBudgetOpen(false)} onSaved={async () => { setBudgetOpen(false); await load(); }} />}
    </div>
  );
}
