"use client";

// New-year wishes (owner 2027-01-01): write one short wish to colleagues and executives (optional), read the others' on the board.
// An admin checks each wish before it is published and can see who has / has not sent one.
// Used inside the what's-new popup (compact) and on the full page /staff/newyear.
import { useCallback, useEffect, useState } from "react";
import { apiUrl } from "@/lib/url";

type Wish = { id: number; userId: number; name: string; message: string; createdAt: string };
type State = "pending" | "published" | "rejected";
type Data = {
  wishes: Wish[]; mine: { message: string; state: State } | null; canModerate: boolean; max: number; me: number;
  pending?: Wish[]; status?: { total: number; sent: Array<{ name: string; state: State }>; notSent: string[] };
};
const STATE_TH: Record<State, string> = { pending: "รอตรวจ", published: "ขึ้นกระดานแล้ว", rejected: "ไม่ได้เผยแพร่" };
const STATE_CLS: Record<State, string> = { pending: "bg-amber-100 text-amber-800", published: "bg-emerald-100 text-emerald-800", rejected: "bg-slate-200 text-slate-600" };

export default function WishBoard({ compact = false }: { compact?: boolean }) {
  const [d, setD] = useState<Data | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(!compact);
  const [showStatus, setShowStatus] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch(apiUrl("/api/newyear-wishes"), { cache: "no-store" });
      if (!r.ok) return;
      setD(await r.json() as Data);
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
  const max = d.max, mine = d.mine;
  const others = d.wishes.filter((w) => w.userId !== d.me);
  const shown = showAll ? d.wishes : d.wishes.slice(0, 3);
  return (
    <div className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50/60 p-4">
      <div>
        <div className="text-[15px] font-bold text-slate-800">ส่งความปรารถนาดีถึงเพื่อนร่วมงานและผู้บริหาร</div>
        <p className="text-xs text-slate-500">ไม่บังคับ — ข้ามได้ ข้อความจะแสดงชื่อท่าน และขึ้นกระดานให้ทุกคนในระบบอ่านหลังผู้ดูแลระบบตรวจแล้ว</p>
      </div>
      {mine == null || text ? (
        <div className="space-y-2">
          <textarea className="input w-full" rows={compact ? 2 : 3} maxLength={max} placeholder="เช่น สวัสดีปีใหม่ครับ ขอให้ทุกท่านมีสุขภาพแข็งแรงและมีความสุขตลอดปี" value={text} onChange={(e) => setText(e.target.value)} />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-400">{text.length}/{max}</span>
            <button type="button" className="btn-primary min-h-[44px] px-5 text-sm" disabled={busy || !text.trim()} onClick={async () => { if (await send({ message: text })) setText(""); }}>{busy ? "กำลังส่ง…" : mine ? "บันทึกคำอวยพรใหม่" : "ส่งคำอวยพร"}</button>
          </div>
          {mine && <button type="button" className="text-xs underline text-slate-500" onClick={() => setText("")}>ยกเลิกการแก้ไข</button>}
        </div>
      ) : (
        <div className="rounded-xl bg-white p-3 text-sm text-slate-700">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-slate-700">คำอวยพรของท่าน</span>
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATE_CLS[mine.state]}`}>{STATE_TH[mine.state]}</span>
          </div>
          <div className="whitespace-pre-wrap break-words">{mine.message}</div>
          {mine.state === "pending" && <p className="mt-1 text-xs text-slate-500">ส่งแล้ว ขอบคุณครับ ผู้ดูแลระบบจะตรวจก่อนขึ้นกระดาน</p>}
          {mine.state === "rejected" && <p className="mt-1 text-xs text-slate-500">ผู้ดูแลระบบไม่ได้เผยแพร่ข้อความนี้ ท่านแก้ไขแล้วส่งใหม่ได้</p>}
          <div className="mt-2 flex gap-3 text-xs">
            <button type="button" className="underline text-slate-500" disabled={busy} onClick={() => setText(mine.message)}>แก้ไข</button>
            <button type="button" className="underline text-slate-500" disabled={busy} onClick={() => { if (window.confirm("ถอนคำอวยพรของท่านออกใช่ไหม")) void send({ remove: true }); }}>ถอนออก</button>
          </div>
        </div>
      )}
      {err && <p role="alert" className="text-xs text-rose-600">{err}</p>}

      {d.canModerate && d.pending && (
        <div className="space-y-2 rounded-xl border border-sky-200 bg-sky-50 p-3">
          <div className="text-xs font-bold text-sky-900">สำหรับผู้ดูแลระบบ: รอตรวจก่อนขึ้นกระดาน ({d.pending.length})</div>
          {d.pending.length === 0 && <p className="text-xs text-slate-500">ไม่มีคำอวยพรที่รอตรวจ</p>}
          <ul className="space-y-2">
            {d.pending.map((w) => (
              <li key={w.id} className="rounded-xl bg-white p-3 text-sm shadow-sm">
                <div className="text-xs font-semibold text-brand">{w.name}</div>
                <div className="mt-0.5 whitespace-pre-wrap break-words text-slate-700">{w.message}</div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" className="btn-primary min-h-[44px] px-4 text-sm" disabled={busy} onClick={() => void send({ review: w.id, publish: true })}>เผยแพร่</button>
                  <button type="button" className="btn-secondary min-h-[44px] px-4 text-sm" disabled={busy} onClick={() => { if (window.confirm(`ไม่เผยแพร่คำอวยพรของ ${w.name} ใช่ไหม (เจ้าของเห็นสถานะว่าไม่ได้เผยแพร่ และแก้ไขส่งใหม่ได้)`)) void send({ review: w.id, publish: false }); }}>ไม่เผยแพร่</button>
                </div>
              </li>
            ))}
          </ul>
          {d.status && (
            <div className="border-t border-sky-200 pt-2">
              <button type="button" className="text-xs font-semibold text-sky-900 underline" onClick={() => setShowStatus(!showStatus)}>
                ส่งคำอวยพรแล้ว {d.status.sent.length} จาก {d.status.total} คน — {showStatus ? "ซ่อนรายชื่อ" : "ดูว่าใครส่งแล้ว ใครยังไม่ส่ง"}
              </button>
              {showStatus && (
                <div className="mt-2 grid gap-3 text-xs sm:grid-cols-2">
                  <div><div className="mb-1 font-semibold text-slate-700">ส่งแล้ว ({d.status.sent.length})</div>
                    <ul className="space-y-1">{d.status.sent.map((x, i) => <li key={i} className="flex items-center gap-2"><span className="min-w-0 break-words text-slate-800">{x.name}</span><span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${STATE_CLS[x.state]}`}>{STATE_TH[x.state]}</span></li>)}</ul></div>
                  <div><div className="mb-1 font-semibold text-slate-700">ยังไม่ส่ง ({d.status.notSent.length})</div>
                    <ul className="space-y-1">{d.status.notSent.map((n, i) => <li key={i} className="break-words text-slate-600">{n}</li>)}</ul></div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {d.wishes.length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-600">คำอวยพรจากเพื่อนร่วมงาน ({d.wishes.length}){others.length === 0 ? " — ยังไม่มีของคนอื่น" : ""}</div>
          <ul className={`space-y-2 ${compact ? "max-h-56 overflow-y-auto overscroll-contain" : ""}`}>
            {shown.map((w) => (
              <li key={w.id} className="rounded-xl bg-white p-3 text-sm shadow-sm">
                <div className="flex items-start justify-between gap-2">
                  <div className="text-xs font-semibold text-brand">{w.name}</div>
                  {d.canModerate && w.userId !== d.me && <button type="button" className="text-[11px] underline text-slate-400" disabled={busy} onClick={() => { if (window.confirm(`ถอนคำอวยพรของ ${w.name} ออกจากกระดานใช่ไหม`)) void send({ review: w.id, publish: false }); }}>ถอนออกจากกระดาน</button>}
                </div>
                <div className="mt-0.5 whitespace-pre-wrap break-words text-slate-700">{w.message}</div>
              </li>
            ))}
          </ul>
          {compact && d.wishes.length > 3 && !showAll && <button type="button" className="text-xs underline text-slate-500" onClick={() => setShowAll(true)}>ดูทั้งหมด ({d.wishes.length})</button>}
        </div>
      )}
      {d.wishes.length === 0 && <p className="text-xs text-slate-500">ยังไม่มีคำอวยพรบนกระดาน — จะปรากฏหลังผู้ดูแลระบบตรวจ</p>}
    </div>
  );
}
