// Client-safe pure rule: is an OT request in ADVANCE or BACKDATED? (owner 2026-12-09)
export type OtKind = "before" | "after" | "break";
export type OtTiming = "advance" | "backdated";

const toMin = (x: string | null | undefined): number | null => {
  const m = x ? /^(\d{2}):(\d{2})/.exec(x) : null;
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** Pure timing rule (also used by the form to label a request live). */
export function otTiming(args: {
  kind: OtKind; workDate: string; todayBkk: string; nowMinutes: number;
  from: string | null; until: string | null; shiftStart: string | null; breakStart: string | null;
}): OtTiming {
  if (args.workDate < args.todayBkk) return "backdated";
  if (args.workDate > args.todayBkk) return "advance";
  const m = toMin;
  if (args.kind === "after") { const u = m(args.until); return u != null && u <= args.nowMinutes ? "backdated" : "advance"; }
  if (args.kind === "before") { const s = m(args.shiftStart) ?? m(args.from); return s != null && args.nowMinutes >= s ? "backdated" : "advance"; }
  const b = m(args.breakStart); return b != null && args.nowMinutes >= b ? "backdated" : "advance";
}

