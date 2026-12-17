"use client";

import { useCallback, useEffect, useState } from "react";
import { apiUrl } from "@/lib/url";
import EmptyState from "@/app/components/EmptyState";
import Mascot from "@/app/components/Mascot";
import AudiencePicker, { type Person } from "./AudiencePicker";
import type { AdminSurveyRow, QuestionKind, SurveyResults } from "@/lib/surveys";

type Draft = { kind: QuestionKind; label: string; optionsText: string; maxCount: number; required: boolean };
type Branch = { id: number; name: string };

const KINDS: Array<{ k: QuestionKind; label: string }> = [
  { k: "single", label: "เลือกข้อเดียว" }, { k: "multi", label: "เลือกได้หลายข้อ" }, { k: "count", label: "จำนวนคน" }, { k: "text", label: "พิมพ์ความเห็น" }
];
const blank = (): Draft => ({ kind: "single", label: "", optionsText: "", maxCount: 5, required: true });
const PARTY: Draft[] = [
  { kind: "single", label: "ท่านจะไปร่วมงานหรือไม่", optionsText: "ไปร่วมงาน\nไม่ไป\nยังไม่แน่ใจ", maxCount: 5, required: true },
  { kind: "count", label: "จำนวนผู้ร่วมงานทั้งหมด (รวมตัวท่านและผู้ที่พามา)", optionsText: "", maxCount: 5, required: false },
  { kind: "text", label: "ข้อเสนอแนะหรือสิ่งที่ต้องการแจ้ง", optionsText: "", maxCount: 5, required: false }
];
const field = "input w-full";
const lbl = "mb-1.5 block text-[13px] font-semibold text-slate-600";
const dmy = (d: string) => d.split("-").reverse().join("/");
type LineResult = { ok: boolean; skipped?: string; error?: string; groups?: number } | undefined;
/** What the admin is told about the LINE card. */
const lineNote = (l: LineResult): string => !l || l.skipped === "off" ? "" : l.ok ? ` ส่งการ์ดเข้ากลุ่ม LINE แล้ว ${l.groups ?? 1} กลุ่ม`
  : l.skipped === "no_group" ? " แต่ยังไม่ได้ส่งการ์ดเข้า LINE เพราะยังไม่ได้ตั้งกลุ่มพนักงาน (ตั้งที่หน้าตั้งค่าปลายทาง LINE รายการ “การ์ดแบบสำรวจพนักงาน”)"
  : " แต่ส่งการ์ดเข้า LINE ไม่สำเร็จ ลองกด “ส่งการ์ดเข้า LINE” อีกครั้งภายหลัง";

export default function Client() {
  const [rows, setRows] = useState<AdminSurveyRow[] | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [picked, setPicked] = useState<Set<number>>(new Set()); const [pickedTouched, setPickedTouched] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const [view, setView] = useState<number | null>(null);
  const [res, setRes] = useState<{ results: SurveyResults; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // the form
  const [title, setTitle] = useState(""); const [desc, setDesc] = useState(""); const [anon, setAnon] = useState(false);
  const [closesOn, setClosesOn] = useState("");
  const [editId, setEditId] = useState<number | null>(null); const [editDesc, setEditDesc] = useState(""); const [editClose, setEditClose] = useState("");
  const [qs, setQs] = useState<Draft[]>([blank()]); const [sendLine, setSendLine] = useState(true);

  const load = useCallback(async () => {
    const r = await fetch(apiUrl("/api/admin/persona/surveys"), { cache: "no-store" }); const j = await r.json().catch(() => ({}));
    if (j?.ok) { setRows(j.surveys); setBranches(j.branches); setPeople(j.people ?? []); } else setRows([]);
  }, []);
  useEffect(() => { load(); }, [load]);
  // everyone is picked until the admin changes the choice
  useEffect(() => { if (!pickedTouched) setPicked(new Set(people.map((p) => p.id))); }, [people, pickedTouched]);

  const openResults = useCallback(async (id: number) => {
    setView(id); setRes(null);
    const r = await fetch(apiUrl(`/api/admin/persona/surveys/${id}`), { cache: "no-store" }); const j = await r.json().catch(() => ({}));
    if (j?.ok) setRes({ results: j.results, text: j.text }); else setMsg({ ok: false, text: j?.message ?? "เปิดผลไม่สำเร็จ" });
  }, []);

  async function create() {
    if (people.length > 0 && picked.size === 0) { setMsg({ ok: false, text: "เลือกผู้รับแบบสำรวจอย่างน้อย 1 คน" }); return; }
    setBusy(true); setMsg(null);
    const body = {
      title, description: desc, anonymous: anon, send_line: sendLine, user_ids: picked.size < people.length ? Array.from(picked) : undefined, closes_on: closesOn || null,
      questions: qs.map((q) => ({ kind: q.kind, label: q.label, options: q.kind === "single" || q.kind === "multi" ? q.optionsText.split("\n").map((s) => s.trim()).filter(Boolean) : undefined, max_count: q.kind === "count" ? q.maxCount : undefined, required: q.required }))
    };
    const r = await fetch(apiUrl("/api/admin/persona/surveys"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({})); setBusy(false);
    if (r.ok && j?.ok) {
      setMsg({ ok: true, text: `สร้างแบบสำรวจแล้ว พนักงานเห็นที่แถบแจ้งเตือนและเมนูแบบสำรวจ${lineNote(j.line)}` });
      setCreating(false); setTitle(""); setDesc(""); setAnon(false); setClosesOn(""); setPickedTouched(false); setQs([blank()]); await load();
    } else setMsg({ ok: false, text: j?.message ?? "สร้างไม่สำเร็จ" });
  }
  async function saveDetails(id: number) {
    setBusy(true);
    const r = await fetch(apiUrl(`/api/admin/persona/surveys/${id}`), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "update_details", description: editDesc, closes_on: editClose || null }) });
    const j = await r.json().catch(() => ({})); setBusy(false);
    setMsg(r.ok ? { ok: true, text: "บันทึกรายละเอียดแล้ว กดส่งการ์ดเข้า LINE อีกครั้งหากต้องการแจ้งรายละเอียดใหม่ในกลุ่ม" } : { ok: false, text: j?.message ?? "บันทึกไม่สำเร็จ" });
    if (r.ok) { setEditId(null); await load(); }
  }
  async function act(id: number, action: "close" | "reopen" | "line_card" | "line_reminder" | "delete" | "make_anonymous") {
    const r = await fetch(apiUrl(`/api/admin/persona/surveys/${id}`), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
    const j = await r.json().catch(() => ({}));
    const done = action === "delete" ? "ลบแบบสำรวจแล้ว" : action === "make_anonymous" ? "เปลี่ยนเป็นแบบไม่แสดงชื่อผู้ตอบแล้ว" : action === "close" ? "ปิดรับคำตอบแล้ว" : action === "reopen" ? "เปิดรับคำตอบอีกครั้งแล้ว" : "ทำรายการแล้ว";
    setMsg(!r.ok ? { ok: false, text: j?.message ?? "ทำรายการไม่สำเร็จ" } : action.startsWith("line_") ? (j.line?.ok ? { ok: true, text: `ส่งเข้ากลุ่ม LINE แล้ว ${j.line.groups ?? 1} กลุ่ม` } : { ok: false, text: lineNote(j.line).trim() || "ส่งเข้า LINE ไม่สำเร็จ" }) : { ok: true, text: done });
    await load(); if (action === "delete") { if (view === id) setView(null); } else if (view === id) await openResults(id);
  }
  const upd = (i: number, p: Partial<Draft>) => setQs((a) => a.map((q, k) => (k === i ? { ...q, ...p } : q)));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Mascot pose="notes" size={64} className="flex-shrink-0" />
          <div>
            <h1 className="text-xl font-bold text-slate-800">แบบสำรวจ</h1>
            <p className="text-sm text-slate-500">ถามพนักงาน เช่น ใครไปร่วมงานเลี้ยงปีใหม่ แล้วดูสรุปผลได้ที่นี่</p>
          </div>
        </div>
        {!creating && <button type="button" className="btn-primary !rounded-2xl" onClick={() => { setCreating(true); setMsg(null); }}>สร้างแบบสำรวจ</button>}
      </div>

      {msg && <div role="status" className={`rounded-2xl px-4 py-3 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`}>{msg.text}</div>}

      {creating && (
        <section className="card space-y-5 !rounded-3xl">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-slate-800">แบบสำรวจใหม่</h2>
            <button type="button" className="btn-sm is-ghost" onClick={() => { setTitle("งานเลี้ยงปีใหม่"); setDesc("ขอทราบจำนวนผู้ร่วมงานเพื่อเตรียมสถานที่และอาหาร"); setQs(PARTY.map((q) => ({ ...q }))); }}>ใช้แบบฟอร์มงานเลี้ยง</button>
          </div>
          <div><label className={lbl} htmlFor="sv-title">ชื่อแบบสำรวจ</label><input id="sv-title" className={field} maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="เช่น งานเลี้ยงปีใหม่ 2570" /></div>
          <div><label className={lbl} htmlFor="sv-desc">รายละเอียด (ไม่บังคับ)</label><textarea id="sv-desc" className={field} rows={2} maxLength={1000} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="วัน เวลา สถานที่ หรือข้อความถึงพนักงาน" /></div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div><label className={lbl} htmlFor="sv-close">ตอบได้ถึงวันที่ (ไม่บังคับ)</label><input id="sv-close" type="date" className={field} value={closesOn} onChange={(e) => setClosesOn(e.target.value)} /></div>
          </div>
          <AudiencePicker people={people} branches={branches} value={picked} onChange={(n) => { setPickedTouched(true); setPicked(n); }} />

          <label className="flex min-h-[48px] cursor-pointer items-start gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3">
            <input type="checkbox" className="mt-0.5 h-5 w-5 accent-teal-600" checked={anon} onChange={(e) => setAnon(e.target.checked)} />
            <span className="text-sm"><b className="text-slate-800">ไม่แสดงชื่อผู้ตอบ</b><br /><span className="text-slate-500">ผู้ดูแลระบบเห็นเฉพาะผลรวม เหมาะกับเรื่องความพึงพอใจ ถ้าต้องรู้ว่าใครไปงานเลี้ยง อย่าเลือกข้อนี้</span></span>
          </label>

          <label className="flex min-h-[48px] cursor-pointer items-start gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3">
            <input type="checkbox" className="mt-0.5 h-5 w-5 accent-teal-600" checked={sendLine} onChange={(e) => setSendLine(e.target.checked)} />
            <span className="text-sm"><b className="text-slate-800">ส่งการ์ดเข้ากลุ่ม LINE พนักงาน</b><br /><span className="text-slate-500">นกฮูกโพสต์คำถามพร้อมปุ่มตอบ ถ้าข้อแรกเป็นแบบเลือกข้อเดียว พนักงานกดตอบในกลุ่มได้เลย ข้อที่เหลือตอบในระบบ</span></span>
          </label>

          <div className="space-y-3">
            <h3 className="text-[15px] font-bold text-slate-800">คำถาม</h3>
            {qs.map((q, i) => (
              <div key={i} className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50/60 p-4">
                <div className="flex items-center justify-between gap-2"><span className="text-sm font-bold text-slate-700">คำถามที่ {i + 1}</span>
                  {qs.length > 1 && <button type="button" className="btn-sm is-ghost" onClick={() => setQs((a) => a.filter((_, k) => k !== i))}>ลบคำถาม</button>}</div>
                <div className="grid gap-3 sm:grid-cols-[180px_1fr]">
                  <div><label className={lbl}>รูปแบบ</label><select className={field} value={q.kind} onChange={(e) => upd(i, { kind: e.target.value as QuestionKind })}>{KINDS.map((k) => <option key={k.k} value={k.k}>{k.label}</option>)}</select></div>
                  <div><label className={lbl}>คำถาม</label><input className={field} maxLength={200} value={q.label} onChange={(e) => upd(i, { label: e.target.value })} placeholder="เช่น ท่านจะไปร่วมงานหรือไม่" /></div>
                </div>
                {(q.kind === "single" || q.kind === "multi") && <div><label className={lbl}>ตัวเลือก (บรรทัดละ 1 ข้อ อย่างน้อย 2 ข้อ)</label><textarea className={field} rows={4} value={q.optionsText} onChange={(e) => upd(i, { optionsText: e.target.value })} placeholder={"ไปร่วมงาน\nไม่ไป\nยังไม่แน่ใจ"} /></div>}
                {q.kind === "count" && <div><label className={lbl}>ตอบได้สูงสุดกี่คน</label><input type="number" min={1} max={20} className={`${field} sm:max-w-[160px]`} value={q.maxCount} onChange={(e) => upd(i, { maxCount: Math.min(20, Math.max(1, Number(e.target.value) || 1)) })} /></div>}
                <label className="flex min-h-[44px] cursor-pointer items-center gap-3 text-sm text-slate-700"><input type="checkbox" className="h-5 w-5 accent-teal-600" checked={q.required} onChange={(e) => upd(i, { required: e.target.checked })} />ต้องตอบข้อนี้</label>
              </div>
            ))}
            {qs.length < 12 && <button type="button" className="btn-secondary !rounded-2xl" onClick={() => setQs((a) => [...a, blank()])}>เพิ่มคำถาม</button>}
          </div>

          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary min-h-[48px] !rounded-2xl sm:min-w-[200px]" disabled={busy} onClick={create}>{busy ? "กำลังสร้าง…" : "สร้างและเปิดรับคำตอบ"}</button>
            <button type="button" className="btn-secondary min-h-[48px] !rounded-2xl" onClick={() => setCreating(false)}>ยกเลิก</button>
          </div>
        </section>
      )}

      {rows && rows.length === 0 && !creating && <EmptyState>ยังไม่มีแบบสำรวจ กด “สร้างแบบสำรวจ” เพื่อเริ่ม</EmptyState>}
      {rows?.map((s) => (
        <section key={s.id} className="card space-y-3 !rounded-3xl">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-lg font-bold text-slate-800">{s.title}</h2>
              <p className="text-xs text-slate-500">{s.custom ? `เฉพาะผู้ที่เลือก ${s.audience} คน` : s.branchName ? `เฉพาะสาขา ${s.branchName}` : "พนักงานทุกสาขา"} · {s.questionCount} คำถาม{s.anonymous ? " · ไม่แสดงชื่อผู้ตอบ" : ""}{s.closesOn ? ` · ตอบได้ถึง ${dmy(s.closesOn)}` : ""}</p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">{s.anonymous && <span className="pill pill-violet">เป็นความลับ</span>}{s.open ? <span className="pill pill-emerald">เปิดรับคำตอบ</span> : <span className="pill pill-slate">ปิดแล้ว</span>}</div>
          </div>
          {editId === s.id ? (
            <div className="space-y-3 rounded-2xl border border-teal-200 bg-teal-50/40 p-4">
              <div><label className={lbl} htmlFor={`ed-${s.id}`}>รายละเอียด</label><textarea id={`ed-${s.id}`} className={field} rows={5} maxLength={1000} value={editDesc} onChange={(e) => setEditDesc(e.target.value)} placeholder="วัน เวลา สถานที่ ค่าใช้จ่าย การแต่งกาย หรือข้อมูลที่ผู้ตอบควรทราบ" /><p className="mt-1 text-xs text-slate-400">{editDesc.length}/1000 ตัวอักษร พนักงานเห็นรายละเอียดนี้ในหน้าแบบสำรวจและในการ์ด LINE</p></div>
              <div className="max-w-xs"><label className={lbl} htmlFor={`ec-${s.id}`}>ตอบได้ถึงวันที่ (ไม่บังคับ)</label><input id={`ec-${s.id}`} type="date" className={field} value={editClose} onChange={(e) => setEditClose(e.target.value)} /></div>
              <div className="flex gap-2"><button type="button" className="btn-primary" disabled={busy} onClick={() => saveDetails(s.id)}>บันทึกรายละเอียด</button><button type="button" className="btn-secondary" onClick={() => setEditId(null)}>ยกเลิก</button></div>
            </div>
          ) : s.description ? (
            <p className="whitespace-pre-line rounded-2xl bg-slate-50 px-4 py-3 text-sm leading-relaxed text-slate-700">{s.description}</p>
          ) : (
            <p className="rounded-2xl border border-dashed border-slate-200 px-4 py-3 text-sm text-slate-400">ยังไม่มีรายละเอียด กด “แก้ไขรายละเอียด” เพื่อใส่วัน เวลา สถานที่</p>
          )}
          <div className="flex items-center gap-3 rounded-2xl bg-slate-50 px-4 py-3">
            <div className="h-3 flex-1 overflow-hidden rounded-full bg-white ring-1 ring-slate-200"><div className="h-full rounded-full bg-teal-500" style={{ width: `${s.audience ? Math.min(100, Math.round((s.responded / s.audience) * 100)) : 0}%` }} /></div>
            <span className="whitespace-nowrap text-sm font-semibold text-slate-700">ตอบแล้ว {s.responded}/{s.audience} คน <span className="text-slate-400">({s.audience ? Math.round((s.responded / s.audience) * 100) : 0}%)</span></span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-sm is-brand" onClick={() => (view === s.id ? setView(null) : openResults(s.id))}>{view === s.id ? "ซ่อนผล" : "ดูผล"}</button>
            {s.open ? <button type="button" className="btn-sm" onClick={() => act(s.id, "close")}>ปิดรับคำตอบ</button> : <button type="button" className="btn-sm" onClick={() => act(s.id, "reopen")}>เปิดรับอีกครั้ง</button>}
            {s.open && <button type="button" className="btn-sm" onClick={() => act(s.id, "line_card")}>ส่งการ์ดเข้า LINE</button>}
            {s.open && s.responded < s.audience && <button type="button" className="btn-sm" onClick={() => act(s.id, "line_reminder")}>เตือนทาง LINE</button>}
            <button type="button" className="btn-sm" onClick={() => { setEditId(s.id); setEditDesc(s.description ?? ""); setEditClose(s.closesOn ?? ""); }}>แก้ไขรายละเอียด</button>
            {!s.anonymous && <button type="button" className="btn-sm" onClick={() => { if (window.confirm(`เปลี่ยน “${s.title}” เป็นแบบไม่แสดงชื่อผู้ตอบ?\nหลังเปลี่ยน จะไม่เห็นว่าใครตอบอะไร และไม่เห็นรายชื่อผู้ที่ยังไม่ตอบ\nการ์ดในกลุ่ม LINE จะไม่ระบุชื่อผู้ตอบอีก\nเปลี่ยนกลับเป็นแบบแสดงชื่อไม่ได้`)) act(s.id, "make_anonymous"); }}>ทำให้เป็นความลับ</button>}
            <span className="ml-auto" />
            <button type="button" className="btn-sm is-ghost !text-rose-600" onClick={() => { if (window.confirm(`ลบแบบสำรวจ “${s.title}” ถาวร?\nคำตอบที่มีอยู่ ${s.responded} คน จะหายทั้งหมดและกู้คืนไม่ได้\nการ์ดที่ส่งไปใน LINE แล้วจะยังอยู่ แต่กดตอบไม่ได้`)) act(s.id, "delete"); }}>ลบ</button>
          </div>
          {view === s.id && (res ? <Results r={res.results} text={res.text} /> : <p className="text-sm text-slate-400">กำลังโหลด…</p>)}
        </section>
      ))}
    </div>
  );
}

function Results({ r, text }: { r: SurveyResults; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-5 border-t border-slate-100 pt-4">
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-2xl bg-teal-50 px-4 py-3"><div className="text-3xl font-bold text-teal-700">{r.responded}</div><div className="text-xs text-teal-800">ตอบแล้ว</div></div>
        <div className="rounded-2xl bg-amber-50 px-4 py-3"><div className="text-3xl font-bold text-amber-700">{Math.max(0, r.audience - r.responded)}</div><div className="text-xs text-amber-800">ยังไม่ตอบ</div></div>
      </div>
      {r.questions.map((q) => (
        <div key={q.question.id} className="space-y-2.5 rounded-2xl border border-slate-100 p-4">
          <h3 className="text-[15px] font-bold text-slate-800">{q.question.position}. {q.question.label} <span className="text-xs font-normal text-slate-400">({q.answered} คนตอบ)</span></h3>
          {(q.kind === "single" || q.kind === "multi") && q.options.map((o) => (
            <div key={o.option} className="space-y-1">
              <div className="flex items-center justify-between gap-3 text-sm"><span className="text-slate-700">{o.option}</span><b className="text-slate-800">{o.count} คน</b></div>
              <div className="h-2.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-teal-500" style={{ width: `${q.answered ? Math.round((o.count / q.answered) * 100) : 0}%` }} /></div>
              {o.names.length > 0 && <details className="text-xs text-slate-500"><summary className="cursor-pointer select-none py-1">ดูรายชื่อ</summary><div className="flex flex-wrap gap-1.5 pb-1">{o.names.map((n, i) => <span key={i} className="pill pill-slate">{n}</span>)}</div></details>}
            </div>
          ))}
          {q.kind === "count" && (
            <>
              <p className="text-sm text-slate-700">รวมทั้งหมด <b className="text-lg text-slate-900">{q.totalPeople}</b> คน</p>
              <div className="flex flex-wrap gap-2">{q.spread.map((x) => <span key={x.value} className="pill pill-slate">{x.value} คน × {x.count}</span>)}</div>
              {q.names.length > 0 && <details className="text-xs text-slate-500"><summary className="cursor-pointer select-none py-1">ดูรายชื่อ</summary><div className="flex flex-wrap gap-1.5 pb-1">{q.names.map((n, i) => <span key={i} className="pill pill-slate">{`${n.name} (${n.value})`}</span>)}</div></details>}
            </>
          )}
          {q.kind === "text" && (q.items.length === 0 ? <p className="text-sm text-slate-400">ยังไม่มีความเห็น</p> : <ul className="space-y-2">{q.items.map((it, i) => <li key={i} className="rounded-2xl bg-slate-50 px-4 py-2.5 text-sm text-slate-700">{it.text}{it.name && <span className="mt-0.5 block text-xs text-slate-400">{it.name}</span>}</li>)}</ul>)}
        </div>
      ))}
      {r.notResponded.length > 0 && <details className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900"><summary className="cursor-pointer select-none font-semibold">ยังไม่ตอบ {r.notResponded.length} คน</summary><div className="mt-2 flex flex-wrap gap-1.5">{r.notResponded.map((n, i) => <span key={i} className="pill pill-amber">{n}</span>)}</div></details>}
      <button type="button" className="btn-secondary !rounded-2xl" onClick={async () => { try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* clipboard blocked */ } }}>{copied ? "คัดลอกแล้ว" : "คัดลอกสรุปผล (วางใน LINE)"}</button>
    </div>
  );
}
