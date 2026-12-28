"use client";

import { useMemo, useState } from "react";
import { apiUrl } from "@/lib/url";
import { nameWithPrefix } from "@/lib/name";
import type { OtRow } from "./OtApprovalsClient";
import type { BreakSkipWithName } from "@/lib/break-skip";

// The overtime approval menu (owner 2026-12-13): four figures + budget bar on top, tabs (waiting / approved / not approved), an area filter,
// sort by date, one card per request (a supervisor's filing, or a single person's own request) with every person's asked-vs-real time,
// warning chips with their reasons, tick several cards → "approve selected". Rejecting needs a reason that the supervisor and the staff see.

export type OtSummary = { envelope: number | null; approved: number; pending: number; headroom: number | null; ym: string };
type Tab = "pending" | "approved" | "rejected";
// what kind of overtime a card is (owner 2026-12-28): before the normal hours / after them / working through the break
type Kind = "all" | "early" | "late" | "break";
const KINDS: Array<[Kind, string]> = [["all", "ทั้งหมด"], ["early", "เข้าก่อนเวลาปกติ"], ["late", "ออกหลังเวลาปกติ"], ["break", "ขอทำงานเวลาพัก"]];
const breakTab = (b: BreakSkipWithName): Tab => (b.status === "pending" ? "pending" : b.status === "approved" ? "approved" : "rejected");

const hasLate = (r: OtRow) => !!r.requested_until;
const hasEarly = (r: OtRow) => !!r.requested_from;
const actionable = (r: OtRow) => (hasLate(r) && r.status === "pending") || (hasEarly(r) && r.early_status === "pending");
const tabOf = (r: OtRow): Tab => {
  if (actionable(r)) return "pending";
  const segs = [hasLate(r) ? r.status : null, hasEarly(r) ? r.early_status : null].filter(Boolean);
  return segs.includes("approved") ? "approved" : "rejected";
};
const baht = (n: number) => Math.round(n).toLocaleString("th-TH");
const WEEK = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const thDate = (d: string) => { const dt = new Date(`${d}T00:00:00Z`); return `วัน${WEEK[dt.getUTCDay()]}ที่ ${dt.getUTCDate()} ${MONTHS[dt.getUTCMonth()]} ${dt.getUTCFullYear() + 543}`; };
const MON = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const thShort = (d: string) => { const dt = new Date(`${d}T00:00:00Z`); return `${WEEK[dt.getUTCDay()]} ${dt.getUTCDate()} ${MON[dt.getUTCMonth()]} ${dt.getUTCFullYear() + 543}`; };
// Monday of the week a date falls in (the week the owner reads OT by)
const weekStart = (d: string) => { const dt = new Date(`${d}T00:00:00Z`); dt.setUTCDate(dt.getUTCDate() - ((dt.getUTCDay() + 6) % 7)); return dt.toISOString().slice(0, 10); };
const weekLabel = (mon: string) => {
  const a = new Date(`${mon}T00:00:00Z`), b = new Date(a.getTime() + 6 * 86400_000);
  const sameMonth = a.getUTCMonth() === b.getUTCMonth();
  return `${a.getUTCDate()}${sameMonth ? "" : ` ${MON[a.getUTCMonth()]}`} – ${b.getUTCDate()} ${MON[b.getUTCMonth()]} ${b.getUTCFullYear() + 543}`;
};
const minutesLabel = (m: number) => (m % 60 === 0 ? `${m / 60} ชั่วโมง` : m > 60 ? `${Math.floor(m / 60)} ชั่วโมง ${m % 60} นาที` : `${m} นาที`);

type Card = { key: string; date: string; area: string; filedBy: string | null; branch: string | null; rows: OtRow[]; batchReason: string | null };

function Chip({ tone, children, title }: { tone: "red" | "amber" | "violet" | "slate"; children: React.ReactNode; title?: string }) {
  const c = { red: "border-rose-300 bg-rose-50 text-rose-700", amber: "border-amber-300 bg-amber-50 text-amber-800", violet: "border-fuchsia-300 bg-fuchsia-50 text-fuchsia-700", slate: "border-slate-200 bg-slate-50 text-slate-600" }[tone];
  return <span title={title} className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${c}`}>{children}</span>;
}

export default function OtRequestList({ rows, breaks = [], summary, isExec, onChanged }: { rows: OtRow[]; breaks?: BreakSkipWithName[]; summary: OtSummary; isExec: boolean; onChanged: () => void }) {
  const [tab, setTab] = useState<Tab>("pending");
  const [area, setArea] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const [asc, setAsc] = useState(true);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const areas = useMemo(() => [...new Set(rows.map((r) => r.area?.trim()).filter(Boolean) as string[])].sort(), [rows]);
  const kindOk = (r: OtRow) => kind === "all" || (kind === "early" && hasEarly(r)) || (kind === "late" && hasLate(r));
  const breakOk = (b: BreakSkipWithName) => (kind === "all" || kind === "break") && !area;   // a break request has no work area
  const counts = useMemo(() => {
    const c = { pending: 0, approved: 0, rejected: 0 };
    for (const r of rows) if (kindOk(r)) c[tabOf(r)]++;
    for (const b of breaks) if (breakOk(b)) c[breakTab(b)]++;
    return c;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, breaks, kind, area]);
  const kindCounts = useMemo(() => {
    const k = { all: 0, early: 0, late: 0, break: 0 };
    for (const r of rows) if (tabOf(r) === tab) { k.all++; if (hasEarly(r)) k.early++; if (hasLate(r)) k.late++; }
    for (const b of breaks) if (breakTab(b) === tab) { k.all++; k.break++; }
    return k;
  }, [rows, breaks, tab]);

  const cards = useMemo(() => {
    const m = new Map<string, Card>();
    for (const r of rows) {
      if (tabOf(r) !== tab || !kindOk(r)) continue;
      if (area && (r.area ?? "") !== area) continue;
      const key = r.batch_id ? `b${r.batch_id}-${r.work_date}` : `s${r.id}`;
      const c = m.get(key) ?? { key, date: r.work_date, area: "", filedBy: r.filed_by_name ?? null, branch: r.branch_name, rows: [], batchReason: r.reason ?? null };
      c.rows.push(r); c.area = [...new Set(c.rows.map((x) => x.area?.trim()).filter(Boolean) as string[])].join(" · "); m.set(key, c);
    }
    // a person's own requests of one day are shown together
    const list = [...m.values()];
    list.sort((a, b) => (a.date === b.date ? a.key.localeCompare(b.key) : asc ? (a.date < b.date ? -1 : 1) : (a.date < b.date ? 1 : -1)));
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, tab, area, asc, kind]);
  const breakCards = useMemo(() => breaks.filter((b) => breakTab(b) === tab && breakOk(b)).sort((a, b) => (a.work_date === b.work_date ? a.id - b.id : asc ? (a.work_date < b.work_date ? -1 : 1) : (a.work_date < b.work_date ? 1 : -1))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [breaks, tab, area, asc, kind]);
  const [partReject, setPartReject] = useState<{ id: number; part: "early" | "late" } | null>(null);
  const [brejecting, setBrejecting] = useState<number | null>(null);
  async function decideBreak(id: number, action: "approve" | "reject", note?: string) {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(apiUrl(`/api/admin/persona/break-skip-requests/${id}`), { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, note: note || undefined }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setMsg({ ok: false, text: j.error === "branch_forbidden" ? "ไม่มีสิทธิ์อนุมัติของสาขานี้" : j.error === "already_decided" ? "รายการนี้มีผู้พิจารณาไปแล้ว" : "ทำรายการไม่สำเร็จ" }); return; }
      setMsg({ ok: true, text: action === "approve" ? "อนุมัติการทำงานเวลาพักแล้ว" : "ไม่อนุมัติการทำงานเวลาพักแล้ว" });
      setBrejecting(null); setReason(""); onChanged();
    } finally { setBusy(false); }
  }

  const canApprove = (c: Card) => c.rows.every((r) => !r.over_quota || isExec);
  const flagged = rows.filter((r) => tabOf(r) === "pending" && (r.over_budget || r.over_quota || r.source === "self" || r.source === "retro" || r.is_backdated || r.staff_answer === "no"));
  const pendingRows = rows.filter((r) => tabOf(r) === "pending");
  const pendingCost = pendingRows.reduce((s, r) => s + (r.est_cost ?? 0), 0);
  const pendingCards = new Set(pendingRows.map((r) => (r.batch_id ? `b${r.batch_id}-${r.work_date}` : `s${r.id}`))).size;
  // OT already approved per week (Monday–Sunday of the work date), and the weeks the waiting requests fall in
  const approvedByWeek = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of rows) if (tabOf(r) === "approved") m.set(weekStart(r.work_date), (m.get(weekStart(r.work_date)) ?? 0) + (r.est_cost ?? 0));
    return m;
  }, [rows]);
  const env = summary.envelope;
  const pct = (n: number) => (env && env > 0 ? Math.min(100, Math.max(0, (n / env) * 100)) : 0);
  const after = summary.headroom;   // headroom already excludes the waiting requests

  async function decide(ids: number[], action: "approve" | "reject", why?: string, part?: "early" | "late") {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(apiUrl("/api/admin/persona/ot-requests/decide"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, action, reason: why ?? null, part }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setMsg({ ok: false, text: j.message ?? "ไม่สำเร็จ" }); return false; }
      const skip = (j.skipped ?? []).filter((s: { why: string }) => s.why === "exec_required").length;
      const posSkip = (j.skipped ?? []).filter((s: { why: string }) => s.why === "position_forbidden") as Array<{ message?: string }>;
      setMsg({ ok: j.changed > 0 || posSkip.length === 0, text: `${action === "approve" ? "อนุมัติ" : "ไม่อนุมัติ"}แล้ว ${j.changed} รายการ${skip ? ` · ข้าม ${skip} รายการที่เกินงบประมาณ (ต้องให้ผู้บริหารอนุมัติ)` : ""}${posSkip.length ? ` · ข้าม ${posSkip.length} รายการที่ตำแหน่งของคุณไม่มีสิทธิ์หรือเกินวงเงิน (${posSkip[0].message ?? "ต้องให้ตำแหน่งที่สูงกว่าพิจารณา"})` : ""}` });
      setPicked(new Set()); setRejecting(null); setReason(""); onChanged();
      return true;
    } finally { setBusy(false); }
  }
  const idsOf = (c: Card) => c.rows.filter(actionable).map((r) => r.id);
  const weeks = useMemo(() => {
    const m = new Map<string, { mon: string; approved: number; selected: number }>();
    for (const c of cards) {
      const mon = weekStart(c.date);
      const w = m.get(mon) ?? { mon, approved: approvedByWeek.get(mon) ?? 0, selected: 0 };
      if (picked.has(c.key)) w.selected += c.rows.filter(actionable).reduce((x, r) => x + (r.est_cost ?? 0), 0);
      m.set(mon, w);
    }
    return [...m.values()].sort((a, b) => (a.mon < b.mon ? -1 : 1));
  }, [cards, picked, approvedByWeek]);
  // When one person asked for BOTH (before and after the normal hours) the approver may decide each part on its own (owner 2026-12-28).
  const partControls = (r: OtRow, part: "early" | "late") => {
    if (!(hasEarly(r) && hasLate(r))) return null;
    const st = part === "early" ? r.early_status : r.status;
    if (st !== "pending") return <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${st === "approved" ? "bg-emerald-100 text-emerald-700" : "bg-rose-100 text-rose-600"}`}>{st === "approved" ? "อนุมัติแล้ว" : "ไม่อนุมัติ"}</span>;
    if (tab !== "pending" || (r.over_quota && !isExec)) return null;
    return (
      <span className="flex items-center gap-1">
        <button type="button" disabled={busy} className="rounded-full border border-rose-300 bg-white px-2.5 py-0.5 text-[11px] text-rose-600" onClick={() => { setPartReject({ id: r.id, part }); setReason(""); }}>ไม่อนุมัติส่วนนี้</button>
        <button type="button" disabled={busy} className="rounded-full bg-emerald-600 px-2.5 py-0.5 text-[11px] font-bold text-white disabled:opacity-50" onClick={() => decide([r.id], "approve", undefined, part)}>อนุมัติส่วนนี้</button>
      </span>
    );
  };
  const approvable = cards.filter((c) => tab === "pending" && canApprove(c));
  const toggle = (k: string) => setPicked((p) => { const n = new Set(p); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  return (
    <div className="space-y-3">
      <div>
        <h1 className="text-2xl font-bold text-slate-800">อนุมัติการทำงานล่วงเวลา</h1>
        <p className="text-sm text-slate-500">คำขอจากหัวหน้างานและพนักงาน — อนุมัติแล้วระบบคิดค่าล่วงเวลาถึงเวลาที่ขอเท่านั้น (ออกงานก่อนเวลาที่ขอ คิดตามเวลาจริง)</p>
      </div>

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Tile label="รออนุมัติ" value={`${pendingCards + breaks.filter((b) => b.status === "pending").length} คำขอ`} sub={`${pendingRows.length} คน · ประมาณ ${baht(pendingCost)} บาท`} />
        <Tile label="ต้องพิจารณาเป็นพิเศษ" value={`${flagged.length} รายการ`} sub="เกินงบประมาณ · ไม่มีรายชื่อ · ขอย้อนหลัง" tone={flagged.length ? "warn" : undefined} />
        <Tile label="อนุมัติแล้วเดือนนี้" value={`${baht(summary.approved)} บาท`} sub={env && env > 0 ? `ร้อยละ ${Math.round((summary.approved / env) * 100)} ของงบประมาณค่าล่วงเวลา` : "ยังไม่ได้ตั้งงบประมาณ"} />
        <Tile label="คงเหลือถ้าอนุมัติทั้งหมด" value={after == null ? "—" : `${baht(after)} บาท`} sub={after != null && after < 0 ? "เกินงบประมาณ" : "หลังรวมคำขอที่รออนุมัติ"} tone={after != null && after < 0 ? "bad" : undefined} />
      </div>
      {env != null && env > 0 && (
        <div className="space-y-1" aria-label="งบประมาณค่าล่วงเวลาของเดือน">
          <div className="flex h-3.5 overflow-hidden rounded-full border border-slate-200 bg-slate-100">
            <i className="block h-full bg-violet-600" style={{ width: `${pct(summary.approved)}%` }} />
            <i className="block h-full bg-violet-300" style={{ width: `${pct(summary.pending)}%` }} />
            {after != null && after < 0 && <i className="block h-full bg-rose-500" style={{ width: `${Math.min(30, pct(-after))}%` }} />}
          </div>
          <div className="flex flex-wrap justify-between gap-x-3 text-xs text-slate-500">
            <span>อนุมัติแล้ว <b className="text-slate-800">{baht(summary.approved)}</b></span>
            <span>รออนุมัติ <b className="text-slate-800">{baht(summary.pending)}</b></span>
            <span>งบประมาณค่าล่วงเวลาทั้งเดือน <b className="text-slate-800">{baht(env)}</b> บาท</span>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-full border border-slate-200 bg-white p-0.5 text-sm" role="tablist">
          {([["pending", "รออนุมัติ"], ["approved", "อนุมัติแล้ว"], ["rejected", "ไม่อนุมัติ"]] as Array<[Tab, string]>).map(([t, l]) => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => { setTab(t); setPicked(new Set()); setRejecting(null); }}
              className={`min-h-[40px] rounded-full px-3 font-medium ${tab === t ? "bg-violet-600 text-white" : "text-slate-600"}`}>{l} ({counts[t]})</button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="ประเภทการทำงานล่วงเวลา">
          {KINDS.map(([k, l]) => (
            <button key={k} type="button" aria-pressed={kind === k} onClick={() => { setKind(k); setPicked(new Set()); setRejecting(null); }}
              className={`min-h-[40px] rounded-full border px-3 text-sm font-medium ${kind === k ? "border-violet-600 bg-violet-50 text-violet-700" : "border-slate-200 bg-white text-slate-600"}`}>{l} ({kindCounts[k]})</button>
          ))}
        </div>
        {areas.length > 0 && (
          <select className="input !w-auto !py-1.5 text-sm" value={area} onChange={(e) => setArea(e.target.value)} aria-label="กรองตามพื้นที่ทำงาน">
            <option value="">ทุกพื้นที่</option>{areas.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
        )}
        <button type="button" onClick={() => setAsc(!asc)} className="btn-secondary min-h-[40px] px-3 text-sm">เรียงตามวันที่ {asc ? "เก่า → ใหม่" : "ใหม่ → เก่า"}</button>
      </div>

      {tab === "pending" && approvable.length > 0 && (
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-violet-200 bg-violet-50 px-3 py-2 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" className="h-5 w-5" checked={picked.size > 0 && approvable.every((c) => picked.has(c.key))}
            onChange={(e) => setPicked(e.target.checked ? new Set(approvable.map((c) => c.key)) : new Set())} /> เลือกทั้งหมด</label>
          <span className="text-slate-500">เลือกแล้ว {picked.size} คำขอ</span>
          <button type="button" disabled={busy || picked.size === 0} className="ml-auto min-h-[40px] rounded-full bg-emerald-600 px-4 font-bold text-white disabled:opacity-50"
            onClick={() => decide(cards.filter((c) => picked.has(c.key)).flatMap(idsOf), "approve")}>อนุมัติที่เลือก</button>
          <div className="basis-full space-y-0.5 border-t border-violet-200 pt-1.5 text-xs text-slate-600">
            {weeks.map((w) => (
              <div key={w.mon}>
                <div>สัปดาห์ {weekLabel(w.mon)}: อนุมัติแล้ว <b className="text-slate-800">{baht(w.approved)}</b> บาท</div>
                {w.selected > 0 && <div className="pl-3">ที่เลือกครั้งนี้ ประมาณ <b className="text-slate-800">{baht(w.selected)}</b> บาท · <b className="text-emerald-700">รวมหลังอนุมัติ {baht(w.approved + w.selected)} บาท</b></div>}
              </div>
            ))}
          </div>
        </div>
      )}
      {msg && <div className={`rounded-xl px-3 py-2 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{msg.text}</div>}

      {cards.length === 0 && breakCards.length === 0 && <div className="card text-sm text-slate-400">ไม่มีรายการ</div>}
      {breakCards.map((b) => (
        <div key={`k${b.id}`} className="card !p-3 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="min-w-0 flex-1">
              <div className="font-bold text-slate-800">{thShort(b.work_date)}</div>
              <div className="text-xs text-slate-500">{b.branch_name ?? ""}</div>
            </div>
            {tab === "pending" && brejecting !== b.id && (
              <div className="flex w-full items-center justify-end gap-1.5 sm:w-auto">
                <button type="button" disabled={busy} className="rounded-full border border-rose-300 px-3 py-1 text-xs text-rose-600 hover:bg-rose-50" onClick={() => { setBrejecting(b.id); setReason(""); }}>ไม่อนุมัติ</button>
                <button type="button" disabled={busy} className="rounded-full bg-emerald-600 px-3.5 py-1 text-xs font-bold text-white disabled:opacity-50" onClick={() => decideBreak(b.id, "approve")}>อนุมัติ</button>
              </div>
            )}
          </div>
          <div className="space-y-1.5 rounded-xl bg-slate-50 p-2.5 text-sm">
            <div className="font-semibold text-slate-800">{nameWithPrefix(b.title_prefix, b.display_name)}</div>
            <TimeBlock title="ขอทำงานเวลาพัก" tone="amber">
              <TimeLine k="เวลาพักตามตาราง" v={b.break_label ?? "—"} />
              <TimeLine k="ช่วงที่ขอทำงาน" v={b.from_time && b.until_time ? `${b.from_time} – ${b.until_time} น.` : "ตลอดช่วงพัก"} strong />
            </TimeBlock>
            <div className="flex flex-wrap items-center gap-1.5">{!!b.is_backdated && <Chip tone="amber">ขอย้อนหลัง</Chip>}</div>
            {b.reason && <p className="text-xs text-slate-700">เหตุผล: {b.reason}</p>}
            {tab === "rejected" && b.decision_note && <p className="text-xs font-medium text-rose-700">เหตุผลที่ไม่อนุมัติ: {b.decision_note}</p>}
          </div>
          {tab === "pending" && brejecting === b.id && (
            <div className="space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5">
              <label className="block text-xs font-medium text-rose-800">เหตุผลที่ไม่อนุมัติ (ถ้ามี)
                <textarea className="input mt-1 w-full" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
              <div className="flex justify-end gap-2">
                <button type="button" className="rounded-full border border-slate-300 px-3 py-1 text-xs" onClick={() => { setBrejecting(null); setReason(""); }}>ยกเลิก</button>
                <button type="button" disabled={busy} className="rounded-full bg-rose-600 px-3.5 py-1 text-xs font-bold text-white disabled:opacity-50" onClick={() => decideBreak(b.id, "reject", reason)}>ยืนยันไม่อนุมัติ</button>
              </div>
            </div>
          )}
        </div>
      ))}
      {cards.map((c) => {
        const cost = c.rows.reduce((x, r) => x + (r.est_cost ?? 0), 0);
        const rejectOpen = rejecting === c.key;
        return (
          <div key={c.key} className="card !p-3 space-y-1.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              {tab === "pending" && canApprove(c) && <input type="checkbox" className="h-6 w-6 shrink-0" checked={picked.has(c.key)} onChange={() => toggle(c.key)} aria-label="เลือกคำขอนี้" />}
              <div className="min-w-0 flex-1">
                <div className="font-bold text-slate-800">{thShort(c.date)}</div>
                <div className="text-xs text-slate-500">{[c.branch, c.area].filter(Boolean).join(" · ")}</div>
                {c.filedBy && <div className="text-[11px] text-slate-500">ผู้ขอ {c.filedBy}</div>}
              </div>
              <div className="flex w-full items-center justify-between gap-2 sm:w-auto sm:justify-end">
              <div className="text-xs tabular-nums text-slate-600">{c.rows.length > 1 ? `${c.rows.length} คน` : ""}{cost > 0 ? `${c.rows.length > 1 ? " · " : ""}ประมาณ ${baht(cost)} บาท` : ""}</div>
              {tab === "pending" && !rejectOpen && (
                <div className="flex items-center gap-1.5">
                  <button type="button" disabled={busy} className="rounded-full border border-rose-300 px-3 py-1 text-xs text-rose-600 hover:bg-rose-50" onClick={() => { setRejecting(c.key); setReason(""); }}>ไม่อนุมัติ</button>
                  {canApprove(c)
                    ? <button type="button" disabled={busy} className="rounded-full bg-emerald-600 px-3.5 py-1 text-xs font-bold text-white disabled:opacity-50" onClick={() => decide(idsOf(c), "approve")}>อนุมัติ</button>
                    : <span className="rounded-full bg-fuchsia-50 px-2.5 py-1 text-[11px] font-semibold text-fuchsia-700">รอผู้บริหารอนุมัติ</span>}
                </div>
              )}
              </div>
            </div>
            {c.batchReason && <p className="rounded-lg bg-rose-50 px-2.5 py-1 text-xs text-rose-800">การขอค่าล่วงเวลาเกินงบประมาณ — เหตุผล: {c.batchReason}</p>}
            <div className="space-y-1 border-t border-slate-100 pt-1.5">
              {c.rows.map((r) => (
                <div key={r.id} className="space-y-1.5 rounded-xl bg-slate-50 p-2.5 text-sm">
                  <div className="font-semibold text-slate-800">{nameWithPrefix(r.title_prefix, r.display_name)}</div>
                  {hasEarly(r) && (
                    <TimeBlock title="เข้าก่อนเวลาปกติ" tone="sky" aside={partControls(r, "early")}>
                      {r.sched_in && <TimeLine k="เวลาเข้างานตามตาราง" v={`${r.sched_in} น.`} />}
                      <TimeLine k="เข้างานก่อนเวลา" v={`${r.requested_from} น.`} strong />
                    </TimeBlock>
                  )}
                  {hasLate(r) && (
                    <TimeBlock title="ออกหลังเวลาปกติ" tone="violet" aside={partControls(r, "late")}>
                      {r.sched_out && <TimeLine k="เลิกงานตามตาราง" v={`${r.sched_out} น.`} />}
                      <TimeLine k="ขอทำงานถึง" v={`${r.requested_until} น.${r.req_minutes ? ` (${minutesLabel(r.req_minutes)})` : ""}`} />
                      <TimeLine k="ออกงานจริง" v={r.actual_out ? `${r.actual_out} น.` : "ยังไม่มีเวลาออกงานจริง"} strong={!!r.actual_out} muted={!r.actual_out} />
                    </TimeBlock>
                  )}
                  {partReject?.id === r.id && (
                    <div className="space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5">
                      <label className="block text-xs font-medium text-rose-800">เหตุผลที่ไม่อนุมัติส่วน{partReject.part === "early" ? "เข้าก่อนเวลาปกติ" : "ออกหลังเวลาปกติ"}
                        <textarea className="input mt-1 w-full" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
                      <div className="flex justify-end gap-2">
                        <button type="button" className="rounded-full border border-slate-300 px-3 py-1 text-xs" onClick={() => { setPartReject(null); setReason(""); }}>ยกเลิก</button>
                        <button type="button" disabled={busy || reason.trim().length < 3} className="rounded-full bg-rose-600 px-3.5 py-1 text-xs font-bold text-white disabled:opacity-50" onClick={async () => { if (await decide([r.id], "reject", reason, partReject.part)) setPartReject(null); }}>ยืนยันไม่อนุมัติ</button>
                      </div>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {r.source === "self" && <Chip tone="amber">ไม่มีรายชื่อขอทำงานล่วงเวลา</Chip>}
                    {(!!r.is_backdated || r.source === "retro") && <Chip tone="amber">ขอย้อนหลัง</Chip>}
                    {!!r.over_budget && <Chip tone="red">เกินงบประมาณ</Chip>}
                    {!!r.over_quota && <Chip tone="violet">ต้องให้ผู้บริหารอนุมัติ</Chip>}
                    {r.staff_answer === "yes" && <Chip tone="slate">พนักงานยืนยันว่าทำ</Chip>}
                    {r.staff_answer === "no" && <Chip tone="red">พนักงานแจ้งว่าไม่ได้ทำงานล่วงเวลา</Chip>}
                  </div>
                  {r.source === "self" && (r.self_reason || r.backdate_reason) && <p className="text-xs text-amber-800">เหตุผลที่ขอเอง: {r.self_reason || r.backdate_reason}</p>}
                  {!!r.is_backdated && r.source !== "self" && r.backdate_reason && <p className="text-xs text-amber-800">เหตุผลที่ขอย้อนหลัง: {r.backdate_reason}</p>}
                  {!!r.over_budget && r.over_budget_reason && !c.batchReason && <p className="text-xs text-rose-800">เหตุผลที่เกินงบประมาณ: {r.over_budget_reason}</p>}
                  {tab === "rejected" && r.note && <p className="text-xs font-medium text-rose-700">เหตุผลที่ไม่อนุมัติ: {r.note}{r.decided_by_name ? ` (โดย ${r.decided_by_name})` : ""}</p>}
                  {tab === "approved" && r.decided_by_name && <p className="text-[11px] text-slate-400">อนุมัติโดย {r.decided_by_name}</p>}
                </div>
              ))}
            </div>
            {tab === "pending" && rejectOpen && (
              <div className="space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5">
                <label className="block text-xs font-medium text-rose-800">เหตุผลที่ไม่อนุมัติ (หัวหน้างานและพนักงานจะเห็น)
                  <textarea className="input mt-1 w-full" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
                <div className="flex justify-end gap-2">
                  <button type="button" className="rounded-full border border-slate-300 px-3 py-1 text-xs" onClick={() => { setRejecting(null); setReason(""); }}>ยกเลิก</button>
                  <button type="button" disabled={busy || reason.trim().length < 3} className="rounded-full bg-rose-600 px-3.5 py-1 text-xs font-bold text-white disabled:opacity-50" onClick={() => decide(idsOf(c), "reject", reason)}>ยืนยันไม่อนุมัติ</button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// One part of a person's request (before the normal hours / after them), each as its own labelled block so the lines read one by one on a phone.
function TimeBlock({ title, tone, aside, children }: { title: string; tone: "sky" | "violet" | "amber"; aside?: React.ReactNode; children: React.ReactNode }) {
  const c = tone === "sky" ? "border-sky-200 bg-sky-50 text-sky-800" : tone === "amber" ? "border-amber-200 bg-amber-50 text-amber-800" : "border-violet-200 bg-violet-50 text-violet-800";
  return (
    <div className={`rounded-lg border px-2.5 py-1.5 ${c}`}>
      <div className="mb-0.5 flex flex-wrap items-center justify-between gap-2"><span className="text-[11px] font-bold">{title}</span>{aside}</div>
      <div className="space-y-0.5 text-slate-700">{children}</div>
    </div>
  );
}
function TimeLine({ k, v, strong, muted }: { k: string; v: string; strong?: boolean; muted?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-xs">
      <span className="text-slate-500">{k}</span>
      <span className={`text-right tabular-nums ${strong ? "font-bold text-slate-900" : muted ? "text-slate-400" : "text-slate-700"}`}>{v}</span>
    </div>
  );
}

function Tile({ label, value, sub, tone }: { label: string; value: string; sub: string; tone?: "warn" | "bad" }) {
  const c = tone === "bad" ? "border-rose-300 bg-rose-50" : tone === "warn" ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-white";
  return (
    <div className={`rounded-xl border p-3 ${c}`}>
      <div className="text-[11px] font-semibold text-slate-500">{label}</div>
      <div className="text-lg font-bold tabular-nums text-slate-800">{value}</div>
      <div className="text-[11px] leading-snug text-slate-500">{sub}</div>
    </div>
  );
}
