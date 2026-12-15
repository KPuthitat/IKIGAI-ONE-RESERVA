"use client";

import { useState } from "react";
import { apiUrl } from "@/lib/url";
import type { AnswerValue, Question } from "@/lib/surveys";

type Props = { surveyId: number; anonymous: boolean; closesOn: string | null; questions: Question[]; initial: Record<number, AnswerValue>; answered: boolean };

const choice = (on: boolean) => `flex min-h-[48px] w-full cursor-pointer items-center gap-3 rounded-2xl border px-4 py-2.5 text-left text-[15px] transition ${on ? "border-teal-500 bg-teal-50 font-semibold text-slate-900" : "border-slate-200 bg-white text-slate-700 hover:border-slate-300"}`;

export default function SurveyForm({ surveyId, anonymous, closesOn, questions, initial, answered }: Props) {
  const [ans, setAns] = useState<Record<number, AnswerValue | undefined>>(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(answered ? { ok: true, text: "ตอบแล้ว ท่านแก้คำตอบได้จนกว่าแบบสำรวจจะปิด" } : null);
  const set = (id: number, v: AnswerValue | undefined) => { setAns((a) => ({ ...a, [id]: v })); setMsg(null); };
  const missing = questions.some((q) => q.required && (ans[q.id] === undefined || ans[q.id] === "" || (Array.isArray(ans[q.id]) && (ans[q.id] as string[]).length === 0)));

  async function submit() {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(apiUrl(`/api/persona/surveys/${surveyId}`), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answers: ans }) });
      const j = await res.json().catch(() => ({}));
      setMsg(res.ok && j?.ok ? { ok: true, text: "บันทึกคำตอบแล้ว ขอบคุณครับ ท่านแก้คำตอบได้จนกว่าแบบสำรวจจะปิด" } : { ok: false, text: j?.message ?? "บันทึกไม่สำเร็จ กรุณาลองใหม่" });
    } catch { setMsg({ ok: false, text: "เชื่อมต่อไม่ได้ กรุณาลองใหม่" }); } finally { setBusy(false); }
  }

  return (
    <div className="space-y-5">
      <p className="text-[13px] text-slate-500">
        {anonymous ? "แบบสำรวจนี้ไม่แสดงชื่อผู้ตอบ ผู้ดูแลระบบเห็นเฉพาะผลรวม" : "ผู้ดูแลระบบเห็นว่าท่านตอบอะไร"}
        {closesOn ? ` · ตอบได้ถึงวันที่ ${closesOn.split("-").reverse().join("/")}` : ""}
      </p>
      {questions.map((q) => {
        const v = ans[q.id];
        return (
          <fieldset key={q.id} className="space-y-2">
            <legend className="mb-1 text-[15px] font-bold text-slate-800">{q.position}. {q.label}{!q.required && <span className="ml-1.5 text-xs font-normal text-slate-400">ไม่บังคับ</span>}</legend>
            {q.kind === "single" && q.options.map((o) => (
              <label key={o} className={choice(v === o)}>
                <input type="radio" name={`q${q.id}`} className="h-5 w-5 accent-teal-600" checked={v === o} onChange={() => set(q.id, o)} />
                <span>{o}</span>
              </label>
            ))}
            {q.kind === "multi" && q.options.map((o) => {
              const arr = Array.isArray(v) ? v : [];
              const on = arr.includes(o);
              return (
                <label key={o} className={choice(on)}>
                  <input type="checkbox" className="h-5 w-5 accent-teal-600" checked={on} onChange={() => set(q.id, on ? arr.filter((x) => x !== o) : [...arr, o])} />
                  <span>{o}</span>
                </label>
              );
            })}
            {q.kind === "count" && (
              <>
                <div className="flex flex-wrap gap-2">
                  {Array.from({ length: q.maxCount + 1 }, (_, n) => (
                    <button key={n} type="button" onClick={() => set(q.id, n)} aria-pressed={v === n}
                      className={`h-12 min-w-[48px] rounded-2xl border px-3 text-base font-semibold transition ${v === n ? "border-teal-600 bg-teal-600 text-white" : "border-slate-200 bg-white text-slate-700 hover:border-slate-300"}`}>{n}</button>
                  ))}
                </div>
                <p className="text-xs text-slate-400">เลือกจำนวนคน (0 = ไม่มี)</p>
              </>
            )}
            {q.kind === "text" && <textarea className="input w-full" rows={3} maxLength={500} value={typeof v === "string" ? v : ""} onChange={(e) => set(q.id, e.target.value)} placeholder="พิมพ์ความเห็นของท่าน" />}
          </fieldset>
        );
      })}
      {msg && <div role="status" className={`rounded-2xl px-4 py-3 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`}>{msg.text}</div>}
      <button type="button" onClick={submit} disabled={busy || missing} className="btn-primary min-h-[52px] w-full !rounded-2xl text-base font-semibold disabled:opacity-50 sm:w-auto sm:min-w-[240px] sm:px-8">
        {busy ? "กำลังบันทึก…" : answered || msg?.ok ? "บันทึกคำตอบใหม่" : "ส่งคำตอบ"}
      </button>
      {missing && <p className="text-xs text-slate-400">กรุณาตอบคำถามที่จำเป็นให้ครบก่อนส่ง</p>}
    </div>
  );
}
