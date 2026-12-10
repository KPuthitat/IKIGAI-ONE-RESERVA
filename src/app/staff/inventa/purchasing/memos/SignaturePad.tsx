"use client";

import { useEffect, useRef, useState } from "react";
import { apiUrl } from "@/lib/url";

// Draw a signature with a finger or mouse (or upload a photo of one — owner 2026-12-09); it is saved once to the person's profile (PNG) and used every time they sign a memo.
export default function SignaturePad({ current, onSaved, onClose }: { current: string | null; onSaved: () => void; onClose: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [empty, setEmpty] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const c = ref.current!, ctx = c.getContext("2d")!;
    const ratio = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    c.width = c.clientWidth * ratio; c.height = c.clientHeight * ratio;
    ctx.scale(ratio, ratio); ctx.lineWidth = 2.4; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#0f172a";
  }, []);
  const pos = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const down = (e: React.PointerEvent) => { drawing.current = true; ref.current!.setPointerCapture(e.pointerId); const ctx = ref.current!.getContext("2d")!; const p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + 0.01, p.y + 0.01); ctx.stroke(); setEmpty(false); };
  const move = (e: React.PointerEvent) => { if (!drawing.current) return; const ctx = ref.current!.getContext("2d")!; const p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); };
  const up = () => { drawing.current = false; };
  const clear = () => { const c = ref.current!; c.getContext("2d")!.clearRect(0, 0, c.width, c.height); setEmpty(true); };

  // Upload a photo / scan of a signature on white paper: the paper is made transparent, the ink is cropped and centred in the box.
  async function pick(file: File | undefined) {
    if (!file) return;
    setErr(null);
    if (!file.type.startsWith("image/")) { setErr("เลือกไฟล์ภาพ (JPG หรือ PNG) เท่านั้น"); return; }
    try {
      const bmp = await createImageBitmap(file);
      const k = Math.min(1, 900 / bmp.width, 400 / bmp.height);
      const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
      const t = document.createElement("canvas"); t.width = w; t.height = h;
      const tc = t.getContext("2d", { willReadFrequently: true })!;
      tc.fillStyle = "#fff"; tc.fillRect(0, 0, w, h); tc.drawImage(bmp, 0, 0, w, h);
      const d = tc.getImageData(0, 0, w, h), px = d.data;
      let x0 = w, y0 = h, x1 = -1, y1 = -1;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4, lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
        const a = lum >= 225 ? 0 : lum <= 150 ? 255 : Math.round(((225 - lum) / 75) * 255);
        px[i + 3] = a;
        if (a > 40) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
      if (x1 < 0) { setErr("ไม่พบลายเซ็นในภาพ — ใช้ภาพที่เซ็นบนกระดาษขาว ถ่ายให้สว่างและชัด"); return; }
      tc.putImageData(d, 0, 0);
      const pad = 6; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
      const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
      const c = ref.current!, ctx = c.getContext("2d")!;
      const W = c.clientWidth, H = c.clientHeight;
      ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, c.width, c.height); ctx.restore();
      const f = Math.min((W - 24) / cw, (H - 24) / ch, 1.5);
      ctx.drawImage(t, x0, y0, cw, ch, (W - cw * f) / 2, (H - ch * f) / 2, cw * f, ch * f);
      setEmpty(false);
    } catch { setErr("เปิดภาพนี้ไม่ได้ ลองไฟล์ JPG หรือ PNG"); }
  }
  const fileRef = useRef<HTMLInputElement>(null);

  async function save() {
    setBusy(true); setErr(null);
    try {
      const image = ref.current!.toDataURL("image/png");
      if (image.length > 300_000) { setErr("ภาพใหญ่เกินไป — วาดใหม่ให้เล็กลง หรือใช้ภาพที่ชัดและพื้นกระดาษเรียบ"); return; }
      const r = await fetch(apiUrl("/api/admin/memos/signature"), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) { setErr(j.message ?? "บันทึกลายเซ็นไม่สำเร็จ"); return; }
      onSaved();
    } catch { setErr("เชื่อมต่อไม่สำเร็จ ลองอีกครั้ง"); } finally { setBusy(false); }
  }
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center p-3" role="dialog" aria-modal="true" aria-label="ตั้งลายเซ็น">
      <div className="w-full max-w-lg bg-white rounded-2xl p-4 space-y-3 shadow-xl">
        <div className="font-bold text-slate-800">ลายเซ็นของฉัน</div>
        <p className="text-sm text-slate-600">วาดลายเซ็นในกรอบด้านล่าง ระบบเก็บไว้ในโปรไฟล์ของท่านและใช้ทุกครั้งที่ลงลายมือชื่อในบันทึกข้อความ (ทุกครั้งต้องยืนยันด้วย PIN) วาดใหม่เมื่อไรก็ได้</p>
        {current && <div className="text-xs text-slate-500">ลายเซ็นปัจจุบัน: {/* eslint-disable-next-line @next/next/no-img-element */}<img src={current} alt="ลายเซ็นปัจจุบัน" className="inline-block h-10 align-middle border border-slate-200 rounded bg-white ml-1" /></div>}
        <canvas ref={ref} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} className="w-full h-44 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 touch-none" aria-label="พื้นที่วาดลายเซ็น" />
        {err && <div role="alert" className="text-sm text-rose-700">{err}</div>}
        <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
        <p className="text-xs text-slate-500">เซ็นไม่สวย? เซ็นบนกระดาษขาวด้วยปากกาสีเข้ม ถ่ายรูปหรือสแกน แล้วอัปโหลด — ระบบตัดพื้นกระดาษให้โปร่งใสและจัดให้อยู่กลางกรอบ</p>
        <div className="flex flex-wrap gap-2 justify-end">
          <button type="button" className="btn-secondary min-h-[44px] px-4" onClick={() => fileRef.current?.click()}>อัปโหลดรูปลายเซ็น</button>
          <button type="button" className="btn-secondary min-h-[44px] px-4" onClick={clear}>ล้าง</button>
          <button type="button" className="btn-secondary min-h-[44px] px-4" onClick={onClose}>ปิด</button>
          <button type="button" className="btn-primary min-h-[44px] px-5" disabled={busy || empty} onClick={save}>{busy ? "กำลังบันทึก…" : "บันทึกลายเซ็น"}</button>
        </div>
      </div>
    </div>
  );
}
