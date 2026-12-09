"use client";

// Face / fingerprint sign-in devices of the signed-in admin or executive (owner 2026-12-08): add this device (PIN-confirmed), see the list, remove one.
import { useEffect, useState } from "react";
import { startRegistration } from "@simplewebauthn/browser";
import { apiUrl } from "@/lib/url";

type Row = { id: number; deviceName: string; createdAt: string; lastUsedAt: string | null };
const when = (s: string | null) => (s ? s.slice(0, 16).replace("T", " ") : "ยังไม่เคยใช้");

export default function PasskeyCard() {
  const [eligible, setEligible] = useState<boolean | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [supported, setSupported] = useState(true);
  const [pin, setPin] = useState(""); const [name, setName] = useState("");
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [open, setOpen] = useState(false);
  const toggle = () => { const n = !open; setOpen(n); try { localStorage.setItem("passkeyCardOpen", n ? "1" : "0"); } catch {} };
  useEffect(() => {
    try { setOpen(localStorage.getItem("passkeyCardOpen") === "1"); } catch {}
    setSupported(typeof window !== "undefined" && !!window.PublicKeyCredential);
    void fetch(apiUrl("/api/auth/passkey"), { cache: "no-store" }).then((r) => r.json()).then((j) => { setEligible(!!j.eligible); setRows(j.passkeys ?? []); }).catch(() => setEligible(false));
  }, []);
  if (!eligible) return null;   // only admins and executives (for now)

  async function post(body: unknown) {
    const r = await fetch(apiUrl("/api/auth/passkey"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { ok: r.ok, j: await r.json().catch(() => ({})) as { message?: string; options?: unknown; passkeys?: Row[] } };
  }
  async function add() {
    setBusy(true); setMsg(null);
    try {
      const o = await post({ action: "register_options", pin });
      if (!o.ok || !o.j.options) { setMsg({ ok: false, text: o.j.message ?? "เริ่มไม่สำเร็จ" }); return; }
      let response;
      try { response = await startRegistration(o.j.options as Parameters<typeof startRegistration>[0]); }
      catch (e) { setMsg({ ok: false, text: (e as { name?: string }).name === "NotAllowedError" ? "ยกเลิกการสแกน หรือเครื่องนี้ไม่รองรับ" : "สแกนไม่สำเร็จ ลองอีกครั้ง" }); return; }
      const v = await post({ action: "register_verify", response, deviceName: name });
      if (!v.ok) { setMsg({ ok: false, text: v.j.message ?? "ลงทะเบียนไม่สำเร็จ" }); return; }
      setRows(v.j.passkeys ?? []); setPin(""); setName(""); setMsg({ ok: true, text: "เพิ่มเครื่องนี้แล้ว — ครั้งหน้ากด “เข้าสู่ระบบด้วยการสแกนหน้า / ลายนิ้วมือ” ที่หน้าเข้าสู่ระบบได้เลย" });
    } finally { setBusy(false); }
  }
  async function remove(id: number) {
    if (!pin) { setMsg({ ok: false, text: "ใส่ PIN 4 หลักก่อนลบ" }); return; }
    setBusy(true); setMsg(null);
    const d = await post({ action: "delete", id, pin });
    if (d.ok) { setRows(d.j.passkeys ?? []); setMsg({ ok: true, text: "ลบแล้ว" }); } else setMsg({ ok: false, text: d.j.message ?? "ลบไม่สำเร็จ" });
    setBusy(false);
  }

  return (
    <div className="card !p-0 overflow-hidden">
      <button type="button" onClick={toggle} aria-expanded={open} className="flex w-full items-center gap-3 px-4 py-3.5 text-left">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-brand">
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><path d="M9 10v1M15 10v1M12 10v4h-1M9.5 16.5c.7.6 1.5 1 2.5 1s1.8-.4 2.5-1"/></svg>
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-base font-bold text-slate-800">เข้าสู่ระบบด้วยการสแกนหน้า / ลายนิ้วมือ</span>
          <span className="block text-xs text-slate-500">Passkey · {rows.length > 0 ? `เปิดใช้แล้ว ${rows.length} เครื่อง` : "ยังไม่ได้เปิดใช้"}</span>
        </span>
        <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${rows.length > 0 ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>{rows.length > 0 ? "เปิดอยู่" : "ปิดอยู่"}</span>
        <svg viewBox="0 0 24 24" className={`h-5 w-5 shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6"/></svg>
      </button>
      {open && (
        <div className="space-y-4 border-t border-slate-100 px-4 pb-4 pt-3">
          <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-600">เครื่องของคุณเป็นผู้สแกนใบหน้าหรือลายนิ้วมือเอง ระบบเก็บเพียงกุญแจดิจิทัลของเครื่อง <b>ไม่เก็บภาพหรือข้อมูลใบหน้า</b> เป็นทางเลือกเสริม ยังเข้าด้วยรหัสผ่านหรือ LINE ได้ตามเดิม</p>
          {rows.length > 0 && (
            <ul className="space-y-2">
              {rows.map((r) => (
                <li key={r.id} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">✓</span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-slate-800">{r.deviceName || "อุปกรณ์"}</div>
                    <div className="text-[11px] text-slate-500">เพิ่มเมื่อ {when(r.createdAt)} · ใช้ล่าสุด {when(r.lastUsedAt)}</div>
                  </div>
                  <button type="button" className="rounded-lg px-2.5 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50" disabled={busy} onClick={() => remove(r.id)}>ลบ</button>
                </li>
              ))}
            </ul>
          )}
          {supported ? (
            <div className="space-y-3">
              <div className="text-sm font-semibold text-slate-700">เพิ่มเครื่องนี้</div>
              <label className="block text-xs font-medium text-slate-600">ชื่อเครื่อง<input className="input mt-1 w-full" maxLength={60} placeholder="เช่น iPhone ของหมอ" value={name} onChange={(e) => setName(e.target.value)} /></label>
              <label className="block text-xs font-medium text-slate-600">PIN 4 หลักของคุณ (ยืนยันก่อนเพิ่มหรือลบ)<input className="input mt-1 w-full tracking-[0.5em]" type="password" inputMode="numeric" maxLength={4} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))} /></label>
              <button type="button" className="btn-primary w-full" disabled={busy || pin.length !== 4} onClick={add}>{busy ? "กำลังดำเนินการ…" : "เพิ่มการสแกนหน้า / ลายนิ้วมือในเครื่องนี้"}</button>
            </div>
          ) : <p className="text-xs text-amber-700">เบราว์เซอร์นี้ยังไม่รองรับ Passkey — ใช้ Safari / Chrome รุ่นใหม่บนเครื่องที่มี Face ID / ลายนิ้วมือ / Windows Hello</p>}
          {msg && <div className={`rounded-xl px-3 py-2 text-xs ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{msg.text}</div>}
        </div>
      )}
    </div>
  );
}
