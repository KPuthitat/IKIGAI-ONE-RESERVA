"use client";

import { useState } from "react";
import { apiUrl } from "@/lib/url";

const TONES = ["bg-sky-100 text-sky-700", "bg-emerald-100 text-emerald-700", "bg-violet-100 text-violet-700", "bg-amber-100 text-amber-700", "bg-rose-100 text-rose-700", "bg-teal-100 text-teal-700"];

/** A person's profile photo, or a coloured circle with their initial when there is none (owner 2026-12-17). `photo` = the version stamp from the server (null = no photo). */
export default function StaffAvatar({ userId, photo, name, size = 40, className = "" }: { userId: number; photo?: string | null; name: string; size?: number; className?: string }) {
  const [broken, setBroken] = useState(false);
  const initial = Array.from(name.replace(/^(นาย|นางสาว|นาง|น\.ส\.|Mr\.?|Mrs\.?|Ms\.?)\s*/i, "").trim())[0] ?? "?";
  const tone = TONES[(userId >>> 0) % TONES.length];
  const box = { width: size, height: size, fontSize: Math.round(size * 0.42) };
  if (photo && !broken) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={apiUrl(`/api/persona/photo/${userId}?v=${encodeURIComponent(photo)}`)} alt={name} width={size} height={size} loading="lazy" onError={() => setBroken(true)}
      className={`shrink-0 rounded-full object-cover ring-1 ring-slate-200 ${className}`} style={{ width: size, height: size }} />;
  }
  return <span aria-hidden className={`inline-grid shrink-0 place-items-center rounded-full font-bold ${tone} ${className}`} style={box}>{initial}</span>;
}
