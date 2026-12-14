"use client";

import { apiUrl } from "@/lib/url";
import type { PrStatus, View } from "./types";

// The purchase flow as a bar (owner 2026-12-14): where this document is, and one clear button to the next step's page. Same on every step so nobody hunts for the menu.
const STEPS = ["ใบขอซื้อ", "อนุมัติ", "ใบสั่งซื้อ", "รับสินค้า", "นำเข้า ACCOUNTA"] as const;
const PAGE: Record<View, { path: string; label: string }> = {
  pr: { path: "/staff/inventa/purchasing/requests", label: "ใบขอซื้อ" },
  po: { path: "/staff/inventa/purchasing/orders", label: "ใบสั่งซื้อ (PO)" },
  gr: { path: "/staff/inventa/purchasing/receipts", label: "บันทึกรับสินค้า" }
};

/** Which step is current, which page does the next step live on, and what to tell the person. */
function where(status: PrStatus): { current: number; next: View | "flow" | null; hint: string; nextLabel?: string } {
  switch (status) {
    case "draft": return { current: 0, next: null, hint: "ใบร่าง — ตรวจรายการแล้วส่งอนุมัติเมื่อพร้อม" };
    case "submitted": return { current: 1, next: null, hint: "รอผู้อนุมัติพิจารณา" };
    case "approved": return { current: 2, next: "po", hint: "อนุมัติแล้ว — ออกใบสั่งซื้อให้ผู้ขาย", nextLabel: "ไปออกใบสั่งซื้อ (PO)" };
    case "ordered": return { current: 3, next: "gr", hint: "สั่งซื้อแล้ว — เมื่อสินค้ามาถึงให้บันทึกรับสินค้า", nextLabel: "ไปบันทึกรับสินค้า" };
    case "received": return { current: 4, next: "gr", hint: "รับสินค้าแล้ว — เมื่อบิลมาให้นำเข้า ACCOUNTA", nextLabel: "ไปนำเข้า ACCOUNTA" };
    case "closed": return { current: 5, next: "flow", hint: "ครบทุกขั้นตอนแล้ว", nextLabel: "ดูการติดตามการจัดซื้อ" };
    default: return { current: -1, next: null, hint: status === "rejected" ? "ใบขอซื้อนี้ไม่ได้รับอนุมัติ" : "ใบขอซื้อนี้ถูกยกเลิก" };
  }
}

export default function NextStepBar({ prId, status, view }: { prId: number; status: PrStatus; view: View }) {
  const w = where(status);
  if (w.current < 0) return <div className="rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-600">{w.hint}</div>;
  const href = w.next === "flow" ? apiUrl("/staff/inventa/purchasing/flow") : w.next && w.next !== view ? apiUrl(`${PAGE[w.next].path}?pr=${prId}`) : null;
  return (
    <div className="space-y-3 rounded-2xl border border-violet-200 bg-gradient-to-br from-violet-50 to-teal-50 p-3 sm:p-4" aria-label="ขั้นตอนการจัดซื้อ">
      <ol className="flex items-start" aria-label="ความคืบหน้า">
        {STEPS.map((label, i) => {
          const done = i < w.current, now = i === w.current;
          return (
            <li key={label} className="relative flex min-w-0 flex-1 flex-col items-center text-center" aria-current={now ? "step" : undefined}>
              {i > 0 && <span aria-hidden className={`absolute right-1/2 top-3.5 h-0.5 w-full ${i <= w.current ? "bg-teal-500" : "bg-slate-200"}`} />}
              <span className={`relative z-10 grid h-7 w-7 place-items-center rounded-full text-xs font-bold ${done ? "bg-teal-500 text-white" : now ? "bg-violet-700 text-white ring-4 ring-violet-200" : "bg-white text-slate-400 ring-1 ring-slate-200"}`}>{done ? "✓" : i + 1}</span>
              <span className={`mt-1 px-0.5 text-[10px] leading-tight sm:text-xs ${now ? "font-bold text-violet-800" : done ? "text-teal-700" : "text-slate-400"}`}>{label}</span>
            </li>
          );
        })}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-sm text-slate-700">{w.hint}</p>
        {href && (
          <a href={href} className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl bg-violet-700 px-5 text-sm font-bold text-white shadow-sm hover:bg-violet-800 active:scale-[.98] sm:w-auto">
            {w.nextLabel} <span aria-hidden>›</span>
          </a>
        )}
      </div>
    </div>
  );
}
