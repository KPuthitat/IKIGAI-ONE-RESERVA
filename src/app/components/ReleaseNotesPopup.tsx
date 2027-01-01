"use client";

// "What is new" popup (owner 2026-12-11): after login, once per update, the person sees what changed and when, and presses รับทราบ.
// Only the newest acknowledged id is stored (server: users.release_ack) — no history. Not shown while impersonating (it would acknowledge for someone else).
import { useEffect, useRef, useState } from "react";
import ModalPortal from "@/app/components/ModalPortal";
import Mascot from "@/app/components/Mascot";
import { apiUrl } from "@/lib/url";
import WishBoard from "@/app/components/WishBoard";
import type { ReleaseNote } from "@/lib/release-notes";

const TH_MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const thDate = (d: string) => { const [y, m, day] = d.split("-").map(Number); return `${day} ${TH_MONTHS[m - 1]} ${y + 543}`; };

export default function ReleaseNotesPopup({ disabled = false }: { disabled?: boolean }) {
  const [notes, setNotes] = useState<ReleaseNote[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (disabled) return;
    let alive = true;
    void (async () => {
      try {
        const r = await fetch(apiUrl("/api/release-notes"), { cache: "no-store" });
        if (!r.ok) return;
        const j = await r.json();
        if (alive && Array.isArray(j.notes)) setNotes(j.notes);
      } catch { /* the popup is a courtesy — never break the page */ }
    })();
    return () => { alive = false; };
  }, [disabled]);

  useEffect(() => { if (notes.length) btn.current?.focus(); }, [notes.length]);

  if (disabled || notes.length === 0) return null;

  async function ack() {
    setBusy(true); setErr(false);
    try {
      const r = await fetch(apiUrl("/api/release-notes"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ upTo: notes[notes.length - 1].id }) });
      if (r.ok) setNotes([]); else setErr(true);
    } catch { setErr(true); }
    finally { setBusy(false); }
  }

  return <ModalPortal><ReleaseNotesView notes={notes} busy={busy} err={err} onAck={ack} btnRef={btn} /></ModalPortal>;
}

/** The window itself (pure view — also used for the design preview). */
export function ReleaseNotesView({ notes, busy, err, onAck, btnRef }: { notes: ReleaseNote[]; busy: boolean; err: boolean; onAck: () => void; btnRef?: React.Ref<HTMLButtonElement> }) {
  const latest = [...notes].reverse();   // newest first
  return (
    <>
      <div className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center bg-[rgb(var(--ink-900)/0.55)] backdrop-blur-[2px] p-0 sm:p-4" role="presentation">
        <div role="dialog" aria-modal="true" aria-labelledby="rn-title"
          className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl animate-[rn-in_.28s_ease-out]">
          <style>{`@keyframes rn-in{from{opacity:0;transform:translateY(14px) scale(.98)}to{opacity:1;transform:none}}`}</style>

          <div className="relative shrink-0 overflow-hidden px-6 pb-5 pt-6 text-white" style={{ background: "linear-gradient(135deg, rgb(var(--brand-dark)), rgb(var(--brand)))" }}>
            <div className="pointer-events-none absolute -right-8 -top-10 h-40 w-40 rounded-full bg-white/10" aria-hidden />
            <div className="pointer-events-none absolute -bottom-12 right-16 h-28 w-28 rounded-full bg-white/10" aria-hidden />
            <div className="relative flex items-center gap-4">
              <Mascot pose="cheer" size={76} className="shrink-0 drop-shadow-lg" />
              <div className="min-w-0">
                <div className="text-[11px] font-bold uppercase tracking-[0.18em] text-white/70">NOKHOOK OS</div>
                <h2 id="rn-title" className="mt-0.5 text-xl font-bold leading-tight">มีอัปเดตใหม่ในระบบ</h2>
                <p className="mt-0.5 text-sm text-white/80">อ่านสั้น ๆ แล้วกดรับทราบ เพื่อเริ่มใช้งานได้เลย</p>
              </div>
            </div>
          </div>

          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-6 py-5">
            {latest.map((n) => (
              <section key={n.id}>
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-brand/10 px-2.5 py-0.5 text-[11px] font-bold text-brand">อัปเดตเมื่อ {thDate(n.date)}</span>
                  <h3 className="text-[15px] font-bold text-slate-800">{n.title}</h3>
                </div>
                <ul className="space-y-2">
                  {n.items.map((it, i) => (
                    <li key={i} className="flex gap-2.5 text-sm leading-relaxed text-slate-700">
                      <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-brand" aria-hidden />
                      <span>{it}</span>
                    </li>
                  ))}
                </ul>
                {n.wishes && <div className="mt-3"><WishBoard compact /></div>}
              </section>
            ))}
          </div>

          <div className="shrink-0 border-t border-slate-100 bg-slate-50/70 px-6 py-4">
            {err && <p role="alert" className="mb-2 text-center text-xs text-rose-600">บันทึกไม่สำเร็จ ลองกดอีกครั้ง</p>}
            <button ref={btnRef} type="button" onClick={onAck} disabled={busy} className="btn-primary min-h-[48px] w-full text-base">{busy ? "กำลังบันทึก…" : "รับทราบ"}</button>
          </div>
        </div>
      </div>
    </>
  );
}
