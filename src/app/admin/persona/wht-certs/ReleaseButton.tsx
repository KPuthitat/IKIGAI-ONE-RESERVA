"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";

export default function ReleaseButton({ year, released }: { year: number; released: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function flip() {
    const msg = released ? "ปิดการดาวน์โหลดของพนักงานสำหรับปีนี้ใช่หรือไม่" : "ตรวจตัวเลขแล้ว และต้องการเปิดให้พนักงานดาวน์โหลด 50 ทวิ ของตัวเองสำหรับปีนี้ใช่หรือไม่";
    if (!window.confirm(msg)) return;
    setBusy(true); setErr(null);
    const r = await fetch(apiUrl("/api/admin/persona/wht-certs/release"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ year, released: !released }) });
    setBusy(false);
    if (!r.ok) { setErr("ดำเนินการไม่สำเร็จ"); return; }
    router.refresh();
  }
  return (
    <div className="flex items-center gap-2">
      {released && <span className="tag tag-ok">เปิดให้พนักงานดาวน์โหลดแล้ว</span>}
      <button type="button" onClick={flip} disabled={busy} className={released ? "btn-secondary" : "btn-primary"}>{released ? "ปิดการดาวน์โหลด" : "เปิดให้พนักงานดาวน์โหลด"}</button>
      {err && <span className="text-xs text-rose-600">{err}</span>}
    </div>
  );
}
