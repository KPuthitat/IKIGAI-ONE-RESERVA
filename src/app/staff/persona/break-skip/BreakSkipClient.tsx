"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import type { BreakSkipRow } from "@/lib/break-skip";

const STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: "รออนุมัติ", cls: "bg-amber-100 text-amber-700" },
  approved: { label: "อนุมัติแล้ว", cls: "bg-emerald-100 text-emerald-700" },
  rejected: { label: "ไม่อนุมัติ", cls: "bg-rose-100 text-rose-700" }
};

export default function BreakSkipClient({
  rows, today, todayBreak, yesterday, yesterdayBreak, hasActiveBranch
}: {
  rows: BreakSkipRow[];
  today: string;
  todayBreak: { start: string; end: string } | null;
  yesterday: string;
  yesterdayBreak: { start: string; end: string } | null;
  hasActiveBranch: boolean;
}) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [day, setDay] = useState<"today" | "yesterday">("today");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Local pre-check (server enforces authoritatively): before the break starts?
  const nowMin = (() => { const b = new Date(Date.now() + 7 * 3600_000); return b.getUTCHours() * 60 + b.getUTCMinutes(); })();
  const breakStartMin = todayBreak ? Number(todayBreak.start.slice(0, 2)) * 60 + Number(todayBreak.start.slice(3, 5)) : null;
  const selDate = day === "today" ? today : yesterday;
  const selBreak = day === "today" ? todayBreak : yesterdayBreak;
  const approvedSel = rows.find((r) => r.work_date === selDate && r.status === "approved");
  const tooLate = day === "today" && breakStartMin != null && nowMin >= breakStartMin;
  // Late today / yesterday = backdated: needs a reason; server checks the 24h window.
  const backdated = day === "yesterday" || tooLate;
  const reasonOk = !backdated || reason.trim().length >= 5;
  // A pending request can be re-filed (edit the reason); only an approved one locks.
  const canRequest = hasActiveBranch && !!selBreak && !approvedSel;

  async function submit() {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(apiUrl("/api/persona/break-skip-requests"), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason: reason.trim() || undefined, date: day })
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok) {
        setMsg({ ok: true, text: backdated ? "ส่งคำขอย้อนหลังแล้ว รอหัวหน้าอนุมัติ" : "ส่งคำขอแล้ว รอหัวหน้าอนุมัติ" });
        setReason("");
        router.refresh();
      } else {
        const text = j.error === "already_approved" ? "วันนี้ได้รับอนุมัติแล้ว"
          : j.error === "no_break" ? "วันนี้ไม่มีเวลาพักให้ยกเลิก"
          : j.error === "reason_required" ? "ขอย้อนหลังต้องใส่เหตุผล (อย่างน้อย 5 ตัวอักษร)"
          : j.error === "not_worked" ? "ไม่พบการลงเวลาทำงานของวันนั้น"
          : j.error === "not_today" ? "ขอล่วงหน้าไม่ได้ — ขอได้เฉพาะวันนี้หรือย้อนหลัง"
          : j.error === "pay_cycle_closed" ? "เกินรอบจ่ายแล้ว — บริษัทไม่จ่ายย้อนหลัง จึงขอไม่ได้"
          : j.error === "no_active_branch" ? "ยังไม่ได้เลือกสาขา"
          : "ส่งคำขอไม่สำเร็จ ลองใหม่อีกครั้ง";
        setMsg({ ok: false, text });
      }
    } catch {
      setMsg({ ok: false, text: "เชื่อมต่อไม่ได้ ลองใหม่อีกครั้ง" });
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-4">
      <div className="card space-y-3">
        <h2 className="font-bold text-slate-800 text-sm">ยื่นคำขอ</h2>
        <div className="flex gap-2 text-xs">
          {(["today", "yesterday"] as const).map((d) => (
            <button key={d} type="button" onClick={() => { setDay(d); setMsg(null); }}
              className={`rounded-full px-3 py-1 font-semibold ${day === d ? "bg-slate-800 text-white" : "border border-slate-300 text-slate-600"}`}>
              {d === "today" ? `วันนี้ (${today})` : `เมื่อวาน (${yesterday})`}
            </button>
          ))}
        </div>
        {!hasActiveBranch ? (
          <p className="text-sm text-slate-500">ยังไม่ได้เลือกสาขา — กรุณาลงเวลาเข้างานก่อน</p>
        ) : !selBreak ? (
          <p className="text-sm text-slate-500">{day === "today" ? "วันนี้" : "เมื่อวาน"}ไม่มีเวลาพักในตารางเวร จึงไม่ต้องขอ</p>
        ) : (
          <>
            <p className="text-sm text-slate-600">
              เวลาพัก: <b className="tabular-nums">{selBreak.start}–{selBreak.end}</b>
              {backdated && <span className="block text-amber-700 mt-1">ขอย้อนหลัง — ต้องใส่เหตุผล และต้องมีการกดเข้างานวันนั้น</span>}
              {approvedSel && <span className="block text-emerald-600 mt-1">ได้รับอนุมัติแล้ว</span>}
            </p>
            <div>
              <label className="label">{backdated ? "เหตุผล (จำเป็น)" : "เหตุผล (ถ้ามี)"}</label>
              <textarea className="input" rows={2} value={reason} onChange={(e) => setReason(e.target.value)}
                disabled={busy || !canRequest} placeholder="เช่น งานเยอะ อยากทำต่อเนื่อง" maxLength={500} />
            </div>
            {msg && <p className={`text-sm ${msg.ok ? "text-emerald-600" : "text-rose-600"}`}>{msg.text}</p>}
            <div className="flex justify-end">
              <button type="button" disabled={busy || !canRequest || !reasonOk} onClick={submit}
                className="text-sm px-4 py-2 rounded-lg bg-brand text-white font-medium disabled:opacity-40">
                {busy ? "กำลังส่ง…" : "ขอทำงานช่วงพัก"}
              </button>
            </div>
          </>
        )}
      </div>

      <div className="card overflow-x-auto">
        <h2 className="font-bold text-slate-800 text-sm mb-2">คำขอของฉัน</h2>
        {rows.length === 0 ? (
          <p className="text-sm text-slate-400 py-4 text-center">ยังไม่มีคำขอ</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-500 border-b border-slate-200">
                <th className="py-2 pr-3">วันที่</th>
                <th className="py-2 pr-3">เวลาพักที่ขอไม่พัก</th>
                <th className="py-2 pr-3">เหตุผล</th>
                <th className="py-2 pr-3">สถานะ</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-slate-100 last:border-0 align-top">
                  <td className="py-2 pr-3 whitespace-nowrap tabular-nums text-slate-700">{r.work_date}{r.is_backdated ? <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">ย้อนหลัง</span> : null}</td>
                  <td className="py-2 pr-3 whitespace-nowrap tabular-nums text-slate-600">{r.break_label ?? "—"}</td>
                  <td className="py-2 pr-3 text-slate-600">
                    {r.reason ?? "—"}
                    {r.decision_note && <span className="block text-[11px] text-slate-400 mt-0.5">หมายเหตุ: {r.decision_note}</span>}
                  </td>
                  <td className="py-2 pr-3">
                    <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${STATUS[r.status].cls}`}>
                      {STATUS[r.status].label}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
