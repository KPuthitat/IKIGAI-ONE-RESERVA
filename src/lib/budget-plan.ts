// Budget plan by the 100% rule (owner 2026-12-09).
//   sales of the month = 100% = profit target (default 20%) + COG + COL + every other operating cost
// Each cost line is a PERCENT of the month's sales. The percent is set once as the default for the whole year and may be overridden
// for a single month (like the sales target). The baht budget is computed = percent × the month's sales base:
//   past month → the sales actually booked · current month → the run-rate forecast (cumulative sales ÷ selling days × selling days of the
//   month; before any sales, the target) · future month → the sales target.
// CapEx and loan repayments sit outside the rule (they are not operating cost), as in the 100% rule bar.
import { accruedLabour } from "./cost-pending";
import { getDb } from "./db";
import { BE_EXCLUDED_CODES, COL_CODES, listCategories, salesRevenueInRange, spendInRange } from "./accounta-db";
import { computeRunRateForecast, closedWeekdaysOf, listClosedDates } from "./purchase-quota";
import { effectiveMonthlyTarget } from "./sales-target";
import { presetOf, slotOfLine, PRESET_PROFIT_PCT, BUSINESS_TYPES, type BusinessType } from "./budget-presets";

export const PROFIT_KEY = "__profit";
export const PROFIT_DEFAULT_PCT = 20;
const round2 = (n: number) => Math.round(n * 100) / 100;
const ymOf = (year: number, m: number) => `${year}-${String(m).padStart(2, "0")}`;

export type PlanLine = { key: string; label: string; kind: "cog" | "col" | "other"; /** from the 100% rule target (ceiling), used until a percent is set here */ fallbackPct: number | null };

/** The cost lines of the plan, in the order of the 100% rule: COG, COL, then every other operating category. */
export function planLines(): PlanLine[] {
  const cats = listCategories();
  const lines: PlanLine[] = [];
  const gd = cats.find((c) => c.code === "GD"), lb = cats.find((c) => c.code === "LB");
  lines.push({ key: "COG", label: "ต้นทุนสินค้า (COG)", kind: "cog", fallbackPct: gd?.target_pct_max ?? null });
  lines.push({ key: "COL", label: "ค่าแรง (COL)", kind: "col", fallbackPct: lb?.target_pct_max ?? null });
  for (const c of cats) {
    const code = c.code ?? "";
    if (code === "GD" || COL_CODES.has(code) || BE_EXCLUDED_CODES.has(code)) continue;
    lines.push({ key: `cat:${c.name}`, label: c.name, kind: "other", fallbackPct: c.target_pct_max ?? null });
  }
  return lines;
}
/** Which plan line does a category belong to (null = outside the rule: CapEx / loans). */
export function planKeyOfCategory(c: { code: string | null; name: string }): string | null {
  const code = c.code ?? "";
  if (code === "GD") return "COG";
  if (COL_CODES.has(code)) return "COL";
  if (BE_EXCLUDED_CODES.has(code)) return null;
  return `cat:${c.name}`;
}

export type PlanPcts = { defaults: Record<string, number>; months: Record<string, Record<string, number>> };
export function getPlanPcts(branchId: number, year: number): PlanPcts {
  const out: PlanPcts = { defaults: {}, months: {} };
  const rows = getDb().prepare("SELECT scope, key, pct FROM budget_plan_pct WHERE branch_id = ? AND substr(scope,1,4) = ?").all(branchId, String(year)) as Array<{ scope: string; key: string; pct: number }>;
  for (const r of rows) { if (r.scope.length === 4) out.defaults[r.key] = r.pct; else (out.months[r.scope] ??= {})[r.key] = r.pct; }
  return out;
}

/** The percent in force for a month: its own override, else the year's default, else (cost lines) the 100% rule target, (profit) 20%. */
export function pctFor(plan: PlanPcts, lines: PlanLine[], ym: string, key: string): { pct: number | null; source: "month" | "year" | "rule" | "none" } {
  const m = plan.months[ym]?.[key];
  if (m != null) return { pct: m, source: "month" };
  const d = plan.defaults[key];
  if (d != null) return { pct: d, source: "year" };
  if (key === PROFIT_KEY) return { pct: PROFIT_DEFAULT_PCT, source: "rule" };
  const f = lines.find((l) => l.key === key)?.fallbackPct ?? null;
  return f != null ? { pct: f, source: "rule" } : { pct: null, source: "none" };
}

/**
 * What the owner has put down for a month: month overrides and year defaults (profit counts as 20% until set). Lines with no number of their own are NOT counted — the
 * rule-target fallbacks are only ceilings to show, so the first number typed is never refused because of them. This is what the 100% ceiling is checked against.
 */
export function explicitTotalPct(branchId: number, ym: string): number {
  const lines = planLines(), plan = getPlanPcts(branchId, Number(ym.slice(0, 4)));
  let t = 0;
  for (const k of [PROFIT_KEY, ...lines.map((l) => l.key)]) t += plan.months[ym]?.[k] ?? plan.defaults[k] ?? (k === PROFIT_KEY ? PROFIT_DEFAULT_PCT : 0);
  return round2(t);
}
/** Sum of every percent in force for a month (cost lines + profit target), rule-target fallbacks included — what the table shows. */
export function monthTotalPct(branchId: number, ym: string): number {
  const lines = planLines(), plan = getPlanPcts(branchId, Number(ym.slice(0, 4)));
  let t = 0;
  for (const k of [PROFIT_KEY, ...lines.map((l) => l.key)]) t += pctFor(plan, lines, ym, k).pct ?? 0;
  return round2(t);
}
const monthsOfScope = (scope: string): string[] => (scope.length === 4 ? Array.from({ length: 12 }, (_, i) => ymOf(Number(scope), i + 1)) : [scope]);
export class PlanOver100 extends Error { constructor(public ym: string, public total: number) { super("over_100"); } }

/**
 * Set (pct) or clear (null) one percent. scope = 'YYYY' (whole-year default) or 'YYYY-MM' (that month only).
 * The plan may never go OVER 100% (owner 2026-12-10): a change that takes a month's own numbers above 100% — and raises the total — is refused. Lowering is always
 * allowed, so a plan that is already over can be fixed step by step.
 */
export function setPlanPct(branchId: number, scope: string, key: string, pct: number | null): void {
  if (!/^\d{4}(-(0[1-9]|1[0-2]))?$/.test(scope)) throw new Error("bad_scope");
  if (key !== PROFIT_KEY && !planLines().some((l) => l.key === key)) throw new Error("bad_key");
  if (pct != null && (!Number.isFinite(pct) || pct < 0 || pct > 100)) throw new Error("bad_pct");
  const db = getDb();
  const months = monthsOfScope(scope);
  db.transaction(() => {
    const before = months.map((ym) => explicitTotalPct(branchId, ym));
    if (pct == null) db.prepare("DELETE FROM budget_plan_pct WHERE branch_id = ? AND scope = ? AND key = ?").run(branchId, scope, key);
    else db.prepare("INSERT INTO budget_plan_pct (branch_id, scope, key, pct, updated_at) VALUES (?,?,?,?, datetime('now')) ON CONFLICT(branch_id, scope, key) DO UPDATE SET pct = excluded.pct, updated_at = excluded.updated_at").run(branchId, scope, key, round2(pct));
    months.forEach((ym, i) => { const after = explicitTotalPct(branchId, ym); if (after > 100.005 && after > before[i] + 0.004) throw new PlanOver100(ym, after); });
  })();
}

// ── business type + starting set ───────────────────────────────────────────────────────────────────────────────────────────────────────
export function getBusinessType(branchId: number): BusinessType | null {
  const r = getDb().prepare("SELECT business_type FROM budget_plan_profile WHERE branch_id = ?").get(branchId) as { business_type: string } | undefined;
  return (presetOf(r?.business_type)?.type ?? null) as BusinessType | null;
}
export function setBusinessType(branchId: number, type: string | null): void {
  const db = getDb();
  if (type == null) { db.prepare("DELETE FROM budget_plan_profile WHERE branch_id = ?").run(branchId); return; }
  if (!presetOf(type)) throw new Error("bad_type");
  db.prepare("INSERT INTO budget_plan_profile (branch_id, business_type) VALUES (?,?) ON CONFLICT(branch_id) DO UPDATE SET business_type = excluded.business_type").run(branchId, type);
}
/**
 * Put the starting set of a kind of business into a year's DEFAULT percents (profit target 20% + the cost lines; a line the set does not name gets 0%). Month overrides
 * are left alone and reported, so nothing the owner typed by hand is thrown away. Remembers the branch's business type.
 */
export function applyPreset(branchId: number, year: number, type: string): { total: number; overriddenMonths: string[] } {
  const p = presetOf(type);
  if (!p) throw new Error("bad_type");
  const db = getDb(), lines = planLines();
  db.transaction(() => {
    const put = (key: string, pct: number) => db.prepare("INSERT INTO budget_plan_pct (branch_id, scope, key, pct, updated_at) VALUES (?,?,?,?, datetime('now')) ON CONFLICT(branch_id, scope, key) DO UPDATE SET pct = excluded.pct, updated_at = excluded.updated_at").run(branchId, String(year), key, pct);
    put(PROFIT_KEY, PRESET_PROFIT_PCT);
    for (const l of lines) { const slot = slotOfLine(l); put(l.key, slot ? p.pcts[slot] : 0); }
    setBusinessType(branchId, type);
  })();
  const overridden = Object.keys(getPlanPcts(branchId, year).months);
  return { total: monthTotalPct(branchId, ymOf(year, 1)), overriddenMonths: overridden };
}
export const businessTypeOptions = () => BUSINESS_TYPES.map((b) => ({ type: b.type, label: b.label, hint: b.hint }));

export type SalesBasis = { ym: string; basis: number; source: "actual" | "forecast" | "target" | "none"; target: number; actualToDate: number };
/** The sales a month's percentages are applied to (see the header). `today` = YYYY-MM-DD Bangkok. */
export function salesBasis(branchId: number, ym: string, today: string): SalesBasis {
  const { target } = effectiveMonthlyTarget(branchId, ym);
  const [y, m] = ym.split("-").map(Number);
  const last = `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
  const curYm = today.slice(0, 7);
  if (ym > curYm) return { ym, basis: target, source: target > 0 ? "target" : "none", target, actualToDate: 0 };
  const sold = salesRevenueInRange({ branchId, start: `${ym}-01`, end: ym < curYm ? last : today });
  if (ym < curYm) return { ym, basis: round2(sold), source: "actual", target, actualToDate: round2(sold) };
  const rr = computeRunRateForecast(today, sold, closedWeekdaysOf(branchId), listClosedDates(branchId, ym));
  if (rr.forecast != null) return { ym, basis: rr.forecast, source: "forecast", target, actualToDate: round2(sold) };
  return { ym, basis: target, source: target > 0 ? "target" : "none", target, actualToDate: round2(sold) };
}

export type PlanCell = { pct: number | null; source: "month" | "year" | "rule" | "none"; budget: number | null; actual: number };
export type PlanMonth = { ym: string; basis: SalesBasis; cells: Record<string, PlanCell>; profit: PlanCell; totalPct: number; unallocatedPct: number };
export type PlanTable = { year: number; lines: PlanLine[]; pcts: PlanPcts; months: PlanMonth[] };

/** Actual spend of one month by plan line (the same attribution as the 100% rule bar). */
export function actualByKey(branchId: number, ym: string, throughIso?: string): Record<string, number> {
  const [y, m] = ym.split("-").map(Number);
  const monthEnd = `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
  const last = throughIso && throughIso >= `${ym}-01` && throughIso < monthEnd ? throughIso : monthEnd;   // month to date when a day is given
  const codeOf = new Map(listCategories().map((c) => [c.name, c]));
  const out: Record<string, number> = {};
  for (const r of spendInRange({ branchId, start: `${ym}-01`, end: last })) {
    const c = codeOf.get(r.cat);
    if (r.capex) continue;
    const key = c ? planKeyOfCategory(c) : `cat:${r.cat || "(ไม่ระบุหมวด)"}`;
    if (key == null) continue;
    out[key] = round2((out[key] ?? 0) + r.amt);
  }
  // Labour in REAL TIME (owner 2026-12-11): what has been paid for the days worked so far counts now — from the time clock — instead of waiting for the payroll
  // round to be posted to ACCOUNTA. Posted rounds are already above; this adds the unposted rounds and the days no round covers yet. Never beyond today.
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const lab = accruedLabour({ branchIds: [branchId], start: `${ym}-01`, end: last, today: throughIso && throughIso < today ? throughIso : today });
  if (lab.total > 0) out.COL = round2((out.COL ?? 0) + lab.total);
  return out;
}

export function planTable(branchId: number, year: number, today: string): PlanTable {
  const lines = planLines(), pcts = getPlanPcts(branchId, year);
  const months: PlanMonth[] = [];
  for (let m = 1; m <= 12; m++) {
    const ym = ymOf(year, m), basis = salesBasis(branchId, ym, today), actual = ym <= today.slice(0, 7) ? actualByKey(branchId, ym) : {};
    const cells: Record<string, PlanCell> = {};
    let total = 0;
    const mk = (key: string): PlanCell => {
      const p = pctFor(pcts, lines, ym, key);
      if (p.pct != null) total += p.pct;
      return { pct: p.pct, source: p.source, budget: p.pct != null ? round2((p.pct / 100) * basis.basis) : null, actual: actual[key] ?? 0 };
    };
    for (const l of lines) cells[l.key] = mk(l.key);
    const profit = mk(PROFIT_KEY);
    months.push({ ym, basis, cells, profit: { ...profit, actual: 0 }, totalPct: round2(total), unallocatedPct: round2(100 - total) });
  }
  return { year, lines, pcts, months };
}

/** The year's budget of a plan line = the sum of its 12 monthly budgets (null when no percent is in force for any month). */
export function annualBudgetOfKey(branchId: number, year: number, key: string, today: string): number | null {
  const lines = planLines(), pcts = getPlanPcts(branchId, year);
  let sum = 0, any = false;
  for (let m = 1; m <= 12; m++) {
    const ym = ymOf(year, m), p = pctFor(pcts, lines, ym, key);
    if (p.pct == null) continue;
    any = true; sum += (p.pct / 100) * salesBasis(branchId, ym, today).basis;
  }
  return any ? round2(sum) : null;
}

/** True when the plan has a percent of its own (year default or month override) for the line — then the OPEX budget is derived from it. */
export function hasExplicitPct(branchId: number, year: number, key: string): boolean {
  const p = getPlanPcts(branchId, year);
  return p.defaults[key] != null || Object.values(p.months).some((m) => m[key] != null);
}
