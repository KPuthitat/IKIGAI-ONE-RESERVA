"use client";

import { useEffect, useState } from "react";
import { apiUrl } from "@/lib/url";
import PurchaseFlowChart, { FlowHeadline } from "@/app/components/PurchaseFlowChart";
import type { FlowRow, StageSummary } from "@/lib/purchase-flow";
import type { StageKey } from "@/lib/purchase-guide";
import FlowOverview from "./FlowOverview";

const baht = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const DOT = { done: "bg-emerald-500", current: "nk-gradient", todo: "bg-slate-200", skipped: "bg-slate-300", failed: "bg-rose-500" } as const;

export default function FlowTrackerClient() {
  const [rows, setRows] = useState<FlowRow[] | null>(null);
  const [stages, setStages] = useState<StageSummary[]>([]);
  const [stage, setStage] = useState<StageKey | null>(null);
  const [err, setErr] = useState("");
  const [branchName, setBranchName] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [linkMsg, setLinkMsg] = useState<{ key: string; text: string; url?: string } | null>(null);
  async function copyLink(key: string) {
    setLinkMsg({ key, text: "กำลังสร้างลิงก์…" });
    try {
      const r = await fetch(apiUrl("/api/admin/purchase-flow/link"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) { setLinkMsg({ key, text: j.message ?? "สร้างลิงก์ไม่สำเร็จ" }); return; }
      let copied = false; try { await navigator.clipboard.writeText(j.url); copied = true; } catch { /* the link is shown below to copy by hand */ }
      setLinkMsg({ key, url: j.url, text: copied ? `คัดลอกลิงก์แล้ว (ใช้ได้ ${j.days} วัน) ส่งให้ผู้เกี่ยวข้องได้เลย` : `ลิงก์ (ใช้ได้ ${j.days} วัน) — คัดลอกด้านล่าง` });
    } catch { setLinkMsg({ key, text: "เชื่อมต่อไม่สำเร็จ" }); }
  }
  useEffect(() => {
    (async () => {
      try { const r = await fetch(apiUrl("/api/admin/purchase-flow")); const j = await r.json(); if (r.ok) { setRows(j.rows); setStages(j.stages ?? []); setBranchName(j.branchName ?? null); } else setErr(j.message ?? "โหลดไม่สำเร็จ"); }
      catch { setErr("เชื่อมต่อไม่สำเร็จ"); }
    })();
  }, []);
  if (err) return <div className="card text-sm text-rose-700">{err}</div>;
  if (!rows) return <div className="card text-sm text-slate-500">กำลังโหลด…</div>;
  const list = stage ? rows.filter((r) => r.flow.steps.some((x) => x.key === stage && x.state === "current")) : rows;
  return (
    <div className="space-y-3">
      {branchName && <div className="text-sm text-slate-600">แสดงเฉพาะสาขา <b>{branchName}</b> <span className="text-xs text-slate-400">(เปลี่ยนสาขาที่แถบด้านบน)</span></div>}
      <FlowOverview stages={stages} selected={stage} onSelect={setStage} />
      {list.length === 0 ? <div className="card text-sm text-slate-500 text-center py-8">{stage ? "ไม่มีรายการที่ค้างในขั้นนี้" : "ไม่มีรายการค้าง"}</div> : (
        <ul className="space-y-2">
          {list.map((r) => (
            <li key={r.key} className="card !p-4 space-y-2">
              <button type="button" className="w-full text-left min-h-[44px]" onClick={() => setOpen(open === r.key ? null : r.key)} aria-expanded={open === r.key}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 break-words">{r.flow.kind === "funding" && <span className="mr-1.5 rounded bg-violet-100 text-violet-800 text-[11px] px-1.5 py-0.5">ขอเบิกเงิน</span>}{r.title}</div>
                    <div className="text-xs text-slate-500">{r.number} · {r.branchName}</div>
                  </div>
                  <div className="font-bold tabular-nums">฿{baht(r.amount)}</div>
                </div>
                <div className="mt-2 flex items-center gap-1" aria-hidden>{r.flow.steps.map((s) => <span key={s.key} className={`h-1.5 flex-1 rounded-full ${DOT[s.state]}`} />)}</div>
              </button>
              <FlowHeadline flow={r.flow} />
              <button type="button" onClick={() => setOpen(open === r.key ? null : r.key)} aria-expanded={open === r.key}
                className="flex w-full min-h-[44px] items-center justify-center gap-1.5 rounded-xl border-t border-slate-100 pt-1 text-sm font-medium text-brand hover:text-brand/80">
                {open === r.key ? "ซ่อนขั้นตอน" : "ดูขั้นตอนทั้งหมด"}
                <svg aria-hidden viewBox="0 0 20 20" className={`h-4 w-4 transition-transform duration-200 ${open === r.key ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 8l5 5 5-5" /></svg>
              </button>
              {open === r.key && (
                <div className="pt-1 space-y-2">
                  <PurchaseFlowChart flow={r.flow} />
                  <div className="flex flex-wrap gap-2">
                    {r.flow.memoId && <a className="btn-secondary min-h-[44px] px-4 text-sm inline-flex items-center" href={apiUrl(`/staff/inventa/purchasing/memos?id=${r.flow.memoId}`)}>เปิดบันทึกข้อความ</a>}
                    {r.flow.prId && <a className="btn-secondary min-h-[44px] px-4 text-sm inline-flex items-center" href={apiUrl(`/staff/inventa/purchasing/requests?pr=${r.flow.prId}`)}>เปิด {r.flow.prNo}</a>}
                    {r.flow.kind === "purchase" && <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" onClick={() => copyLink(r.key)}>คัดลอกลิงก์ติดตาม (Track &amp; trace)</button>}
                  </div>
                  {linkMsg?.key === r.key && (
                    <div className="text-xs rounded-lg bg-emerald-50 text-emerald-800 px-3 py-2 break-all">{linkMsg.text}{linkMsg.url && <div className="mt-1 font-mono select-all">{linkMsg.url}</div>}</div>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
