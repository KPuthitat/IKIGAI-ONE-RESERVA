"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import { humanizeApiError } from "@/lib/error-messages";

type Pending = { id: number; branch: string; delegate: string; note: string; requestedAt: string };
type Today = { id: number; branch: string; delegate: string; validDate: string };

export default function DelegationsClient({ initialPending, initialToday }: { initialPending: Pending[]; initialToday: Today[] }) {
  const router = useRouter();
  const [pins, setPins] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function act(id: number, action: "acknowledge" | "decline" | "revoke") {
    setBusy(id); setMsg(null);
    try {
      const res = await fetch(apiUrl("/api/admin/accounta/purchasing-delegations"), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, id, pin: pins[id] ?? "" })
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { setMsg({ ok: false, text: humanizeApiError(j, "ไม่สำเร็จ") }); return; }
      setMsg({ ok: true, text: action === "acknowledge" ? "รับทราบแล้ว — พนักงานคีย์ใบขอซื้อได้ถึงเที่ยงคืนวันนี้" : action === "decline" ? "แจ้งว่ายังไม่รับทราบแล้ว" : "ยกเลิกการรับทราบแล้ว" });
      router.refresh();
    } catch { setMsg({ ok: false, text: "เชื่อมต่อไม่สำเร็จ ลองใหม่อีกครั้ง" }); }
    finally { setBusy(null); }
  }

  return (
    <div className="space-y-4">
      {msg && <div className={`text-sm rounded-lg px-3 py-2 ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{msg.text}</div>}

      <div className="card space-y-3">
        <h2 className="font-semibold text-slate-800">รอรับทราบ ({initialPending.length})</h2>
        {initialPending.length === 0 && <p className="text-sm text-slate-500">ไม่มีคำขอที่รอรับทราบ</p>}
        {initialPending.map((d) => (
          <div key={d.id} className="rounded-lg border border-slate-200 p-3 space-y-2">
            <div className="text-sm"><b>{d.delegate}</b> · {d.branch} <span className="text-slate-400">· ขอเมื่อ {d.requestedAt}</span></div>
            {d.note && <div className="text-xs text-slate-500">หมายเหตุ: {d.note}</div>}
            <div className="flex items-center gap-2 flex-wrap">
              <input type="password" inputMode="numeric" maxLength={4} placeholder="PIN 4 หลักของคุณ" className="input !w-40"
                value={pins[d.id] ?? ""} onChange={(e) => setPins((p) => ({ ...p, [d.id]: e.target.value.replace(/\D/g, "").slice(0, 4) }))} />
              <button className="btn btn-primary text-sm" disabled={busy === d.id || (pins[d.id] ?? "").length !== 4} onClick={() => act(d.id, "acknowledge")}>รับทราบ</button>
              <button className="btn btn-secondary text-sm" disabled={busy === d.id} onClick={() => act(d.id, "decline")}>ไม่รับทราบ</button>
            </div>
          </div>
        ))}
      </div>

      <div className="card space-y-2">
        <h2 className="font-semibold text-slate-800">ที่รับทราบแล้ววันนี้ ({initialToday.length})</h2>
        {initialToday.length === 0 && <p className="text-sm text-slate-500">ยังไม่มี</p>}
        {initialToday.map((d) => (
          <div key={d.id} className="flex items-center justify-between gap-2 text-sm">
            <span><b>{d.delegate}</b> · {d.branch} <span className="text-slate-400">· มีผลถึงเที่ยงคืน {d.validDate}</span></span>
            <button className="text-rose-600 underline text-xs" disabled={busy === d.id} onClick={() => act(d.id, "revoke")}>ยกเลิก</button>
          </div>
        ))}
      </div>
    </div>
  );
}
