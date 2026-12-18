"use client";

import { useState } from "react";
import { post, upload } from "../../shared";
import type { XrayMatch } from "@/lib/health-report/xray-match";

const STATUS_TH: Record<XrayMatch["status"], string> = {
  ready: "พร้อมแนบ", replace: "แนบแทนไฟล์เดิม", no_person: "ไม่พบคนจากชื่อไฟล์", ambiguous: "ชื่อไฟล์ตรงกับหลายคน หรือมีไฟล์ซ้ำของคนเดียวกัน",
  no_order: "คนนี้ไม่มีรายการเอกซเรย์ทรวงอกในรอบนี้", locked: "ผลตรวจสอบแล้ว แนบเพิ่มไม่ได้", bad_type: "รองรับเฉพาะ PDF, JPG, PNG, WEBP"
};
const OK = new Set<XrayMatch["status"]>(["ready", "replace"]);

export default function XrayBulk({ roundId }: { roundId: number }) {
  const [files, setFiles] = useState<File[]>([]);
  const [matches, setMatches] = useState<XrayMatch[] | null>(null);
  const [done, setDone] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function pick(list: FileList | null) {
    const fs = Array.from(list ?? []);
    setFiles(fs); setMatches(null); setDone({}); setMsg(null);
    if (fs.length === 0) return;
    setBusy(true);
    const r = await post("xray-match", { roundId, names: fs.map((f) => f.name) });
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: r.message ?? "ไม่สำเร็จ" }); return; }
    setMatches(r.matches as XrayMatch[]);
  }

  async function attach() {
    if (!matches) return;
    setBusy(true); setMsg(null);
    let okN = 0, failN = 0;
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i];
      if (!OK.has(m.status) || m.orderId == null || done[m.name] === "ok") continue;
      const r = await upload(m.orderId, files[i]);
      if (r.ok) { okN++; setDone((d) => ({ ...d, [m.name]: "ok" })); }
      else { failN++; setDone((d) => ({ ...d, [m.name]: r.message ?? "ไม่สำเร็จ" })); }
    }
    setBusy(false);
    setMsg({ ok: failN === 0, text: `แนบแล้ว ${okN} ไฟล์${failN ? ` · ไม่สำเร็จ ${failN} ไฟล์ (ดูรายการด้านล่าง)` : ""}` });
  }

  const ready = matches?.filter((m) => OK.has(m.status)).length ?? 0;
  return (
    <section className="card space-y-3">
      <h2 className="font-bold text-slate-800">3. แนบไฟล์เอกซเรย์ทรวงอกหลายไฟล์พร้อมกัน</h2>
      <p className="text-xs text-slate-500">
        ตั้งชื่อไฟล์ให้มีรหัสผู้รับการตรวจ (เช่น AHC69-0001.pdf) หรือรหัสพนักงาน หรือชื่อ-นามสกุล (เช่น สมชาย ใจดี.jpg) ระบบจับคู่จากชื่อไฟล์และแสดงให้ตรวจก่อนแนบ
        รับ PDF, JPG, PNG, WEBP ไฟล์ละไม่เกิน 12 MB คนที่ผลตรวจสอบแล้วจะแนบเพิ่มไม่ได้
      </p>
      {msg && <div className={`rounded-lg px-4 py-2 text-sm border ${msg.ok ? "bg-emerald-50 text-emerald-800 border-emerald-200" : "bg-rose-50 text-rose-800 border-rose-200"}`}>{msg.text}</div>}
      <input type="file" multiple accept="application/pdf,image/jpeg,image/png,image/webp" className="input w-full" onChange={(e) => pick(e.target.files)} />
      {matches && (
        <>
          <div className="overflow-x-auto"><table className="data-table is-compact w-full">
            <thead><tr><th>ไฟล์</th><th>เจ้าของผล</th><th>สถานะ</th></tr></thead>
            <tbody>{matches.map((m) => (
              <tr key={m.name}>
                <td className="break-all">{m.name}</td>
                <td>{m.who ?? "—"}</td>
                <td>{done[m.name] === "ok" ? <span className="pill pill-emerald">แนบแล้ว</span> : done[m.name] ? <span className="pill pill-amber">{done[m.name]}</span> : <span className={`pill ${OK.has(m.status) ? (m.status === "replace" ? "pill-amber" : "pill-emerald") : "pill-slate"}`}>{STATUS_TH[m.status]}</span>}</td>
              </tr>))}</tbody>
          </table></div>
          <button type="button" className="btn-primary min-h-[44px] px-4" disabled={busy || ready === 0} onClick={attach}>{busy ? "กำลังแนบ…" : `แนบไฟล์ที่พร้อม ${ready} ไฟล์`}</button>
        </>
      )}
    </section>
  );
}
