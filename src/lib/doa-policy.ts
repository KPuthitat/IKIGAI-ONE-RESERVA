// The delegation of authority (DOA) as the owner states it (2026-12-24), in three steps:
//   1. which positions take part,
//   2. what each position may approve (bands: up to an amount, alone or together with other positions),
//   3. when the PR is over its quota, who must join — over the MAIN quota, and over the RESERVE (ceiling) quota.
// Pure data + pure functions (no database), so the settings page can preview exactly what the server will do.
import { MAX_SLOTS, normalizeRule, POSITION_TH, type Position, type Rule } from "./approval-rule";

export const DOA_POSITIONS: Position[] = ["sup", "dh", "bh", "am", "exec", "top"];   // low → high, the order of the three steps
export type Band = { upTo: number | null; with: Position[] };   // upTo null = no limit; `with` = positions that must sign too (empty = alone)
export type DoaPolicy = {
  on: Partial<Record<Position, boolean>>;
  bands: Partial<Record<Position, Band[]>>;
  overMain: Partial<Record<Position, Position[]>>;      // over the main quota: also needed
  overCeiling: Partial<Record<Position, Position[]>>;   // over the reserve quota too: also needed
  selfApprove: Partial<Record<Position, boolean>>;      // a requester holding this position may approve their OWN PR alone (otherwise someone else must sign too)
};
export type Over = "none" | "main" | "ceiling";

/** What the owner described on 2026-12-24 (shown until he saves his own): Supervisor 1,000 · Branch Manager 2,000+ · Area Manager 5,000+ · C-level 10,000+ · 20,000+ a C-level with the CEO. */
export const DEFAULT_POLICY: DoaPolicy = {
  on: { sup: true, dh: true, bh: true, am: true, exec: true, top: true },
  bands: {
    sup: [{ upTo: 1000, with: [] }], dh: [{ upTo: 2000, with: [] }], bh: [{ upTo: 5000, with: [] }], am: [{ upTo: 10000, with: [] }],
    exec: [{ upTo: 20000, with: [] }, { upTo: null, with: ["top"] }], top: [{ upTo: 20000, with: [] }, { upTo: null, with: ["exec"] }]
  },
  overMain: { sup: ["exec"], dh: ["exec"], bh: ["exec"], am: ["exec"], exec: ["exec"], top: ["exec"] },
  overCeiling: { sup: ["top"], dh: ["top"], bh: ["top"], am: ["top"], exec: ["top"], top: ["exec"] },
  selfApprove: { exec: true, top: true }
};

const isPos = (x: unknown): x is Position => typeof x === "string" && (DOA_POSITIONS as string[]).includes(x);
const posList = (x: unknown): Position[] => (Array.isArray(x) ? x.filter(isPos) : []);
const sortBands = (b: Band[]): Band[] => [...b].sort((a, c) => (a.upTo ?? Infinity) - (c.upTo ?? Infinity));

/** Clean up anything stored or posted: unknown positions dropped, numbers checked, bands sorted. Never throws. */
export function sanitizePolicy(raw: unknown): DoaPolicy {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, Record<string, unknown>>;
  const out: DoaPolicy = { on: {}, bands: {}, overMain: {}, overCeiling: {}, selfApprove: {} };
  const selfRaw = (r.selfApprove ?? DEFAULT_POLICY.selfApprove) as Record<string, unknown>;
  for (const p of DOA_POSITIONS) {
    out.on[p] = r.on?.[p] === true;
    const bands = Array.isArray(r.bands?.[p]) ? (r.bands[p] as unknown[]) : [];
    out.bands[p] = sortBands(bands.map((b) => {
      const o = (b && typeof b === "object" ? b : {}) as Record<string, unknown>;
      const n = o.upTo == null || o.upTo === "" ? null : Number(o.upTo);
      return { upTo: n != null && Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null, with: posList(o.with).slice(0, MAX_SLOTS - 1) };
    }));
    out.overMain[p] = posList(r.overMain?.[p]);
    out.overCeiling[p] = posList(r.overCeiling?.[p]);
    out.selfApprove[p] = selfRaw?.[p] === true;
  }
  return out;
}

/** Why a policy cannot be saved (null = fine). A PR of any amount must always have someone who may approve it. */
export function policyProblem(pol: DoaPolicy): string | null {
  const active = DOA_POSITIONS.filter((p) => pol.on[p]);
  if (!active.length) return "ต้องเลือกตำแหน่งอย่างน้อย 1 ตำแหน่ง";
  for (const p of active) {
    if (!(pol.bands[p] ?? []).length) return `${POSITION_TH[p]}: ยังไม่ได้กำหนดวงเงิน`;
    for (const b of pol.bands[p] ?? []) {
      if (1 + b.with.length + Math.max((pol.overMain[p] ?? []).length, (pol.overCeiling[p] ?? []).length) > MAX_SLOTS) return `ผู้ร่วมอนุมัติมากเกินไป (รวมแล้วไม่เกิน ${MAX_SLOTS} คนต่อหนึ่งใบ)`;
      if (b.with.some((w) => !pol.on[w])) return "ผู้ร่วมอนุมัติต้องเป็นตำแหน่งที่เลือกใช้ในขั้นที่ 1";
    }
    if ([...(pol.overMain[p] ?? []), ...(pol.overCeiling[p] ?? [])].some((w) => !pol.on[w])) return "ผู้ร่วมอนุมัติต้องเป็นตำแหน่งที่เลือกใช้ในขั้นที่ 1";
  }
  if (!active.some((p) => (pol.bands[p] ?? []).some((b) => b.upTo == null))) return "ต้องมีอย่างน้อย 1 ตำแหน่งที่อนุมัติได้ไม่จำกัดวงเงิน ไม่เช่นนั้นใบที่ยอดสูงมากจะไม่มีใครอนุมัติได้";
  return null;
}

/** The rule a PR of this total must meet: every active position that may approve this amount is one alternative (itself + who it needs), plus the over-quota extras. */
export function compileRule(pol: DoaPolicy, total: number, over: Over = "none"): Rule | null {
  const alts: string[] = [];
  const t = Math.round(total * 100) / 100;
  for (const p of DOA_POSITIONS) {
    if (!pol.on[p]) continue;
    const band = sortBands(pol.bands[p] ?? []).find((b) => b.upTo == null || t <= b.upTo);
    if (!band) continue;
    const extra = over === "main" ? pol.overMain[p] ?? [] : over === "ceiling" ? pol.overCeiling[p] ?? [] : [];
    const slots: Position[] = [p, ...band.with, ...extra];
    // the CEO is never asked twice, and a rule never needs more than the allowed slots
    const uniq: Position[] = [];
    for (const s of slots) if (!(s === "top" && uniq.includes("top"))) uniq.push(s);
    alts.push(uniq.slice(0, MAX_SLOTS).join("+"));
  }
  return alts.length ? normalizeRule(alts.join("|")) : null;
}

/** The amounts where the rule changes (every band ceiling) — for the preview table. */
export function breakpoints(pol: DoaPolicy): number[] {
  const s = new Set<number>();
  for (const p of DOA_POSITIONS) if (pol.on[p]) for (const b of pol.bands[p] ?? []) if (b.upTo != null) s.add(b.upTo);
  return [...s].sort((a, b) => a - b);
}

/** The highest amount a position may sign as itself (null = no limit; undefined = it is not used). */
export function limitOf(pol: DoaPolicy, p: Position): number | null | undefined {
  if (!pol.on[p]) return undefined;
  const b = pol.bands[p] ?? [];
  if (!b.length) return undefined;
  return b.some((x) => x.upTo == null) ? null : Math.max(...b.map((x) => x.upTo as number));
}
