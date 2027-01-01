"use client";
// Correction requests for a published roster (owner 2027-01-02): the admin files them (from the roster when a removal is refused), a super admin approves with PIN or rejects.
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import type { FixRequest } from "@/lib/roster-fix";

const STATUS_TH: Record<string, string> = { pending: "รออนุมัติ", approved: "อนุมัติแล้ว", rejected: "ไม่อนุมัติ", cancelled: "ยกเลิกแล้ว" };

export function FixAsk({ ctx, onDone, onClose }: { ctx: { date: string; positionId: number; kind: "clear" | "replace"; userId?: number; shiftCodeId?: number }; onDone: () => void; onClose: () => void }) {
  const [reason, setReason] = useState(""); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  async function send() {
    setBusy(true); setErr(null);
    try {
      const res = await fetch(apiUrl("/api/admin/persona/roster/fix"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "request", date: ctx.date, position_id: ctx.positionId, kind: ctx.kind, user_id: ctx.userId, shift_code_id: ctx.shiftCodeId, reason }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setErr(j.message ?? j.error ?? "ส่งคำขอไม่สำเร็จ"); return; }
      onDone();
    } finally { setBusy(false); }
  }
  return (
    <div className="mx-auto max-w-xl space-y-2 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
      <div className="font-semibold">ตารางเดือนนี้ประกาศแล้ว ผู้ดูแลสาขาแก้ช่อง {ctx.date} เองไม่ได้ ส่งคำขอให้ super admin พิจารณาได้</div>
      <textarea className="input min-h-[80px] w-full" placeholder="เหตุผลที่ต้องแก้ เช่น ลงผิดคน (อย่างน้อย 5 ตัวอักษร)" value={reason} onChange={(e) => setReason(e.target.value)} />
      {err && <div className="text-rose-700">✗ {err}</div>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary min-h-[44px] px-5" disabled={busy || reason.trim().length < 5} onClick={send}>ส่งคำขอให้ super admin</button>
        <button type="button" className="btn-secondary min-h-[44px] px-5" onClick={onClose}>ปิด</button>
      </div>
    </div>
  );
}

export default function FixRequests({ refreshKey = 0 }: { refreshKey?: number }) {
  const router = useRouter();
  const [rows, setRows] = useState<FixRequest[]>([]); const [isSuper, setIsSuper] = useState(false);
  const [note, setNote] = useState<Record<number, string>>({}); const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    const j = await fetch(apiUrl("/api/admin/persona/roster/fix")).then((r) => r.json()).catch(() => null);
    if (j?.ok) { setRows(j.requests as FixRequest[]); setIsSuper(!!j.isSuper); }
  }, []);
  useEffect(() => { void load(); }, [load, refreshKey]);
  async function post(body: Record<string, unknown>) {
    setBusy(true); setErr(null);
    try {
      const res = await fetch(apiUrl("/api/admin/persona/roster/fix"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setErr(j.message ?? j.error ?? "ไม่สำเร็จ"); return; }
      await load(); router.refresh();
    } finally { setBusy(false); }
  }
  const pending = rows.filter((r) => r.status === "pending");
  const recent = rows.filter((r) => r.status !== "pending").slice(0, 5);
  if (rows.length === 0) return null;
  const line = (r: FixRequest) => r.action === "clear" ? `ถอน ${r.fromName ?? "-"} ออก` : `เปลี่ยน ${r.fromName ?? "-"} เป็น ${r.newName ?? "-"} (${r.newShiftCode ?? "-"})`;
  return (
    <section className="card space-y-3" aria-label="คำขอแก้ไขตารางงานที่ประกาศแล้ว">
      <h2 className="text-lg font-bold text-slate-800">คำขอแก้ไขตารางงานที่ประกาศแล้ว</h2>
      {err && <div className="text-sm text-rose-600">✗ {err}</div>}
      {pending.length === 0 && <div className="text-sm text-slate-500">ไม่มีคำขอที่รออนุมัติ</div>}
      {isSuper && pending.length > 0 && <input className="input w-40" type="password" inputMode="numeric" placeholder="PIN ของท่าน" value={pin} onChange={(e) => setPin(e.target.value)} aria-label="PIN" />}
      <ul className="space-y-2">
        {pending.map((r) => (
          <li key={r.id} className="space-y-1 rounded-2xl border border-amber-200 bg-amber-50/60 p-3 text-sm">
            <div className="font-semibold text-slate-800">{r.branchName} · {r.date} · {r.positionTitle}</div>
            <div>{line(r)} <span className="text-slate-500">· ผู้ขอ {r.requestedByName}</span></div>
            <div className="text-slate-600">เหตุผล: {r.reason}</div>
            {isSuper ? (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <input className="input min-w-0 flex-1" placeholder="หมายเหตุ (จำเป็นถ้าไม่อนุมัติ)" value={note[r.id] ?? ""} onChange={(e) => setNote({ ...note, [r.id]: e.target.value })} />
                <button type="button" className="btn-primary min-h-[44px] px-4" disabled={busy || !pin} onClick={() => post({ action: "decide", id: r.id, approve: true, note: note[r.id] ?? "", pin })}>อนุมัติและแก้ตาราง</button>
                <button type="button" className="btn-secondary min-h-[44px] px-4" disabled={busy} onClick={() => post({ action: "decide", id: r.id, approve: false, note: note[r.id] ?? "" })}>ไม่อนุมัติ</button>
              </div>
            ) : <button type="button" className="btn-sm is-ghost !text-rose-600" disabled={busy} onClick={() => post({ action: "cancel", id: r.id })}>ยกเลิกคำขอ</button>}
          </li>
        ))}
      </ul>
      {recent.length > 0 && (
        <div className="space-y-1 border-t border-slate-100 pt-2 text-xs text-slate-500">
          {recent.map((r) => <div key={r.id}>{r.date} · {r.branchName} · {line(r)} — {STATUS_TH[r.status]}{r.decisionNote ? ` (${r.decisionNote})` : ""}</div>)}
        </div>
      )}
    </section>
  );
}
