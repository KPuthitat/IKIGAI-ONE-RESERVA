"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";

export default function ReleaseButton({ ym, mode, released }: { ym: string; mode: "monthly" | "each"; released: "monthly" | "each" | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function call(next: "monthly" | "each" | null) {
    const msg = next ? "ตรวจตัวเลขแล้ว และต้องการเปิดให้พนักงานดาวน์โหลด 50 ทวิ ของตัวเองสำหรับเดือนนี้ ตามรูปแบบที่เลือกอยู่ใช่หรือไม่" : "ปิดการดาวน์โหลดของพนักงานสำหรับเดือนนี้ใช่หรือไม่";
    if (!window.confirm(msg)) return;
    setBusy(true); setErr(null);
    const r = await fetch(apiUrl("/api/admin/persona/wht-certs/release"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ym, mode: next }) });
    setBusy(false);
    if (!r.ok) { setErr("ดำเนินการไม่สำเร็จ"); return; }
    router.refresh();
  }
  const mismatch = released != null && released !== mode;
  return (
    <div className="flex items-center gap-2 flex-wrap">
      {released && <span className="tag tag-ok">เปิดให้พนักงานดาวน์โหลดแล้ว ({released === "monthly" ? "รวมทั้งเดือน" : "ทุกครั้งที่จ่าย"})</span>}
      <button type="button" onClick={() => call(mode)} disabled={busy} className={released ? "btn-secondary" : "btn-primary"}>{released ? (mismatch ? "เปลี่ยนเป็นรูปแบบที่เลือกอยู่" : "เปิดซ้ำ (อัปเดต)") : "เปิดให้พนักงานดาวน์โหลด"}</button>
      {released && <button type="button" onClick={() => call(null)} disabled={busy} className="btn-secondary">ปิดการดาวน์โหลด</button>}
      {err && <span className="text-xs text-rose-600">{err}</span>}
    </div>
  );
}
