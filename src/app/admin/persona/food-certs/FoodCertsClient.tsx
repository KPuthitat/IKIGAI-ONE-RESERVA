"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { apiUrl } from "@/lib/url";

type Row = { id: number; userId: number; personName: string; examDate: string; validUntil: string; status: "valid" | "expired" | "voided"; doctorName: string; voidReason: string; branches?: string };
type Staff = { id: number; name: string; branches: string; lastExam: string | null };
type Data = { today: string; issuer: boolean; defaultOpinion: string; all?: Row[]; staff?: Staff[] };
const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const longDate = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return `${d} ${MONTHS[m - 1]} ${y + 543}`; };
const TONE = { valid: "bg-emerald-50 text-emerald-800 border-emerald-200", expired: "bg-amber-50 text-amber-800 border-amber-200", voided: "bg-rose-50 text-rose-800 border-rose-200" } as const;
const LABEL = { valid: "ใช้ได้อยู่", expired: "หมดอายุแล้ว", voided: "ยกเลิกแล้ว" } as const;

export default function FoodCertsClient() {
  const [d, setD] = useState<Data | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<number[]>([]);
  const [exam, setExam] = useState("");
  const [opinion, setOpinion] = useState("");
  const [other, setOther] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { const r = await fetch(apiUrl("/api/food-cert"), { cache: "no-store" }); const j = await r.json(); if (r.ok && j.ok) { setD(j as Data); setExam((e) => e || (j as Data).today); setOpinion((o) => o || (j as Data).defaultOpinion); } else setMsg({ ok: false, text: j.message ?? "โหลดไม่สำเร็จ" }); }
    catch { setMsg({ ok: false, text: "เชื่อมต่อไม่สำเร็จ" }); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const staff = useMemo(() => (d?.staff ?? []).filter((s) => !q.trim() || `${s.name} ${s.branches}`.toLowerCase().includes(q.trim().toLowerCase())), [d, q]);
  const toggle = (id: number) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  async function issue() {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(apiUrl("/api/food-cert"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "issue", userIds: picked, examDate: exam, opinion, otherDisease: other, pin }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) { setMsg({ ok: false, text: j.message ?? "ออกใบรับรองไม่สำเร็จ" }); return; }
      setMsg({ ok: true, text: `ออกใบรับรองแล้ว ${j.ids.length} ใบ — พนักงานเปิดดูได้ที่เมนู PERSONA` }); setPicked([]); setPin(""); await load();
    } catch { setMsg({ ok: false, text: "เชื่อมต่อไม่สำเร็จ" }); } finally { setBusy(false); }
  }
  async function voidIt(id: number) {
    const reason = window.prompt("เหตุผลที่ยกเลิกใบรับรองนี้");
    if (!reason?.trim()) return;
    const r = await fetch(apiUrl("/api/food-cert"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "void", id, reason }) });
    const j = await r.json().catch(() => ({}));
    setMsg({ ok: r.ok && j.ok, text: r.ok && j.ok ? "ยกเลิกแล้ว" : j.message ?? "ยกเลิกไม่สำเร็จ" }); await load();
  }

  if (!d) return <div className="card text-sm text-slate-500">{msg?.text ?? "กำลังโหลด…"}</div>;
  return (
    <div className="space-y-4">
      {msg && <div role="status" className={`rounded-xl border px-4 py-2 text-sm ${msg.ok ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-rose-200 bg-rose-50 text-rose-800"}`}>{msg.text}</div>}

      {d.issuer ? (
        <section className="card space-y-4" aria-label="ออกใบรับรอง">
          <h2 className="font-bold text-slate-800">ออกใบรับรองใหม่</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium text-slate-600">วันที่ตรวจร่างกาย<input type="date" className="input mt-1 w-full" max={d.today} value={exam} onChange={(e) => setExam(e.target.value)} /></label>
            <label className="block text-xs font-medium text-slate-600">โรคอื่น ๆ (ข้อ ๑๐) <span className="font-normal text-slate-400">เว้นว่าง = “ไม่พบ”</span><input className="input mt-1 w-full" maxLength={120} value={other} onChange={(e) => setOther(e.target.value)} /></label>
          </div>
          <label className="block text-xs font-medium text-slate-600">สรุปความเห็นและข้อแนะนำของแพทย์<textarea className="input mt-1 w-full" rows={2} maxLength={600} value={opinion} onChange={(e) => setOpinion(e.target.value)} /></label>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold text-slate-700">เลือกพนักงานที่ตรวจแล้ว ({picked.length} คน)</div>
              <input className="input !w-56" placeholder="ค้นชื่อหรือสาขา" value={q} onChange={(e) => setQ(e.target.value)} aria-label="ค้นหาพนักงาน" />
            </div>
            <ul className="grid max-h-80 gap-1.5 overflow-y-auto rounded-xl border border-slate-200 p-2 sm:grid-cols-2">
              {staff.map((s) => (
                <li key={s.id}><label className={`flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border px-3 py-1.5 ${picked.includes(s.id) ? "border-brand bg-brand/5" : "border-slate-200"}`}>
                  <input type="checkbox" className="h-5 w-5" checked={picked.includes(s.id)} onChange={() => toggle(s.id)} />
                  <span className="min-w-0 text-sm"><span className="block break-words font-medium text-slate-800">{s.name}</span><span className="block text-[11px] text-slate-500">{s.branches || "—"}{s.lastExam ? ` · ตรวจล่าสุด ${longDate(s.lastExam)}` : ""}</span></span>
                </label></li>
              ))}
              {staff.length === 0 && <li className="p-3 text-sm text-slate-400">ไม่พบพนักงาน</li>}
            </ul>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <label className="block text-xs font-medium text-slate-600">PIN ของแพทย์ (ยืนยันการลงลายมือชื่อ)<input className="input mt-1 w-32 tracking-[0.5em]" type="password" inputMode="numeric" maxLength={4} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))} /></label>
            <button type="button" className="btn-primary min-h-[44px] px-6" disabled={busy || picked.length === 0 || pin.length !== 4 || !exam} onClick={issue}>{busy ? "กำลังออกใบรับรอง…" : `ออกใบรับรอง ${picked.length || ""} ใบ`}</button>
          </div>
        </section>
      ) : <div className="card text-sm text-slate-600">เฉพาะแพทย์ที่มีเลขที่ใบอนุญาตประกอบวิชาชีพเวชกรรมในระบบออกใบรับรองได้ หน้านี้ดูรายการอย่างเดียว</div>}

      <section className="card space-y-2" aria-label="ใบรับรองที่ออกแล้ว">
        <h2 className="font-bold text-slate-800">ใบรับรองที่ออกแล้ว</h2>
        {(d.all ?? []).length === 0 ? <div className="py-6 text-center text-sm text-slate-400">ยังไม่มี</div> : (
          <ul className="divide-y divide-slate-100">
            {(d.all ?? []).map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div className="min-w-0">
                  <div className="break-words font-medium text-slate-800">{c.personName} <span className="text-xs font-normal text-slate-500">{c.branches}</span></div>
                  <div className="text-xs text-slate-500">ตรวจ {longDate(c.examDate)} · ใช้ได้ถึง {longDate(c.validUntil)} · {c.doctorName}{c.status === "voided" && c.voidReason ? ` · ยกเลิก: ${c.voidReason}` : ""}</div>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${TONE[c.status]}`}>{LABEL[c.status]}</span>
                  <a className="btn-secondary inline-flex min-h-[40px] items-center px-3 text-sm" href={apiUrl(`/api/food-cert/${c.id}/pdf`)} target="_blank" rel="noreferrer">เปิด PDF</a>
                  {d.issuer && c.status !== "voided" && <button type="button" className="min-h-[40px] px-2 text-sm text-rose-600" onClick={() => voidIt(c.id)}>ยกเลิก</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
