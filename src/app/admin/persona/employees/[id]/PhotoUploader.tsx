"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import StaffAvatar from "@/app/components/StaffAvatar";

const SIDE = 480;   // the photo is cropped square and shrunk here, so what is uploaded is small (≈50-120 KB)

/** Centre-crop to a square and shrink to SIDE px as JPEG — done in the browser, before upload. */
async function shrink(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const s = Math.min(bmp.width, bmp.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = Math.min(SIDE, s);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  ctx.drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, canvas.width, canvas.height);
  return await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("encode"))), "image/jpeg", 0.85));
}

export default function PhotoUploader({ userId, name, photo }: { userId: number; name: string; photo: string | null }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function onPick(file: File | undefined) {
    if (!file) return;
    setBusy(true); setMsg(null);
    try {
      const blob = await shrink(file);
      const form = new FormData(); form.append("image", new File([blob], "photo.jpg", { type: "image/jpeg" }));
      const res = await fetch(apiUrl(`/api/admin/persona/employees/${userId}/photo`), { method: "POST", body: form });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) setMsg({ ok: false, text: j.message ?? "อัปโหลดรูปไม่สำเร็จ" });
      else { setMsg({ ok: true, text: "บันทึกรูปแล้ว" }); router.refresh(); }
    } catch { setMsg({ ok: false, text: "อ่านไฟล์รูปไม่ได้ ลองเลือกรูป JPG หรือ PNG อีกครั้ง" }); }
    finally { setBusy(false); if (input.current) input.current.value = ""; }
  }

  async function remove() {
    if (!window.confirm("ลบรูปพนักงานคนนี้?")) return;
    setBusy(true); setMsg(null);
    const res = await fetch(apiUrl(`/api/admin/persona/employees/${userId}/photo`), { method: "DELETE" });
    setBusy(false);
    if (res.ok) { setMsg({ ok: true, text: "ลบรูปแล้ว" }); router.refresh(); } else setMsg({ ok: false, text: "ลบรูปไม่สำเร็จ" });
  }

  return (
    <div className="card flex flex-wrap items-center gap-4">
      <StaffAvatar userId={userId} photo={photo} name={name} size={72} />
      <div className="min-w-0 flex-1">
        <div className="font-semibold text-slate-800">รูปพนักงาน</div>
        <p className="text-xs text-slate-500">ใช้แสดงในผังองค์กร เลือกรูปที่เห็นหน้าชัด ระบบตัดเป็นสี่เหลี่ยมจัตุรัสและย่อให้อัตโนมัติ</p>
        {msg && <p className={`mt-1 text-xs ${msg.ok ? "text-emerald-700" : "text-rose-600"}`}>{msg.text}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <input ref={input} type="file" accept="image/*" className="hidden" onChange={(e) => onPick(e.target.files?.[0])} />
        <button type="button" className="btn-secondary min-h-[44px] text-sm" disabled={busy} onClick={() => input.current?.click()}>{photo ? "เปลี่ยนรูป" : "เลือกรูป"}</button>
        {photo && <button type="button" className="btn-sm is-ghost !text-rose-600" disabled={busy} onClick={remove}>ลบรูป</button>}
      </div>
    </div>
  );
}
