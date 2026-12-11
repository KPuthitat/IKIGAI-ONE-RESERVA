"use client";

import { useEffect, useState } from "react";
import { apiUrl } from "@/lib/url";
import type { StaffView } from "@/lib/learning";

export default function ReadClient({ view }: { view: StaffView }) {
  const { item, questions } = view;
  const [openedAt, setOpenedAt] = useState<string | null>(view.openedAt);
  const [doneAt, setDoneAt] = useState<string | null>(view.completedAt);
  const [left, setLeft] = useState<number>(0);
  const [answers, setAnswers] = useState<number[]>(questions.map(() => -1));
  const [confirmed, setConfirmed] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Countdown from the server's open time (a reload keeps it; the server re-checks the real clock on submit).
  useEffect(() => {
    if (!openedAt || doneAt) return;
    const tick = () => setLeft(Math.max(0, Math.ceil(view.minSeconds - (Date.now() - new Date(openedAt).getTime()) / 1000)));
    tick(); const h = setInterval(tick, 1000); return () => clearInterval(h);
  }, [openedAt, doneAt, view.minSeconds]);

  async function openArticle() {
    // Open the tab first (a click handler is the only time a popup is allowed), then record the start.
    const w = window.open("about:blank", "_blank");
    const r = await fetch(apiUrl(`/api/ascenda/learning/${item.id}/open`), { method: "POST" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { w?.close(); setMsg({ ok: false, text: j.message ?? "เปิดไม่สำเร็จ" }); return; }
    setOpenedAt(j.openedAt);
    if (w) w.location.href = j.url; else window.location.href = j.url;
  }
  async function submit() {
    setBusy(true); setMsg(null);
    const r = await fetch(apiUrl(`/api/ascenda/learning/${item.id}/complete`), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answers, confirmed }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (r.ok) { setDoneAt(j.completedAt); setMsg({ ok: true, text: `บันทึกเครดิตการอบรม ${item.minutes} นาทีแล้ว ขอบคุณครับ/ค่ะ` }); }
    else setMsg({ ok: false, text: j.message ?? "ไม่สำเร็จ" });
  }
  const mm = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  const ready = !!openedAt && left === 0 && confirmed && answers.every((a) => a >= 0);

  return (
    <div className="space-y-3">
      <div>
        <h1 className="text-xl font-bold text-slate-800">{item.title}</h1>
        <p className="text-sm text-slate-500">อ่านประมาณ {item.minutes} นาที{item.dueDate ? ` · ภายใน ${item.dueDate.split("-").reverse().join("/")}` : ""}</p>
        {item.note && <p className="text-sm text-slate-700 mt-2 whitespace-pre-wrap">{item.note}</p>}
      </div>
      {msg && <div className={`card text-sm ${msg.ok ? "text-emerald-700" : "text-red-600"}`}>{msg.text}</div>}

      {doneAt ? (
        <div className="card text-sm text-emerald-700">อ่านจบแล้วเมื่อ {new Date(doneAt).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "long", timeStyle: "short" })} · ได้เครดิตการอบรม {item.minutes} นาที</div>
      ) : item.status === "archived" ? (
        <div className="card text-sm text-slate-500">บทความนี้ปิดแล้ว</div>
      ) : (
        <>
          <div className="card space-y-2">
            <div className="font-semibold text-slate-800">1. เปิดอ่านบทความ</div>
            <button className="btn-primary" onClick={openArticle}>{openedAt ? "เปิดบทความอีกครั้ง" : "เปิดอ่านบทความ"}</button>
            {openedAt && <p className="text-sm text-slate-600">{left > 0 ? `อ่านต่อ… อีก ${mm} นาทีจึงจะรับเครดิตได้` : "ครบเวลาอ่านแล้ว"}</p>}
          </div>
          <div className={`card space-y-3 ${openedAt ? "" : "opacity-50 pointer-events-none"}`}>
            <div className="font-semibold text-slate-800">2. {questions.length ? "ตอบคำถามให้ถูกทุกข้อ" : "ยืนยัน"}</div>
            {questions.map((q, i) => (
              <div key={q.id} className="space-y-1">
                <div className="text-sm font-medium text-slate-700">{i + 1}. {q.question}</div>
                {q.choices.map((c, k) => (
                  <label key={k} className="flex items-start gap-2 text-sm"><input type="radio" className="mt-1" name={`q${q.id}`} checked={answers[i] === k} onChange={() => setAnswers((a) => a.map((x, z) => (z === i ? k : x)))} /> <span>{c}</span></label>
                ))}
              </div>
            ))}
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> <span>ฉันอ่านบทความนี้จบแล้ว</span></label>
            <button className="btn-primary" disabled={!ready || busy} onClick={submit}>{busy ? "กำลังบันทึก…" : "รับเครดิตการอบรม"}</button>
          </div>
        </>
      )}
    </div>
  );
}
