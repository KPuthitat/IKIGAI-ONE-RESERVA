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
  const [open, setOpen] = useState<string | null>(null);
  const [only, setOnly] = useState<"all" | "me">("all");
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
      try { const r = await fetch(apiUrl("/api/admin/purchase-flow")); const j = await r.json(); if (r.ok) { setRows(j.rows); setStages(j.stages ?? []); } else setErr(j.message ?? "โหลดไม่สำเร็จ"); }
      catch { setErr("เชื่อมต่อไม่สำเร็จ"); }
    })();
  }, []);
  if (err) return <div className="card text-sm text-rose-700">{err}</div>;
  if (!rows) return <div className="card text-sm text-slate-500">กำลังโหลด…</div>;
  const mineCount = rows.filter((r) => r.waitingMe).length;
  const byMe = only === "me" ? rows.filter((r) => r.waitingMe) : rows;
  const list = stage ? byMe.filter((r) => r.flow.steps.some((x) => x.key === stage && x.state === "current")) : byMe;
  return (
    <div className="space-y-3">
      <FlowOverview stages={stages} selected={stage} onSelect={setStage} />
      {/* Segmented switch (owner 2026-12-10): two equal halves with the counts as badges */}
      <div role="tablist" aria-label="กรองรายการ" className="grid grid-cols-2 gap-1 rounded-2xl bg-slate-100 p-1">
        {([["all", "ทั้งหมด", rows.length], ["me", "รอฉัน", mineCount]] as const).map(([k, label, n]) => {
          const on = only === k;
          return (
            <button key={k} type="button" role="tab" aria-selected={on} onClick={() => setOnly(k)}
              className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl text-sm font-semibold transition ${on ? "bg-white text-brand shadow-sm" : "text-slate-500 hover:text-slate-700"}`}>
              {label}
              <span className={`rounded-full px-2 py-0.5 text-xs tabular-nums ${on ? "bg-brand text-white" : k === "me" && n > 0 ? "bg-amber-100 text-amber-800" : "bg-white/70 text-slate-500"}`}>{n}</span>
            </button>
          );
        })}
      </div>
      {list.length === 0 ? <div className="card text-sm text-slate-500 text-center py-8">{stage ? "ไม่มีรายการที่ค้างในขั้นนี้" : only === "me" ? "ไม่มีรายการที่รอท่าน" : "ไม่มีรายการค้าง"}</div> : (
        <ul className="space-y-2">
          {list.map((r) => (
            <li key={r.key} className={`card !p-4 space-y-2 ${r.waitingMe ? "ring-2 ring-brand/40" : ""}`}>
              <button type="button" className="w-full text-left min-h-[44px]" onClick={() => setOpen(open === r.key ? null : r.key)} aria-expanded={open === r.key}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 break-words">{r.flow.kind === "funding" && <span className="mr-1.5 rounded bg-violet-100 text-violet-800 text-[11px] px-1.5 py-0.5">ขอเบิกเงิน</span>}{r.waitingMe && <span className="mr-1.5 rounded bg-brand text-white text-[11px] px-1.5 py-0.5">รอท่าน</span>}{r.title}</div>
                    <div className="text-xs text-slate-500">{r.number} · {r.branchName}</div>
                  </div>
                  <div className="font-bold tabular-nums">฿{baht(r.amount)}</div>
                </div>
                <div className="mt-2 flex items-center gap-1" aria-hidden>{r.flow.steps.map((s) => <span key={s.key} className={`h-1.5 flex-1 rounded-full ${DOT[s.state]}`} />)}</div>
              </button>
              <FlowHeadline flow={r.flow} />
              <button type="button" onClick={() => setOpen(open === r.key ? null : r.key)} aria-expanded={open === r.key}
                className="flex w-full min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 text-sm font-semibold text-slate-600 hover:bg-slate-100">
                {open === r.key ? "ซ่อนขั้นตอน" : "ดูขั้นตอนทั้งหมด"}<span aria-hidden className={`transition-transform ${open === r.key ? "rotate-180" : ""}`}>⌄</span>
              </button>
              {open === r.key && (
                <div className="pt-1 space-y-2">
                  <PurchaseFlowChart flow={r.flow} />
                  <div className="flex flex-wrap gap-2">
                    {r.flow.memoId && <a className="btn-secondary min-h-[44px] px-4 text-sm inline-flex items-center" href={apiUrl(`/admin/memos?id=${r.flow.memoId}`)}>เปิดบันทึกข้อความ</a>}
                    {r.flow.prId && <a className="btn-secondary min-h-[44px] px-4 text-sm inline-flex items-center" href={apiUrl(`/admin/accounta/purchasing?pr=${r.flow.prId}`)}>เปิด {r.flow.prNo}</a>}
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
