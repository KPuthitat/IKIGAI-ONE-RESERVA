"use client";

import { fmtMoney } from "@/lib/format";
import type { Item } from "./types";

// Who changed what, newest first — shown to everyone who can open the request.
export default function EditHistory({ edits }: { edits: Array<{ id: number; editedByName: string; note: string; fields?: string; oldTotal: number; newTotal: number; createdAt: string; before: Item[]; after: Item[] }> }) {
  if (!edits.length) return null;
  return (
    <details className="rounded-xl border border-amber-200 bg-amber-50/50 px-3 py-2 text-sm">
      <summary className="cursor-pointer font-semibold text-amber-900">ประวัติการแก้ไข ({edits.length})</summary>
      <ul className="mt-2 space-y-3">
        {edits.map((e) => (
          <li key={e.id} className="space-y-1 border-t border-amber-200 pt-2 first:border-0 first:pt-0">
            <div className="text-slate-800"><b>{e.editedByName}</b> · {e.createdAt} · ฿{fmtMoney(e.oldTotal)} → <b>฿{fmtMoney(e.newTotal)}</b></div>
            {e.fields && <div className="text-slate-600">แก้ไข: {e.fields}</div>}
            <div className="text-slate-600">เหตุผล: {e.note}</div>
            <div className="grid gap-2 text-xs sm:grid-cols-2">
              <div><div className="font-semibold text-slate-500">ก่อนแก้</div>{e.before.map((i) => <div key={i.lineNo}>{i.description} · {i.qty} × {fmtMoney(i.unitPrice)}</div>)}</div>
              <div><div className="font-semibold text-slate-500">หลังแก้</div>{e.after.map((i) => <div key={i.lineNo}>{i.description} · {i.qty} × {fmtMoney(i.unitPrice)}</div>)}</div>
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}
