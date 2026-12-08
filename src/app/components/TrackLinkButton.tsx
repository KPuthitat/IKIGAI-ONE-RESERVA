"use client";

// "Copy the track-and-trace link" (owner 2026-12-08): makes the signed public link for one PR / memo and copies it, so the requester can send it to everyone involved.
import { useState } from "react";
import { apiUrl } from "@/lib/url";

export default function TrackLinkButton({ prId, memoId }: { prId?: number; memoId?: number }) {
  const [msg, setMsg] = useState<{ text: string; url?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = prId ? `p${prId}` : memoId ? `m${memoId}` : null;
  if (!key) return null;
  async function make() {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(apiUrl("/api/admin/purchase-flow/link"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) { setMsg({ text: j.message ?? "สร้างลิงก์ไม่สำเร็จ" }); return; }
      let copied = false; try { await navigator.clipboard.writeText(j.url); copied = true; } catch { /* shown below */ }
      setMsg({ url: j.url, text: copied ? `คัดลอกลิงก์แล้ว (ใช้ได้ ${j.days} วัน) ส่งให้ผู้เกี่ยวข้องได้เลย` : `ลิงก์ (ใช้ได้ ${j.days} วัน) — คัดลอกด้านล่าง` });
    } catch { setMsg({ text: "เชื่อมต่อไม่สำเร็จ" }); } finally { setBusy(false); }
  }
  return (
    <div className="space-y-1">
      <button type="button" className="btn-secondary text-sm" disabled={busy} onClick={make}>คัดลอกลิงก์ติดตาม (Track &amp; trace)</button>
      {msg && <div className="text-xs rounded-lg bg-emerald-50 text-emerald-800 px-3 py-2 break-all">{msg.text}{msg.url && <div className="mt-1 font-mono select-all">{msg.url}</div>}</div>}
    </div>
  );
}
