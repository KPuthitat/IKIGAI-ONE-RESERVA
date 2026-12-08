"use client";

// Period selector (สัปดาห์ / เดือน / ปี) + previous / next, pinned at the TOP of the daybook (owner 2026-12-08). Changing the period keeps the scroll
// position (router.push with scroll:false) — it used to jump to the top of the page every time.
import { useTransition } from "react";
import { useRouter } from "next/navigation";

type LedgerPeriod = "week" | "month" | "year";
const PERIOD_LABEL: Record<LedgerPeriod, string> = { week: "สัปดาห์", month: "เดือน", year: "ปี" };
const TH_MON_FULL = ["", "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];

function shiftAnchor(anchor: string, period: LedgerPeriod, dir: 1 | -1): string {
  const [y, m, d] = anchor.split("-").map(Number);
  if (period === "year") return `${y + dir}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  if (period === "month") {
    const nd = new Date(Date.UTC(y, m - 1 + dir, 15));
    return `${nd.getUTCFullYear()}-${String(nd.getUTCMonth() + 1).padStart(2, "0")}-15`;
  }
  return new Date(Date.UTC(y, m - 1, d) + dir * 7 * 86400_000).toISOString().slice(0, 10);
}
function isoWeekNo(isoDate: string): number {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - ((dt.getUTCDay() + 6) % 7) + 3);
  const firstThu = new Date(Date.UTC(dt.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((dt.getTime() - firstThu.getTime()) / 86400000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
}
function weekDateRange(start: string, end: string): string {
  const [sy, sm, sd] = start.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  const beS = `พ.ศ. ${sy + 543}`, beE = `พ.ศ. ${ey + 543}`;
  if (sy === ey && sm === em) return `${sd} – ${ed} ${TH_MON_FULL[sm]} ${beE}`;
  if (sy === ey) return `${sd} ${TH_MON_FULL[sm]} – ${ed} ${TH_MON_FULL[em]} ${beE}`;
  return `${sd} ${TH_MON_FULL[sm]} ${beS} – ${ed} ${TH_MON_FULL[em]} ${beE}`;
}

export default function PeriodNav({ period, anchor, start, end }: { period: LedgerPeriod; anchor: string; start: string; end: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  function go(p: LedgerPeriod, a: string) {
    const q = new URLSearchParams({ period: p, anchor: a });
    startTransition(() => router.push(`/admin/accounta/daybook?${q.toString()}`, { scroll: false }));
  }
  return (
    <div className="card py-3 space-y-3">
      <div className="flex items-center justify-center gap-1">
        {(["week", "month", "year"] as LedgerPeriod[]).map((p) => (
          <button key={p} type="button" disabled={pending} onClick={() => go(p, anchor)}
            className={`text-sm px-3 py-1.5 rounded-md border ${period === p ? "bg-brand text-white border-brand" : "border-slate-300 text-slate-600 hover:bg-slate-50"}`}>
            {PERIOD_LABEL[p]}
          </button>
        ))}
      </div>
      <div className={`flex items-center justify-center gap-5 ${pending ? "opacity-60" : ""}`}>
        <button type="button" onClick={() => go(period, shiftAnchor(anchor, period, -1))} disabled={pending} aria-label="ก่อนหน้า"
          className="w-9 h-9 rounded-full border border-slate-300 text-slate-500 flex items-center justify-center hover:bg-brand hover:text-white hover:border-brand transition disabled:opacity-40">←</button>
        {period === "month" ? (
          <div className="text-center min-w-[7rem]">
            <div className="text-4xl font-bold text-slate-800 tracking-tight tabular-nums leading-none">{anchor.slice(5, 7)}</div>
            <div className="text-xs text-slate-500 leading-none mt-0.5">{TH_MON_FULL[Number(anchor.slice(5, 7))]} พ.ศ. {Number(anchor.slice(0, 4)) + 543}</div>
          </div>
        ) : period === "year" ? (
          <div className="text-center min-w-[7rem]"><div className="text-4xl font-bold text-slate-800 tracking-tight tabular-nums leading-none">พ.ศ. {Number(anchor.slice(0, 4)) + 543}</div></div>
        ) : (
          <div className="text-center">
            <div className="text-2xl font-bold text-slate-800 tracking-tight leading-none whitespace-nowrap">สัปดาห์ที่ {isoWeekNo(start)}</div>
            <div className="text-xs text-slate-500 leading-none mt-1">{weekDateRange(start, end)}</div>
          </div>
        )}
        <button type="button" onClick={() => go(period, shiftAnchor(anchor, period, 1))} disabled={pending} aria-label="ถัดไป"
          className="w-9 h-9 rounded-full border border-slate-300 text-slate-500 flex items-center justify-center hover:bg-brand hover:text-white hover:border-brand transition disabled:opacity-40">→</button>
      </div>
    </div>
  );
}
