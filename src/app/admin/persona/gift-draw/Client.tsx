"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type DrawPerson = { id: number; name: string; nickname: string | null; branches: string; declined: boolean };
type Pair = { giver: number; receiver: number };
type Saved = { v: 1; absent: number[]; firstId: number | null; pairs: Pair[] };

const KEY = "nokhook-gift-draw-2569-v2";
const COLORS = ["#d62828", "#f4a300", "#1d7a46", "#0f4c81", "#b5179e", "#e76f51", "#2a9d8f", "#6a4c93"];
const SPIN_MS = 4800;

const short = (p: DrawPerson) => p.nickname || p.name.split(/\s+/)[0];
const full = (p: DrawPerson) => (p.nickname ? `${p.nickname} (${p.name})` : p.name);
const randInt = (n: number) => {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] % n;
};

export default function GiftDrawClient({ people, surveyTitle }: { people: DrawPerson[]; surveyTitle: string | null }) {
  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const initialAbsent = useMemo(() => people.filter((p) => p.declined).map((p) => p.id), [people]);

  const [absent, setAbsent] = useState<number[]>(initialAbsent);
  const [firstId, setFirstId] = useState<number | null>(null);
  const [pairs, setPairs] = useState<Pair[]>([]);
  const [pending, setPending] = useState<number | null>(null);
  const [spinning, setSpinning] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [askReset, setAskReset] = useState(false);
  const [showList, setShowList] = useState(false);

  // put back a draw in progress (a refresh must not lose who has drawn whom)
  useEffect(() => {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const s = JSON.parse(raw) as Saved;
        if (s && s.v === 1) {
          const ok = (id: number) => byId.has(id);
          setAbsent((s.absent ?? []).filter(ok));
          setFirstId(s.firstId != null && ok(s.firstId) ? s.firstId : null);
          setPairs((s.pairs ?? []).filter((p) => ok(p.giver) && ok(p.receiver)));
        }
      }
    } catch { /* no storage: start fresh */ }
    setLoaded(true);
  }, [byId]);

  useEffect(() => {
    if (!loaded) return;
    try { localStorage.setItem(KEY, JSON.stringify({ v: 1, absent, firstId, pairs } satisfies Saved)); } catch { /* ignore */ }
  }, [loaded, absent, firstId, pairs]);

  const absentSet = useMemo(() => new Set(absent), [absent]);
  const present = useMemo(() => people.filter((p) => !absentSet.has(p.id)), [people, absentSet]);
  // The wheel finds who GIVES to the person drawing: the first person draws their giver, that giver then draws
  // their own giver, and so on. "giverId" below is the person who is drawing now (the one who receives).
  const gave = useMemo(() => new Set(pairs.map((p) => p.giver)), [pairs]);
  const giverId = pairs.length ? pairs[pairs.length - 1].giver : firstId;
  const closed = firstId != null && pairs.some((p) => p.giver === firstId);

  // who can come up next: before the first draw, everyone present; then everyone present who does not yet give to
  // anyone, except the drawer and the first person (the first person is the last giver, which closes the circle)
  const candidates = useMemo(() => {
    if (firstId == null) return present;
    if (closed) return [];
    return present.filter((p) => p.id !== giverId && p.id !== firstId && !gave.has(p.id));
  }, [present, firstId, closed, giverId, gave]);
  const mustClose = firstId != null && !closed && candidates.length === 0;

  // ---------- wheel ----------
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rotRef = useRef(0);
  const wheelPeople = useRef<DrawPerson[]>(candidates);
  if (!spinning) wheelPeople.current = candidates;

  const draw = useCallback(() => {
    const c = canvasRef.current;
    if (!c) return;
    const size = c.clientWidth;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(size * dpr)) { c.width = Math.round(size * dpr); c.height = Math.round(size * dpr); }
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    const list = wheelPeople.current;
    const cx = size / 2, r = size / 2 - 6;
    ctx.beginPath(); ctx.arc(cx, cx, r + 4, 0, Math.PI * 2); ctx.fillStyle = "#f4a300"; ctx.fill();
    if (!list.length) {
      ctx.beginPath(); ctx.arc(cx, cx, r, 0, Math.PI * 2); ctx.fillStyle = "#fff7e6"; ctx.fill();
      return;
    }
    const seg = (Math.PI * 2) / list.length;
    const fontPx = Math.max(11, Math.min(22, Math.floor(seg * r * 0.55)));
    list.forEach((p, i) => {
      const a0 = rotRef.current + i * seg - Math.PI / 2;
      ctx.beginPath(); ctx.moveTo(cx, cx); ctx.arc(cx, cx, r, a0, a0 + seg); ctx.closePath();
      ctx.fillStyle = i === list.length - 1 && i > 0 && i % COLORS.length === 0 ? COLORS[2] : COLORS[i % COLORS.length];
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,.7)"; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.save();
      const mid = a0 + seg / 2;
      const flip = Math.cos(mid) < 0;   // left half: turn the name round so it never reads upside down
      ctx.translate(cx, cx); ctx.rotate(flip ? mid + Math.PI : mid);
      ctx.fillStyle = "#fff"; ctx.textAlign = flip ? "left" : "right"; ctx.textBaseline = "middle";
      ctx.font = `bold ${fontPx}px "LINE Seed Sans TH", system-ui, sans-serif`;
      let label = short(p);
      const maxW = r * 0.72;
      while (label.length > 2 && ctx.measureText(label).width > maxW) label = label.slice(0, -1);
      ctx.fillText(label, flip ? -(r - 14) : r - 14, 0);
      ctx.restore();
    });
    ctx.beginPath(); ctx.arc(cx, cx, r * 0.13, 0, Math.PI * 2); ctx.fillStyle = "#fff"; ctx.fill();
    ctx.lineWidth = 4; ctx.strokeStyle = "#f4a300"; ctx.stroke();
  }, []);

  useEffect(() => { draw(); }, [draw, candidates, spinning]);
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ro = new ResizeObserver(() => draw());
    ro.observe(c);
    return () => ro.disconnect();
  }, [draw]);

  const spin = useCallback((list: DrawPerson[]) => {
    if (!list.length || spinning) return;
    setPending(null);
    wheelPeople.current = list;
    const idx = randInt(list.length);
    const seg = (Math.PI * 2) / list.length;
    const jitter = (Math.random() - 0.5) * seg * 0.6;
    const target = -((idx + 0.5) * seg) + jitter;
    const start = rotRef.current;
    const base = start - (start % (Math.PI * 2));
    let end = base + target;
    while (end < start) end += Math.PI * 2;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    end += (reduce ? 1 : 6) * Math.PI * 2;
    const ms = reduce ? 900 : SPIN_MS;
    const t0 = performance.now();
    setSpinning(true);
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / ms);
      const e = 1 - Math.pow(1 - t, 4);
      rotRef.current = start + (end - start) * e;
      draw();
      if (t < 1) requestAnimationFrame(step);
      else { setSpinning(false); setPending(list[idx].id); }
    };
    requestAnimationFrame(step);
  }, [spinning, draw]);

  // ---------- actions ----------
  const confirm = () => {
    if (pending == null) return;
    if (firstId == null) setFirstId(pending);
    else if (giverId != null) setPairs((ps) => [...ps, { giver: pending, receiver: giverId }]);
    setPending(null);
  };
  const notComing = () => {
    if (pending == null) return;
    const left = candidates.filter((p) => p.id !== pending);
    setAbsent((a) => [...a, pending]);
    setPending(null);
    if (left.length) setTimeout(() => spin(left), 350);
  };
  const closeCircle = () => { if (giverId != null && firstId != null) setPairs((ps) => [...ps, { giver: firstId, receiver: giverId }]); };
  const undo = () => {
    setPending(null);
    if (pairs.length) setPairs((ps) => ps.slice(0, -1));
    else setFirstId(null);
  };
  const reset = () => {
    setAbsent(initialAbsent); setFirstId(null); setPairs([]); setPending(null); setAskReset(false);
  };
  const involved = useMemo(() => {
    const s = new Set<number>(pairs.flatMap((p) => [p.giver, p.receiver]));
    if (firstId != null) s.add(firstId);
    return s;
  }, [pairs, firstId]);
  const toggleAbsent = (id: number) => {
    if (involved.has(id) || spinning) return;
    setAbsent((a) => (a.includes(id) ? a.filter((x) => x !== id) : [...a, id]));
  };
  const goFull = () => { try { void document.documentElement.requestFullscreen?.(); } catch { /* not allowed */ } };

  const giver = giverId != null ? byId.get(giverId) : undefined;
  const pend = pending != null ? byId.get(pending) : undefined;
  const remaining = firstId == null ? present.length : present.filter((p) => !gave.has(p.id) && p.id !== firstId).length + (closed ? 0 : 1);

  let headline: string;
  if (closed) headline = "จับฉลากครบทุกคนแล้ว";
  else if (firstId == null) headline = "สุ่มคนแรกที่จะเริ่มจับฉลาก";
  else if (mustClose) headline = `${firstId != null && byId.get(firstId) ? short(byId.get(firstId)!) : ""} ให้ของขวัญ ${giver ? short(giver) : ""} ปิดวงได้เลย`;
  else headline = `${giver ? short(giver) : ""} กดสุ่มคนที่จะให้ของขวัญ`;

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold text-[#d62828]">จับฉลากของขวัญปีใหม่</h1>
          <p className="mt-1 text-sm text-slate-600">
            มาร่วมงาน {present.length} คน จากพนักงานทั้งหมด {people.length} คน
            {surveyTitle ? " (คนที่ตอบไม่เข้าร่วมในแบบสำรวจ ตั้งเป็นไม่มาร่วมงานไว้ก่อน แก้ได้ที่ปุ่มรายชื่อผู้มาร่วมงาน)" : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={goFull} className="min-h-11 rounded-lg border border-slate-300 px-4 text-sm hover:bg-slate-50">เต็มจอ</button>
          <button onClick={() => setShowList((v) => !v)} className="min-h-11 rounded-lg border border-slate-300 px-4 text-sm hover:bg-slate-50">
            {showList ? "ซ่อนรายชื่อ" : "รายชื่อผู้มาร่วมงาน"}
          </button>
          <button onClick={undo} disabled={spinning || (firstId == null)} className="min-h-11 rounded-lg border border-slate-300 px-4 text-sm hover:bg-slate-50 disabled:opacity-40">ย้อนกลับหนึ่งขั้น</button>
          <button onClick={() => setAskReset(true)} disabled={spinning} className="min-h-11 rounded-lg border border-red-300 px-4 text-sm text-red-700 hover:bg-red-50 disabled:opacity-40">เริ่มใหม่ทั้งหมด</button>
        </div>
      </div>

      {askReset && (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm">
          <span className="font-bold text-red-800">ล้างผลจับฉลากทั้งหมดและเริ่มใหม่ ใช่ไหม</span>
          <button onClick={reset} className="min-h-11 rounded-lg bg-red-600 px-4 font-bold text-white">ล้างและเริ่มใหม่</button>
          <button onClick={() => setAskReset(false)} className="min-h-11 rounded-lg border border-slate-300 bg-white px-4">ยกเลิก</button>
        </div>
      )}

      {showList && (
        <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
          <p className="mb-3 text-sm text-slate-600">แตะชื่อเพื่อสลับ มาร่วมงาน กับ ไม่มาร่วมงาน (คนที่จับฉลากไปแล้วเปลี่ยนไม่ได้)</p>
          <div className="flex flex-wrap gap-2">
            {people.map((p) => {
              const off = absentSet.has(p.id);
              const lock = involved.has(p.id);
              return (
                <button key={p.id} onClick={() => toggleAbsent(p.id)} disabled={lock}
                  className={`min-h-11 rounded-full border px-3 text-sm ${off ? "border-slate-300 bg-slate-100 text-slate-400 line-through" : "border-emerald-300 bg-emerald-50 text-emerald-800"} ${lock ? "opacity-60" : ""}`}>
                  {short(p)}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <div className="relative mx-auto w-full max-w-[560px]">
          <div className="absolute left-1/2 top-[-6px] z-10 -translate-x-1/2" aria-hidden>
            <svg width="40" height="46" viewBox="0 0 40 46"><path d="M20 46 L2 6 Q20 -6 38 6 Z" fill="#1f2937" stroke="#fff" strokeWidth="3" /></svg>
          </div>
          <canvas ref={canvasRef} className="aspect-square w-full" />
          {candidates.length === 0 && !mustClose && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-center text-lg font-bold text-[#d62828]">
              {closed ? "ครบทุกคนแล้ว" : "ไม่มีรายชื่อให้สุ่ม"}
            </div>
          )}
        </div>

        <div className="flex flex-col gap-4">
          <div className="rounded-2xl bg-[#d62828] p-5 text-white">
            <p className="text-sm opacity-90">{closed ? "เรียบร้อย" : `เหลือรอให้ของขวัญ ${remaining} คน`}</p>
            <h2 className="mt-1 text-2xl font-bold leading-tight">{headline}</h2>

            {pend && !spinning && (
              <div className="mt-4 rounded-xl bg-white p-4 text-slate-900">
                <p className="text-sm text-slate-500">{firstId == null ? "คนแรกคือ" : `${giver ? short(giver) : ""} ได้รับของขวัญจาก`}</p>
                <p className="mt-1 text-3xl font-bold text-[#d62828]">{short(pend)}</p>
                <p className="text-sm text-slate-600">{pend.name}{pend.branches ? ` สาขา ${pend.branches}` : ""}</p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <button onClick={confirm} className="min-h-12 flex-1 rounded-lg bg-[#1d7a46] px-4 font-bold text-white">ยืนยัน</button>
                  <button onClick={notComing} className="min-h-12 flex-1 rounded-lg border-2 border-slate-300 px-4 font-bold text-slate-700">ไม่มาร่วมงาน สุ่มใหม่</button>
                </div>
              </div>
            )}

            {!pend && !closed && (
              mustClose ? (
                <button onClick={closeCircle} className="mt-4 min-h-14 w-full rounded-xl bg-[#f4a300] text-xl font-bold text-slate-900">
                  {giver ? short(giver) : ""} ได้รับของขวัญจาก {firstId != null && byId.get(firstId) ? short(byId.get(firstId)!) : ""}
                </button>
              ) : (
                <button onClick={() => spin(candidates)} disabled={spinning || !candidates.length}
                  className="mt-4 min-h-14 w-full rounded-xl bg-[#f4a300] text-xl font-bold text-slate-900 disabled:opacity-60">
                  {spinning ? "กำลังหมุน..." : firstId == null ? "หมุนวงล้อ สุ่มคนแรก" : `${giver ? short(giver) : ""} กดหมุนวงล้อ`}
                </button>
              )
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <h3 className="font-bold text-slate-800">ผลการจับฉลาก ({pairs.length} คู่)</h3>
            {firstId != null && byId.get(firstId) && <p className="mt-1 text-sm text-slate-500">คนแรก {full(byId.get(firstId)!)}</p>}
            {pairs.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">ยังไม่มีคู่</p>
            ) : (
              <ol className="mt-3 max-h-[420px] space-y-1 overflow-y-auto text-sm">
                {pairs.map((p, i) => {
                  const g = byId.get(p.giver), r = byId.get(p.receiver);
                  return (
                    <li key={i} className="flex flex-wrap gap-x-2 rounded-lg px-2 py-1.5 odd:bg-amber-50">
                      <span className="w-6 text-slate-400">{i + 1}</span>
                      <span className="font-bold">{r ? short(r) : ""}</span>
                      <span className="text-slate-500">ได้รับของขวัญจาก</span>
                      <span className="font-bold text-[#d62828]">{g ? short(g) : ""}</span>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>

          {absent.length > 0 && (
            <p className="text-sm text-slate-500">
              ไม่มาร่วมงาน {absent.length} คน: {absent.map((id) => byId.get(id)).filter(Boolean).map((p) => short(p!)).join(", ")}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
