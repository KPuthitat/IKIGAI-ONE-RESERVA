"use client";

// Pairing of the POS payment names with the ACCOUNTA income channels (owner 2026-12-08) — what the per-payment check compares. A saved choice wins over the guess.
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

type Row = { posName: string; channel: string | null; how: "saved" | "exact" | "guess" | "none" | "ignore" };
const HOW: Record<Row["how"], string> = { saved: "ตั้งไว้แล้ว", exact: "ชื่อตรงกัน", guess: "ระบบเดาให้", none: "ยังไม่มีคู่", ignore: "ไม่เทียบ" };

export default function PaymentMap({ rows, channels }: { rows: Row[]; channels: string[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  async function save(posName: string, value: string) {
    setErr(null); setBusy(posName);
    const channel = value === "__auto__" ? null : value === "__ignore__" ? "" : value;
    try {
      const r = await fetch("/api/reporta/payment-map", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ posName, channel }) });
      if (!r.ok) throw new Error("save_failed");
      start(() => router.refresh());
    } catch { setErr("บันทึกไม่สำเร็จ ลองอีกครั้ง"); } finally { setBusy(null); }
  }
  if (rows.length === 0) return null;
  return (
    <div className="card space-y-2">
      <div className="text-sm font-bold text-slate-800">จับคู่ประเภทการชำระของ POS กับช่องทางรายรับของ ACCOUNTA</div>
      <p className="text-[11px] text-slate-500">ใช้เทียบยอดรายประเภทการชำระ ระบบเดาให้จากชื่อ ถ้าไม่ถูกเลือกช่องทางที่ถูกต้องได้เลย ผลจะใช้กับทุกวันของสาขานี้</p>
      <div className="space-y-1.5">
        {rows.map((r) => {
          const value = r.how === "ignore" ? "__ignore__" : r.how === "saved" ? (r.channel ?? "__auto__") : "__auto__";
          return (
            <div key={r.posName} className="flex items-center gap-2 text-sm flex-wrap">
              <span className="w-56 truncate font-semibold text-slate-700" title={r.posName}>{r.posName}</span>
              <span className="text-slate-400">→</span>
              <select disabled={busy === r.posName || pending} value={value} onChange={(e) => save(r.posName, e.target.value)} className="input !py-1 text-sm min-w-[12rem]">
                <option value="__auto__">{r.how === "saved" ? "ให้ระบบเดา" : r.channel ? `${r.channel} (${HOW[r.how]})` : "ยังไม่มีคู่ — เลือกช่องทาง"}</option>
                {channels.map((c) => <option key={c} value={c}>{c}</option>)}
                <option value="__ignore__">ไม่เทียบรายการนี้</option>
              </select>
              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${r.how === "none" ? "bg-amber-100 text-amber-700" : r.how === "saved" ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>{HOW[r.how]}</span>
            </div>
          );
        })}
      </div>
      {err && <p className="text-xs text-rose-600">{err}</p>}
    </div>
  );
}
