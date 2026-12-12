"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";

type Result = { filename: string; kind: "invoice" | "outstanding" | "receipt" | "opd"; rangeStart: string; rangeEnd: string; settlements?: number };

// Same drag-and-drop drop zone as the restaurant POS import (owner 2026-09-27:
// "กรอบให้นำเข้าไฟล์สองระบบให้เหมือนกัน") — only the labels + the endpoint differ.
// onImported hands the host the latest imported date so it can jump the month
// browser to that data, exactly as the restaurant POS import does (owner
// 2026-09-27: "เลียนแบบให้หมด อย่าแหวกมาก").
export default function ClinicaImportClient({ onImported }: { onImported?: (target?: string) => void }) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "warn" | "err"; text: string } | null>(null);

  function addFiles(list: FileList | null) {
    if (!list?.length) return;
    const incoming = Array.from(list).filter((f) => /\.xlsx$/i.test(f.name));
    if (incoming.length === 0) { setMsg({ kind: "err", text: "รองรับเฉพาะไฟล์ .xlsx" }); return; }
    const key = (f: File) => `${f.name}\u0000${f.size}`;   // delimiter so distinct files can't collide
    setFiles((prev) => {
      const seen = new Set(prev.map(key));
      const next = [...prev];
      for (const f of incoming) if (!seen.has(key(f))) { seen.add(key(f)); next.push(f); }  // dedup within the batch too
      return next;
    });
    setMsg(null);
  }

  /** gzip a big file in the browser before sending it: a whole-year APSX report is a 35 MB .xlsx stored without compression (nginx takes 12 MB), ~3.6 MB gzipped.
 *  Falls back to the original when the browser has no CompressionStream; the server inflates ".gz" uploads. */
async function gzipForUpload(f: File): Promise<File> {
  if (f.size < 6 * 1024 * 1024 || typeof CompressionStream === "undefined") return f;
  try {
    const blob = await new Response(f.stream().pipeThrough(new CompressionStream("gzip"))).blob();
    return new File([blob], `${f.name}.gz`, { type: "application/gzip" });
  } catch { return f; }
}

// One request per file: a whole year of Invoice lines is ~14MB, and sending the
  // three exports together would also have to fit the server's total body limit.
  // Files are independent (the import is order-insensitive), and a failure names
  // the file that failed so the others are not lost.
  async function upload() {
    if (!files.length || busy) return;
    setBusy(true); setMsg(null);
    const imported: Result[] = [];
    const failed: File[] = [];
    let firstErr = "";
    let accountaErr = "";
    for (const f of files) {
      try {
        const fd = new FormData();
        fd.append("file", await gzipForUpload(f));
        const res = await fetch(apiUrl("/api/admin/reporta/clinica-import"), { method: "POST", body: fd });
        // Say what really happened (owner 2026-12-12: a 413 from nginx is an HTML page and was reported as "login expired").
        if (res.status === 413) { failed.push(f); if (!firstErr) firstErr = `${f.name}: ไฟล์ใหญ่เกินที่เซิร์ฟเวอร์รับได้ — แบ่งส่งออกเป็นช่วงสั้นลง (เช่นรายเดือน) แล้วนำเข้าทีละไฟล์`; continue; }
        if (res.status === 502 || res.status === 504) { failed.push(f); if (!firstErr) firstErr = `${f.name}: เซิร์ฟเวอร์ตอบช้าเกินไป ลองนำเข้าทีละไฟล์`; continue; }
        // A lapsed login (or an account without the REPORTA permission) is answered with a redirect to a page, which
        // fetch follows — it arrives as "200 + HTML", not as JSON. Say what happened instead of "รหัส 200".
        if (res.redirected || !(res.headers.get("content-type") ?? "").includes("json")) {
          failed.push(f);
          if (!firstErr) firstErr = res.url.includes("forbidden_module")
            ? `${f.name}: บัญชีนี้ไม่มีสิทธิ์นำเข้าข้อมูล REPORTA ของสาขานี้`
            : `${f.name}: หมดเวลาเข้าสู่ระบบ — รีเฟรชหน้า (Ctrl+F5) แล้วเข้าสู่ระบบใหม่ จากนั้นลองนำเข้าอีกครั้ง`;
          continue;
        }
        const j = await res.json().catch(() => ({}));
        if (res.ok && j.ok) {
          imported.push(...((j.imported ?? []) as Result[]));
          if (j.accounta?.error) accountaErr = String(j.accounta.error);
          continue;
        }
        failed.push(f);
        if (!firstErr) {
          firstErr = j.message ?? (res.status === 413 ? `${f.name}: ไฟล์ใหญ่เกินที่เซิร์ฟเวอร์รับได้ (ขีดจำกัด nginx)`
            : res.status === 502 || res.status === 504 ? `${f.name}: เซิร์ฟเวอร์ตอบช้าเกินไป ลองนำเข้าทีละไฟล์`
            : `${f.name}: นำเข้าไม่สำเร็จ (รหัส ${res.status})`);
        }
      } catch {
        failed.push(f);
        if (!firstErr) firstErr = `${f.name}: เชื่อมต่อไม่ได้ ลองใหม่อีกครั้ง`;
      }
    }
    if (imported.length > 0) {
      router.refresh();      // refresh server components (e.g. the imported-range hint)
      // Latest imported date → let the host jump its month browser to that data
      // (owner 2026-09-27: after import, เด้งไปเดือนที่นำเข้า).
      onImported?.(imported.map((r) => r.rangeEnd).filter(Boolean).sort().pop());
    }
    setFiles(failed);        // keep only what still needs a retry
    if (failed.length === 0) {
      // A paid receivable is the one thing a person must still act on, so it is the
      // only extra the message carries (otherwise just "นำเข้าสำเร็จ", like the POS import).
      const found = imported.reduce((n, r) => n + (r.settlements ?? 0), 0);
      if (accountaErr) {
        setMsg({ kind: "warn", text: `นำเข้าสำเร็จ แต่ส่งยอดเข้า ACCOUNTA ไม่สำเร็จ (${accountaErr}) — กด "ส่งใหม่ทั้งหมด" ในการ์ดส่งยอดเข้า ACCOUNTA` });
      } else setMsg({ kind: "ok", text: found > 0 ? `นำเข้าสำเร็จ · พบบิลค้างที่ได้รับชำระแล้ว ${found} บิล รอยืนยันวันที่รับเงิน` : "นำเข้าสำเร็จ" });
    } else {
      setMsg({ kind: "err", text: imported.length > 0 ? `นำเข้าสำเร็จ ${imported.length} ไฟล์ · ไม่สำเร็จ ${failed.length} ไฟล์ — ${firstErr}` : firstErr });
    }
    setBusy(false);
  }

  return (
    <div className="card space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h2 className="font-bold text-slate-800">นำเข้าไฟล์จาก APSX (HIS)</h2>
        <span className="text-[11px] text-slate-400">รองรับ .xlsx · Invoice / ใบเสร็จ / ค้างชำระ / OPD · นำเข้าเป็นช่วงวันแล้วเขียนทับได้</span>
      </div>
      <input ref={fileRef} type="file" accept=".xlsx" multiple className="hidden"
        onChange={(e) => addFiles(e.target.files)} />
      <div
        onClick={() => fileRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); addFiles(e.dataTransfer.files); }}
        className={`cursor-pointer rounded-2xl border-2 border-dashed px-6 py-8 text-center transition-colors ${
          dragOver ? "border-emerald-400 bg-emerald-50" : "border-slate-200 bg-slate-50/60 hover:border-emerald-300 hover:bg-emerald-50/40"
        }`}
      >
        <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
          <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 16V4m0 0L8 8m4-4l4 4M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2" />
          </svg>
        </div>
        <div className="text-sm font-semibold text-slate-700">ลากไฟล์มาวางที่นี่ หรือ <span className="text-emerald-600 underline">เลือกไฟล์</span></div>
        <div className="mt-1 text-xs text-slate-400">ไฟล์ <b>Invoice</b> · <b>ใบเสร็จ</b> · <b>ใบแจ้งหนี้ค้างชำระ</b> · <b>OPD</b> (.xlsx) — ระบบแยกประเภทและวันที่ให้เอง เลือกพร้อมกันได้ทุกไฟล์ · แนะนำนำเข้าทั้งปีทุกวัน (ไฟล์ค้างชำระไม่ลบบิลที่จ่ายแล้ว)</div>
      </div>

      {files.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {files.map((f, i) => (
            <span key={f.name + i} className="inline-flex items-center gap-1.5 rounded-full bg-white border border-slate-200 pl-3 pr-1.5 py-1 text-xs text-slate-600 shadow-sm">
              <span className="truncate max-w-[220px]">📄 {f.name}</span>
              <button type="button" onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))}
                className="flex h-4 w-4 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700">✕</button>
            </span>
          ))}
        </div>
      )}

      <div className="flex items-center gap-2 flex-wrap">
        <button type="button" onClick={upload} disabled={busy || files.length === 0}
          className="btn-primary text-sm disabled:opacity-50">{busy ? "กำลังนำเข้า…" : `นำเข้าข้อมูล${files.length ? ` (${files.length})` : ""}`}</button>
        {files.length > 0 && !busy && (
          <button type="button" onClick={() => setFiles([])} className="text-xs text-slate-400 hover:text-slate-600">ล้างรายการ</button>
        )}
      </div>

      {msg && <p className={`text-sm ${msg.kind === "ok" ? "text-emerald-600" : msg.kind === "warn" ? "text-amber-600" : "text-rose-600"}`}>{msg.text}</p>}
    </div>
  );
}
