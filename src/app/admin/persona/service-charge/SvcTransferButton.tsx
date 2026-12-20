"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

// ปุ่ม "ทำรายการแล้ว" รายคน (owner 2026-12-20) — เครื่องหมายว่าคีย์รายการโอนบน SCB Anywhere แล้ว ไม่กระทบยอดเงิน.
export default function SvcTransferButton({
  userId, yearMonth, done, doneByName, canEdit
}: {
  userId: number;
  yearMonth: string;
  done: boolean;
  doneByName?: string | null;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);

  async function set(next: boolean) {
    if (busy) return;
    setBusy(true);
    setErr(false);
    try {
      const res = await fetch("/api/admin/persona/service-charge/transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: userId, year_month: yearMonth, done: next })
      });
      if (!res.ok) throw new Error();
      router.refresh();
    } catch {
      setErr(true);
    } finally {
      // the row keeps this component mounted across the refresh, so it must not stay "busy" (a stuck "…")
      setBusy(false);
    }
  }

  // Reviewed → green ✓ badge; click to un-mark (only if this admin may edit).
  if (done) {
    return (
      <span className="inline-flex items-center gap-1">
        <button type="button" onClick={canEdit ? () => set(false) : undefined} disabled={busy || !canEdit}
          className={`text-[10px] px-1.5 py-0.5 rounded bg-sky-100 text-sky-700 font-bold whitespace-nowrap ${canEdit ? "hover:bg-sky-200" : ""} disabled:opacity-100`}
          title={doneByName ? `ทำรายการโดย ${doneByName}${canEdit ? " · กดเพื่อยกเลิก" : ""}` : "ทำรายการแล้ว"}>
          {busy ? "…" : "✓ ทำรายการแล้ว"}
        </button>
        {err && <span className="text-[10px] text-rose-600">ลองใหม่</span>}
      </span>
    );
  }

  if (!canEdit) return null;

  return (
    <button type="button" onClick={() => set(true)} disabled={busy}
      className="text-[10px] px-1.5 py-0.5 rounded border border-slate-300 text-slate-500 hover:bg-slate-50 hover:text-slate-700 font-medium whitespace-nowrap disabled:opacity-50"
      title="ทำเครื่องหมายว่าทำรายการโอนของคนนี้บน SCB Anywhere แล้ว">
      {busy ? "…" : "ทำรายการแล้ว"}{err ? " (ลองใหม่)" : ""}
    </button>
  );
}
