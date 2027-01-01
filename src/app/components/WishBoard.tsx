"use client";

// New-year wishes (owner 2027-01-01): write one short wish to colleagues and executives (optional), and read everyone else's.
// Used inside the what's-new popup (compact) and on the full page /staff/newyear.
import { useCallback, useEffect, useState } from "react";
import { apiUrl } from "@/lib/url";

type Wish = { id: number; userId: number; name: string; message: string; createdAt: string };
type Data = { wishes: Wish[]; mine: string | null; canModerate: boolean; max: number; me: number };

export default function WishBoard({ compact = false }: { compact?: boolean }) {
  const [d, setD] = useState<Data | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(!compact);

  const load = useCallback(async () => {
    try {
      const r = await fetch(apiUrl("/api/newyear-wishes"), { cache: "no-store" });
      if (!r.ok) return;
      const j = await r.json() as Data;
      setD(j);
    } catch { /* optional feature — never break the page */ }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function send(body: Record<string, unknown>): Promise<boolean> {
    setBusy(true); setErr(null);
    try {
      const r = await fetch(apiUrl("/api/newyear-wishes"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.message ?? "ส่งไม่สำเร็จ ลองอีกครั้ง"); return false; }
      await load(); return true;
    } finally { setBusy(false); }
  }

  if (!d) return null;
  const max = d.max;
  const others = d.wishes.filter((w) => w.userId !== d.me);
  const shown = showAll ? d.wishes : d.wishes.slice(0, 3);
  return (
    <div className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50/60 p-4">
      <div>
        <div className="text-[15px] font-bold text-slate-800">ส่งความปรารถนาดีถึงเพื่อนร่วมงานและผู้บริหาร</div>
        <p className="text-xs text-slate-500">ไม่บังคับ — ข้ามได้ ข้อความที่ส่งจะแสดงชื่อท่านและเผยแพร่บนกระดานให้ทุกคนในระบบอ่านได้ทันที</p>
      </div>
      {d.mine == null || text ? (
        <div className="space-y-2">
          <textarea className="input w-full" rows={compact ? 2 : 3} maxLength={max} placeholder="เช่น สวัสดีปีใหม่ครับ ขอให้ทุกท่านมีสุขภาพแข็งแรงและมีความสุขตลอดปี" value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-400">{text.length}/{max}</span>
            <button type="button" className="btn-primary min-h-[44px] px-5 text-sm" disabled={busy || !text.trim()} onClick={async () => { if (await send({ message: text })) setText(""); }}>{busy ? "กำลังส่ง…" : d.mine ? "บันทึกคำอวยพรใหม่" : "ส่งคำอวยพร"}</button>
          </div>
        </div>
      ) : (
        <div className="rounded-xl bg-white p-3 text-sm text-slate-700">
          <div className="mb-1 text-xs font-semibold text-emerald-700">ส่งคำอวยพรของท่านแล้ว ขอบคุณครับ</div>
          <div className="whitespace-pre-wrap break-words">{d.mine}</div>
          <div className="mt-2 flex gap-3 text-xs">
            <button type="button" className="underline text-slate-500" disabled={busy} onClick={() => setText(d.mine ?? "")}>แก้ไข</button>
            <button type="button" className="underline text-slate-500" disabled={busy} onClick={() => { if (window.confirm("ถอนคำอวยพรของท่านออกจากกระดานใช่ไหม")) void send({ remove: true }); }}>ถอนออก</button>
          </div>
        </div>
      )}
      {err && <p role="alert" className="text-xs text-rose-600">{err}</p>}
      {d.wishes.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-600">คำอวยพรจากเพื่อนร่วมงาน ({d.wishes.length}){others.length === 0 ? " — ยังไม่มีของคนอื่น" : ""}</div>
          <ul className={`space-y-2 ${compact ? "max-h-56 overflow-y-auto overscroll-contain" : ""}`}>
            {shown.map((w) => (
              <li key={w.id} className="rounded-xl bg-white p-3 text-sm shadow-sm">
                <div className="flex items-start justify-between gap-2">
                  <div className="text-xs font-semibold text-brand">{w.name}</div>
                  {d.canModerate && w.userId !== d.me && <button type="button" className="text-[11px] underline text-slate-400" disabled={busy} onClick={() => { if (window.confirm(`ซ่อนคำอวยพรของ ${w.name} ออกจากกระดานใช่ไหม`)) void send({ hide: w.id }); }}>ซ่อน</button>}
                </div>
                <div className="mt-0.5 whitespace-pre-wrap break-words text-slate-700">{w.message}</div>
              </li>
            ))}
          </ul>
          {compact && d.wishes.length > 3 && !showAll && <button type="button" className="text-xs underline text-slate-500" onClick={() => setShowAll(true)}>ดูทั้งหมด ({d.wishes.length})</button>}
        </div>
      )}
    </div>
  );
}
