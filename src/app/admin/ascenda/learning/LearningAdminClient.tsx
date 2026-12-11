"use client";

import { useCallback, useEffect, useState } from "react";
import { apiUrl } from "@/lib/url";
import StaffPicker, { type PickerStaff, type PickerBranch } from "@/app/components/StaffPicker";

type Item = { id: number; title: string; url: string; minutes: number; dueDate: string | null; status: "active" | "archived"; createdAt: string; total: number; done: number };
type Credit = { userId: number; name: string; items: number; minutes: number };
type Progress = { userId: number; name: string; openedAt: string | null; completedAt: string | null; attempts: number };
type Q = { question: string; choices: string[]; correct: number };
const EMPTY_Q = (): Q => ({ question: "", choices: ["", "", ""], correct: 0 });
const THAI_MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const monthLabel = (ym: string) => { const [y, m] = ym.split("-").map(Number); return `${THAI_MONTHS[m - 1]} ${y + 543}`; };
const shiftMonth = (ym: string, d: number) => { const [y, m] = ym.split("-").map(Number); const x = new Date(Date.UTC(y, m - 1 + d, 1)); return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, "0")}`; };
const hm = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} ชม. ${min % 60} นาที` : `${min} นาที`);

export default function LearningAdminClient() {
  const [ym, setYm] = useState<string>("");
  const [items, setItems] = useState<Item[]>([]);
  const [credits, setCredits] = useState<Credit[]>([]);
  const [staff, setStaff] = useState<PickerStaff[]>([]);
  const [branches, setBranches] = useState<PickerBranch[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [progress, setProgress] = useState<Progress[]>([]);

  const load = useCallback(async (m?: string) => {
    const r = await fetch(apiUrl(`/api/admin/ascenda/learning${m ? `?ym=${m}` : ""}`), { cache: "no-store" });
    if (!r.ok) return;
    const j = await r.json();
    setYm(j.ym); setItems(j.items); setCredits(j.credits); setStaff(j.staff ?? []); setBranches(j.branches ?? []);
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function toggle(id: number) {
    if (open === id) { setOpen(null); return; }
    const r = await fetch(apiUrl(`/api/admin/ascenda/learning/${id}`), { cache: "no-store" });
    if (r.ok) { setProgress((await r.json()).progress); setOpen(id); }
  }
  async function act(id: number, action: "remind" | "archive") {
    if (action === "archive" && !confirm("ปิดบทความนี้? คนที่อ่านจบแล้วยังคงได้เครดิต แต่คนที่ยังไม่อ่านจะรับเครดิตไม่ได้อีก")) return;
    const r = await fetch(apiUrl(`/api/admin/ascenda/learning/${id}`), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? { ok: true, text: action === "remind" ? `ส่งเตือนทาง LINE แล้ว ${j.pushed}/${j.total} คน` : "ปิดบทความแล้ว" } : { ok: false, text: j.message ?? "ไม่สำเร็จ" });
    await load(ym);
  }

  return (
    <div className="space-y-4">
      {msg && <div className={`card text-sm ${msg.ok ? "text-emerald-700" : "text-red-600"}`}>{msg.text}</div>}

      <section className="card space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="font-bold text-slate-800">บทความที่ส่งไปแล้ว</h2>
          <button className="btn-primary" onClick={() => setCreating((v) => !v)}>{creating ? "ปิดฟอร์ม" : "+ ส่งบทความใหม่"}</button>
        </div>
        {creating && <Create staff={staff} branches={branches} onDone={(t) => { setMsg({ ok: true, text: t }); setCreating(false); void load(ym); }} onError={(t) => setMsg({ ok: false, text: t })} />}
        {items.length === 0 ? <p className="text-sm text-slate-500">ยังไม่มีบทความ</p> : (
          <ul className="divide-y divide-slate-100">
            {items.map((it) => (
              <li key={it.id} className="py-3">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <button className="text-left min-w-0" onClick={() => toggle(it.id)}>
                    <div className="font-semibold text-slate-800">{it.title} {it.status === "archived" && <span className="tag tag-mute ml-1">ปิดแล้ว</span>}</div>
                    <div className="text-xs text-slate-500 break-all">{it.url}</div>
                    <div className="text-xs text-slate-500 mt-0.5">อ่านประมาณ {it.minutes} นาที{it.dueDate ? ` · กำหนด ${it.dueDate.split("-").reverse().join("/")}` : ""}</div>
                  </button>
                  <div className="text-right shrink-0">
                    <div className={`text-sm font-bold ${it.done === it.total ? "text-emerald-700" : "text-slate-700"}`}>{it.done}/{it.total} คนอ่านจบ</div>
                    {it.status === "active" && (
                      <div className="mt-1 flex gap-2 justify-end">
                        {it.done < it.total && <button className="btn-secondary" onClick={() => act(it.id, "remind")}>เตือนคนที่ยังไม่อ่าน</button>}
                        <button className="btn-secondary" onClick={() => act(it.id, "archive")}>ปิดบทความ</button>
                      </div>
                    )}
                  </div>
                </div>
                {open === it.id && (
                  <div className="mt-2 rounded-lg bg-slate-50 p-3 text-sm">
                    {progress.map((p) => (
                      <div key={p.userId} className="flex justify-between gap-3 py-0.5">
                        <span className="text-slate-700">{p.name}</span>
                        <span className={p.completedAt ? "text-emerald-700" : p.openedAt ? "text-amber-700" : "text-slate-400"}>
                          {p.completedAt ? `อ่านจบ ${new Date(p.completedAt).toLocaleDateString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short" })}` : p.openedAt ? "เปิดแล้ว ยังไม่จบ" : "ยังไม่เปิด"}{p.attempts > 1 ? ` · ตอบ ${p.attempts} ครั้ง` : ""}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="font-bold text-slate-800">เครดิตการฝึกอบรมภายใน · {ym ? monthLabel(ym) : ""}</h2>
          <div className="flex gap-2">
            <button className="btn-secondary" onClick={() => ym && load(shiftMonth(ym, -1))}>← เดือนก่อน</button>
            <button className="btn-secondary" onClick={() => ym && load(shiftMonth(ym, 1))}>เดือนถัดไป →</button>
          </div>
        </div>
        {credits.length === 0 ? <p className="text-sm text-slate-500">เดือนนี้ยังไม่มีใครอ่านจบ</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[360px]">
              <thead><tr className="text-left text-slate-500"><th className="py-1">พนักงาน</th><th className="py-1 text-right">จำนวนเรื่อง</th><th className="py-1 text-right">ชั่วโมงอบรม</th></tr></thead>
              <tbody>{credits.map((c) => <tr key={c.userId} className="border-t border-slate-100"><td className="py-1.5">{c.name}</td><td className="py-1.5 text-right whitespace-nowrap">{c.items} เรื่อง</td><td className="py-1.5 text-right whitespace-nowrap">{hm(c.minutes)}</td></tr>)}</tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function Create({ staff, branches, onDone, onError }: { staff: PickerStaff[]; branches: PickerBranch[]; onDone: (t: string) => void; onError: (t: string) => void }) {
  const [title, setTitle] = useState(""); const [url, setUrl] = useState(""); const [note, setNote] = useState("");
  const [minutes, setMinutes] = useState(5); const [due, setDue] = useState("");
  const [qs, setQs] = useState<Q[]>([EMPTY_Q()]);
  const [picked, setPicked] = useState<Set<number>>(new Set(staff.map((s) => s.id)));
  const [notify, setNotify] = useState(true); const [busy, setBusy] = useState(false);
  const setQ = (i: number, f: (q: Q) => Q) => setQs((a) => a.map((q, k) => (k === i ? f(q) : q)));

  async function submit() {
    setBusy(true);
    const r = await fetch(apiUrl("/api/admin/ascenda/learning"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      title, url, note, minutes, due_date: due || null, notify, recipient_ids: [...picked],
      questions: qs.map((q) => ({ question: q.question, choices: q.choices.filter((c) => c.trim()), correct: q.correct })).filter((q) => q.question.trim() || q.choices.length)
    }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (r.ok) onDone(notify ? `ส่งแล้ว — LINE ถึง ${j.pushed}/${j.total} คน (คนที่ไม่มี LINE เห็นในหน้า ASCENDA ของตัวเอง)` : "บันทึกแล้ว (ไม่ได้ส่ง LINE)");
    else onError(j.message ?? "ไม่สำเร็จ ตรวจข้อมูลอีกครั้ง");
  }
  return (
    <div className="rounded-xl border border-slate-200 p-3 space-y-3">
      <label className="block text-sm">ชื่อเรื่อง<input className="input mt-1" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="เช่น การจัดการข้อร้องเรียนด้วยโมเดล HEAT" /></label>
      <label className="block text-sm">ลิงก์บทความ<input className="input mt-1" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" inputMode="url" /></label>
      <label className="block text-sm">หมายเหตุถึงพนักงาน (ไม่บังคับ)<textarea className="input mt-1" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="เช่น อ่านแล้วลองนึกถึงเคสลูกค้าที่ผ่านมา" /></label>
      <div className="grid grid-cols-2 gap-3">
        <label className="block text-sm">เวลาอ่าน (นาที) = เครดิตที่ได้<input type="number" min={1} max={120} className="input mt-1" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} /></label>
        <label className="block text-sm">กำหนดอ่านให้จบ (ไม่บังคับ)<input type="date" className="input mt-1" value={due} onChange={(e) => setDue(e.target.value)} /></label>
      </div>
      <p className="text-xs text-slate-500">ระบบนับเวลาจริงฝั่งเซิร์ฟเวอร์ตั้งแต่กดเปิดบทความ ต้องรออย่างน้อย 60% ของเวลาอ่าน (ขั้นต่ำ 30 วินาที) จึงจะรับเครดิตได้ — {Math.max(30, Math.round(minutes * 60 * 0.6))} วินาทีสำหรับเรื่องนี้</p>

      <div className="space-y-3">
        <div className="text-sm font-semibold text-slate-700">คำถามหลังอ่าน (ไม่เกิน 3 ข้อ ต้องตอบถูกทุกข้อ ตอบใหม่ได้ไม่จำกัด)</div>
        {qs.map((q, i) => (
          <div key={i} className="rounded-lg bg-slate-50 p-2.5 space-y-1.5">
            <input className="input" value={q.question} onChange={(e) => setQ(i, (x) => ({ ...x, question: e.target.value }))} placeholder={`คำถามข้อ ${i + 1}`} />
            {q.choices.map((c, k) => (
              <div key={k} className="flex items-center gap-2">
                <input type="radio" name={`q${i}`} checked={q.correct === k} onChange={() => setQ(i, (x) => ({ ...x, correct: k }))} aria-label="คำตอบที่ถูก" />
                <input className="input" value={c} onChange={(e) => setQ(i, (x) => ({ ...x, choices: x.choices.map((y, z) => (z === k ? e.target.value : y)) }))} placeholder={`ตัวเลือก ${k + 1}`} />
              </div>
            ))}
            <div className="flex gap-3 text-xs">
              {q.choices.length < 4 && <button type="button" className="text-brand" onClick={() => setQ(i, (x) => ({ ...x, choices: [...x.choices, ""] }))}>+ เพิ่มตัวเลือก</button>}
              <button type="button" className="text-red-600" onClick={() => setQs((a) => a.filter((_, k) => k !== i))}>ลบข้อนี้</button>
              <span className="text-slate-400">จุดกลมที่เลือก = คำตอบที่ถูก</span>
            </div>
          </div>
        ))}
        {qs.length < 3 && <button type="button" className="btn-secondary" onClick={() => setQs((a) => [...a, EMPTY_Q()])}>+ เพิ่มคำถาม</button>}
      </div>

      <StaffPicker label="เลือกผู้รับ" staff={staff} branches={branches} value={picked} onChange={setPicked} />
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> แจ้งเตือนทาง LINE ทันที</label>
      <button className="btn-primary" disabled={busy || picked.size === 0} onClick={submit}>{busy ? "กำลังส่ง…" : `ส่งให้ ${picked.size} คน`}</button>
    </div>
  );
}
