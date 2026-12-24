"use client";

import { useEffect, useMemo, useRef, useState } from "react";

export type SearchOption = { value: string; label: string; hint?: string };

// A select you can type into (owner 2026-12-24: a plain dropdown of hundreds of suppliers is too hard to scan). Tap → a search box and the matching
// options; the first row clears the choice (`allLabel`). Matches anywhere in the label or hint, ignoring case and spaces.
export default function SearchSelect({ value, onChange, options, allLabel, placeholder = "พิมพ์เพื่อค้นหา", className, buttonClassName, ariaLabel }: {
  value: string; onChange: (v: string) => void; options: SearchOption[]; allLabel?: string; placeholder?: string; className?: string; buttonClassName?: string; ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const wrap = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const picked = options.find((o) => o.value === value);
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, "");

  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const away = (e: MouseEvent | TouchEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away); document.addEventListener("touchstart", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("touchstart", away); document.removeEventListener("keydown", esc); };
  }, [open]);

  const hits = useMemo(() => { const n = norm(q); return n ? options.filter((o) => norm(`${o.label} ${o.hint ?? ""}`).includes(n)) : options; }, [q, options]);
  const choose = (v: string) => { onChange(v); setOpen(false); setQ(""); };

  return (
    <div ref={wrap} className={`relative ${className ?? ""}`}>
      <button type="button" aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel} onClick={() => setOpen((o) => !o)}
        className={`input flex w-full items-center justify-between gap-2 text-left ${buttonClassName ?? ""}`}>
        <span className={`min-w-0 truncate ${picked ? "" : "text-slate-500"}`}>{picked ? picked.label : (allLabel ?? "เลือก")}</span>
        <svg aria-hidden viewBox="0 0 20 20" className="h-4 w-4 shrink-0 text-slate-400" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 8l5 5 5-5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-1 w-full min-w-[16rem] max-w-[90vw] rounded-2xl border border-slate-200 bg-white p-2 shadow-xl">
          <input ref={input} className="input w-full !py-1.5 text-sm" placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off"
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (hits.length === 1) choose(hits[0].value); } }} />
          <ul role="listbox" className="mt-2 max-h-64 overflow-y-auto">
            {allLabel != null && !q.trim() && (
              <li><button type="button" role="option" aria-selected={!value} className={`block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-slate-50 ${!value ? "font-semibold text-brand" : "text-slate-600"}`} onClick={() => choose("")}>{allLabel}</button></li>
            )}
            {hits.map((o) => (
              <li key={o.value}><button type="button" role="option" aria-selected={o.value === value} className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-slate-50 ${o.value === value ? "bg-brand/5 font-semibold text-brand" : "text-slate-800"}`} onClick={() => choose(o.value)}>
                <span className="min-w-0 break-words">{o.label}</span>{o.hint && <span className="shrink-0 text-xs text-slate-400">{o.hint}</span>}
              </button></li>
            ))}
            {hits.length === 0 && <li className="px-3 py-3 text-sm text-slate-500">ไม่พบรายการที่ค้นหา</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
