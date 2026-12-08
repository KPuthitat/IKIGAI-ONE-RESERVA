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

  useEffect(() => {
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
    <div className="card space-y-3">
      <div>
        <h2 className="text-base font-bold text-slate-800">Passkey · เข้าสู่ระบบด้วยการสแกนหน้า / ลายนิ้วมือ</h2>
        <p className="text-xs text-slate-500">เครื่องของคุณเป็นผู้สแกนใบหน้าหรือลายนิ้วมือเอง ระบบเก็บเพียงกุญแจดิจิทัลของเครื่อง <b>ไม่เก็บภาพหรือข้อมูลใบหน้า</b> · เป็นทางเลือกเสริม ยังเข้าด้วยรหัสผ่านหรือ LINE ได้ตามเดิม</p>
      </div>
      {rows.length > 0 && (
        <ul className="divide-y divide-slate-100 text-sm">
          {rows.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-2 py-2">
              <div><div className="font-medium text-slate-800">{r.deviceName || "อุปกรณ์"}</div><div className="text-[11px] text-slate-400">เพิ่มเมื่อ {when(r.createdAt)} · ใช้ล่าสุด {when(r.lastUsedAt)}</div></div>
              <button type="button" className="text-xs text-rose-600 underline" disabled={busy} onClick={() => remove(r.id)}>ลบ</button>
            </li>
          ))}
        </ul>
      )}
      {supported ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-slate-600">ชื่อเครื่อง<input className="input !py-1 text-sm block" maxLength={60} placeholder="เช่น iPhone ของหมอ" value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="text-xs text-slate-600">PIN ของคุณ<input className="input !py-1 text-sm block w-28" type="password" inputMode="numeric" maxLength={4} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))} /></label>
          <button type="button" className="btn-secondary text-sm" disabled={busy || pin.length !== 4} onClick={add}>เพิ่มการสแกนหน้า/ลายนิ้วมือในเครื่องนี้</button>
        </div>
      ) : <p className="text-xs text-amber-700">เบราว์เซอร์นี้ยังไม่รองรับ Passkey — ใช้ Safari / Chrome รุ่นใหม่บนเครื่องที่มี Face ID / ลายนิ้วมือ / Windows Hello</p>}
      {msg && <div className={`text-xs rounded-lg px-3 py-2 ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{msg.text}</div>}
    </div>
  );
}
