"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import ActionBar from "@/app/components/ActionBar";
import Mascot from "@/app/components/Mascot";
import { otTiming, type OtKind } from "@/lib/ot-timing";

export type DayInfo = { date: string; shiftStart: string | null; shiftEnd: string | null; breakStart: string | null; breakEnd: string | null; closedMessage?: string | null };
export type MyRow = { key: string; date: string; kind: OtKind; detail: string; status: string; backdated: boolean; reason: string | null; cost: number | null; rejectReason?: string | null };

const STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: "รออนุมัติ", cls: "tag-warn" },
  approved: { label: "อนุมัติแล้ว", cls: "tag-ok" },
  rejected: { label: "ไม่อนุมัติ", cls: "tag-bad" }
};
const KIND: Record<OtKind, { label: string; hint: string }> = {
  before: { label: "ก่อนเข้างาน", hint: "มาก่อนเวลาเข้ากะ" },
  after: { label: "หลังเลิกงาน", hint: "อยู่เกินเวลาเลิกกะ" },
  break: { label: "ช่วงพัก", hint: "ไม่พัก ทำงานต่อ" }
};
const WEEK = ["อา.", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส."];
const dateLabel = (d: string, today: string) => {
  const w = WEEK[new Date(`${d}T00:00:00Z`).getUTCDay()];
  const yest = new Date(new Date(`${today}T00:00:00Z`).getTime() - 86400_000).toISOString().slice(0, 10);
  const rel = d === today ? "วันนี้" : d === yest ? "เมื่อวาน" : "";
  return `${w} ${d.slice(8)}/${d.slice(5, 7)}${rel ? ` · ${rel}` : ""}`;
};

export default function OtRequestClient({ days, mine, today, hasActiveBranch }: { days: DayInfo[]; mine: MyRow[]; today: string; hasActiveBranch: boolean }) {
  const router = useRouter();
  const [kind, setKind] = useState<OtKind>("after");
  const [date, setDate] = useState(today);
  const [from, setFrom] = useState("");
  const [until, setUntil] = useState("");
  const [bFrom, setBFrom] = useState("");
  const [bUntil, setBUntil] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const info = useMemo(() => days.find((d) => d.date === date) ?? null, [days, date]);
  const nowMin = (() => { const b = new Date(Date.now() + 7 * 3600_000); return b.getUTCHours() * 60 + b.getUTCMinutes(); })();
  const timing = otTiming({ kind, workDate: date, todayBkk: today, nowMinutes: nowMin, from: from || null, until: until || null, shiftStart: info?.shiftStart ?? null, breakStart: info?.breakStart ?? null });
  const backdated = timing === "backdated";
  const rangeBad = kind === "break" && (!!bFrom !== !!bUntil || (!!bFrom && !!bUntil && (bUntil <= bFrom || (!!info?.breakStart && bFrom < info.breakStart) || (!!info?.breakEnd && bUntil > info.breakEnd))));
  const timeOk = kind === "break" ? !rangeBad : (kind === "before" ? !!from : !!until);
  const reasonOk = !backdated || reason.trim().length >= 5;
  // The system rations OT (owner 2026-12-11): how many people it releases for the picked day, and how many places are left.
  const [rel, setRel] = useState<{ state: "open" | "full" | "cut" | "none"; slots: number | null; taken: number; left: number | null; monthHeadroom?: number | null } | null>(null);
  useEffect(() => {
    let alive = true; setRel(null);
    if (!hasActiveBranch) return;
    void (async () => {
      try {
        const r = await fetch(apiUrl(`/api/persona/ot-requests/release?date=${date}`), { cache: "no-store" });
        const j = r.ok ? await r.json() : null;
        if (alive) setRel(j?.release ?? null);
      } catch { /* a courtesy panel — the form works without it */ }
    })();
    return () => { alive = false; };
  }, [date, hasActiveBranch, msg?.ok]);
  const closed = info?.closedMessage ?? null;   // past the pay cycle: the company does not pay retroactively (owner 2026-12-11)
  const canSubmit = hasActiveBranch && timeOk && reasonOk && !busy && !closed;

  async function submit() {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(apiUrl("/api/persona/ot-requests/file"), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, work_date: date, from: (kind === "break" ? bFrom : from) || null, until: (kind === "break" ? bUntil : until) || null, reason: reason.trim() || null })
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok) {
        setMsg({ ok: true, text: `ส่งคำขอ${j.timing === "backdated" ? "ย้อนหลัง" : "ล่วงหน้า"}แล้ว รอหัวหน้าอนุมัติ${j.overQuota ? " (เกินโควตา ค่าล่วงเวลา — ต้องให้ผู้บริหารอนุมัติ)" : j.overBudget ? " (ประมาณการเกินงบ ค่าล่วงเวลา — หัวหน้าจะเห็นเครื่องหมายเตือน)" : ""}` });
        setReason(""); router.refresh();
      } else setMsg({ ok: false, text: j.message ?? "ส่งคำขอไม่สำเร็จ ลองใหม่อีกครั้ง" });
    } catch { setMsg({ ok: false, text: "เชื่อมต่อไม่ได้ ลองใหม่อีกครั้ง" }); }
    finally { setBusy(false); }
  }

  return (
    <div className="space-y-4">
      <div className="card space-y-3">
        {!hasActiveBranch ? <p className="text-sm text-slate-500">ยังไม่ได้เลือกสาขา — กรุณาลงเวลาเข้างานก่อน</p> : (<>
          <div>
            <label className="label">ประเภท</label>
            <div className="grid grid-cols-3 gap-2">
              {(Object.keys(KIND) as OtKind[]).map((k) => (
                <button key={k} type="button" onClick={() => { setKind(k); setMsg(null); }}
                  className={`rounded-xl border px-2 py-2 text-center text-sm font-semibold ${kind === k ? "border-brand bg-brand/10 text-brand" : "border-slate-200 text-slate-600"}`}>
                  {KIND[k].label}<span className="block text-[10px] font-normal opacity-70">{KIND[k].hint}</span>
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="label">วันที่ทำงาน</label>
            <select className="input" value={date} onChange={(e) => setDate(e.target.value)} disabled={busy}>
              {days.map((d) => <option key={d.date} value={d.date}>{dateLabel(d.date, today)}{d.closedMessage ? " · เกินรอบจ่าย" : ""}{d.shiftStart && d.shiftEnd ? ` · กะ ${d.shiftStart}–${d.shiftEnd}` : ""}</option>)}
            </select>
          </div>

          {rel && rel.state !== "none" && !closed && (
            <div className={`rounded-xl border px-3 py-2 text-sm ${rel.state === "open" ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-amber-300 bg-amber-50 text-amber-900"}`}>
              <div className="font-semibold">
                {rel.state === "open" ? `ระบบแนะนำให้ทำงานล่วงเวลา วันนี้${rel.slots != null ? ` ได้ ${rel.slots} คน` : ""} · ว่างอีก ${rel.left ?? "—"} ที่`
                  : rel.state === "full" ? `ระบบแนะนำให้ทำงานล่วงเวลา วันนี้${rel.slots != null ? ` ได้ ${rel.slots} คน` : ""} · ตอนนี้ครบแล้ว`
                  : "ค่าตอบแทนใช้ครบตามงบประมาณประจำเดือนแล้ว — ระบบแนะนำให้ทำงานล่วงเวลา เท่าที่จำเป็น"}
              </div>
              <div className="text-xs opacity-90">
                {rel.state === "open" ? `มีคนขอแล้ว ${rel.taken} คน · ขอก่อนได้ก่อน (ต้องให้หัวหน้าอนุมัติ)`
                  : `เป็นคำแนะนำ ไม่ได้ห้าม — ถ้าจำเป็นต้องทำงานล่วงเวลา ขอได้เลย ผู้บริหารจะพิจารณาให้${rel.taken ? ` (มีคนขอแล้ว ${rel.taken} คน)` : ""}`}
              </div>
            </div>
          )}
          {closed && (
            <div role="alert" className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700">{closed}</div>
          )}
          {kind === "before" && (
            <div>
              <label className="label">เข้างานตั้งแต่เวลา</label>
              <input type="time" step={900} className="input" value={from} onChange={(e) => setFrom(e.target.value)} disabled={busy} />
              <p className="text-[11px] text-slate-400 mt-0.5">ต้องก่อนเวลาเข้ากะ {info?.shiftStart ?? "—"}</p>
            </div>
          )}
          {kind === "after" && (
            <div>
              <label className="label">ทำงานถึงเวลา</label>
              <input type="time" step={900} className="input" value={until} onChange={(e) => setUntil(e.target.value)} disabled={busy} />
              <p className="text-[11px] text-slate-400 mt-0.5">ต้องหลังเวลาเลิกกะ {info?.shiftEnd ?? "—"}</p>
            </div>
          )}
          {kind === "break" && (
            <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">
              {info?.breakStart ? <>เวลาพักของวันนั้น <b className="tabular-nums">{info.breakStart}–{info.breakEnd}</b> — เมื่ออนุมัติ เวลาพักช่วงที่ทำงานจะไม่ถูกหัก</> : "วันนั้นไม่มีเวลาพักในตารางเวร"}
            </p>
          )}
          {kind === "break" && !!info?.breakStart && (
            <div>
              <label className="label">ทำงานช่วงไหนของเวลาพัก <span className="text-[11px] font-normal text-slate-400">(เว้นว่าง = ทั้งช่วงพัก)</span></label>
              <div className="flex items-center gap-2">
                <input type="time" step={900} className="input" value={bFrom} min={info.breakStart ?? undefined} max={info.breakEnd ?? undefined} onChange={(e) => setBFrom(e.target.value)} disabled={busy} aria-label="ทำตั้งแต่" />
                <span className="text-slate-500">ถึง</span>
                <input type="time" step={900} className="input" value={bUntil} min={info.breakStart ?? undefined} max={info.breakEnd ?? undefined} onChange={(e) => setBUntil(e.target.value)} disabled={busy} aria-label="ถึงเวลา" />
              </div>
              <p className={`text-[11px] mt-0.5 ${rangeBad ? "text-rose-600" : "text-slate-400"}`}>{rangeBad ? "ต้องกรอกทั้งสองช่อง เริ่มก่อนสิ้นสุด และอยู่ในเวลาพัก" : "เช่น พัก 14:00–16:00 แต่ทำ 14:00–15:00 ให้กรอก 14:00 ถึง 15:00 — เวลาพักที่เหลือยังถูกหักตามปกติ"}</p>
            </div>
          )}

          <div className={`rounded-lg px-3 py-2 text-sm ${backdated ? "bg-amber-50 text-amber-900" : "bg-emerald-50 text-emerald-900"}`}>
            {backdated
              ? <><b>ขอย้อนหลัง</b> — งานเกิดขึ้นแล้ว ต้องใส่เหตุผล และต้องมีการกดเข้างานวันนั้น (ต้องไม่เกินรอบจ่ายของวันนั้น)</>
              : <><b>ขอล่วงหน้า</b> — ยังไม่ถึงเวลา ไม่ต้องใส่เหตุผล</>}
          </div>
          <div>
            <label className="label">{backdated ? "เหตุผล (จำเป็น)" : "เหตุผล (ถ้ามี)"}</label>
            <textarea className="input" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy} maxLength={500}
              placeholder={backdated ? "เช่น ลูกค้าเยอะ ไม่ได้พัก / ลืมกดขอ" : "เช่น งานเยอะ อยากทำต่อเนื่อง"} />
          </div>
          {msg && (
            <div className="flex items-center gap-2">
              {msg.ok && <Mascot pose="cheer" size={56} />}
              <p className={`text-sm ${msg.ok ? "text-emerald-600" : "text-rose-600"}`}>{msg.text}</p>
            </div>
          )}
          <ActionBar>
            <button type="button" disabled={!canSubmit} onClick={submit} className="btn-primary">{busy ? "กำลังส่ง…" : "ส่งคำขอทำงานล่วงเวลา"}</button>
          </ActionBar>
        </>)}
      </div>

      <div className="card">
        <h2 className="font-bold text-slate-800 text-sm mb-2">คำขอของฉัน (45 วันล่าสุด)</h2>
        {mine.length === 0 ? <p className="text-sm text-slate-400 py-4 text-center">ยังไม่มีคำขอ</p> : (
          <ul className="divide-y divide-slate-100">
            {mine.map((r) => (
              <li key={r.key} className="py-2 text-sm">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="tabular-nums font-medium text-slate-700">{dateLabel(r.date, today)}</span>
                  <span className="text-slate-500">{KIND[r.kind].label} · {r.detail}</span>
                  {r.backdated && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">ย้อนหลัง</span>}
                  <span className={`tag ${STATUS[r.status]?.cls ?? ""}`}>{STATUS[r.status]?.label ?? r.status}</span>
                </div>
                {r.reason && <div className="text-[11px] text-slate-400">เหตุผล: {r.reason}</div>}
                {r.status === "rejected" && r.rejectReason && <div className="text-[11px] font-medium text-rose-600">เหตุผลที่ไม่อนุมัติ: {r.rejectReason}</div>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
