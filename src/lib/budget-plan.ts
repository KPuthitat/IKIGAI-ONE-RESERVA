// Budget plan by the 100% rule (owner 2026-12-09).
//   sales of the month = 100% = profit target (default 20%) + COG + COL + every other operating cost
// Each cost line is a PERCENT of the month's sales. The percent is set once as the default for the whole year and may be overridden
// for a single month (like the sales target). The baht budget is computed = percent × the month's sales base:
//   past month → the sales actually booked · current month → the run-rate forecast (cumulative sales ÷ selling days × selling days of the
//   month; before any sales, the target) · future month → the sales target.
// CapEx and loan repayments sit outside the rule (they are not operating cost), as in the 100% rule bar.
import { getDb } from "./db";
import { BE_EXCLUDED_CODES, COL_CODES, listCategories, salesRevenueInRange, spendInRange } from "./accounta-db";
import { computeRunRateForecast, closedWeekdaysOf, listClosedDates } from "./purchase-quota";
import { effectiveMonthlyTarget } from "./sales-target";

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

/** Set (pct) or clear (null) one percent. scope = 'YYYY' (whole-year default) or 'YYYY-MM' (that month only). */
export function setPlanPct(branchId: number, scope: string, key: string, pct: number | null): void {
  if (!/^\d{4}(-(0[1-9]|1[0-2]))?$/.test(scope)) throw new Error("bad_scope");
  if (key !== PROFIT_KEY && !planLines().some((l) => l.key === key)) throw new Error("bad_key");
  const db = getDb();
  if (pct == null) { db.prepare("DELETE FROM budget_plan_pct WHERE branch_id = ? AND scope = ? AND key = ?").run(branchId, scope, key); return; }
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw new Error("bad_pct");
  db.prepare("INSERT INTO budget_plan_pct (branch_id, scope, key, pct, updated_at) VALUES (?,?,?,?, datetime('now')) ON CONFLICT(branch_id, scope, key) DO UPDATE SET pct = excluded.pct, updated_at = excluded.updated_at").run(branchId, scope, key, round2(pct));
}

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
function actualByKey(branchId: number, ym: string): Record<string, number> {
  const [y, m] = ym.split("-").map(Number);
  const last = `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
  const codeOf = new Map(listCategories().map((c) => [c.name, c]));
  const out: Record<string, number> = {};
  for (const r of spendInRange({ branchId, start: `${ym}-01`, end: last })) {
    const c = codeOf.get(r.cat);
    if (r.capex) continue;
    const key = c ? planKeyOfCategory(c) : `cat:${r.cat || "(ไม่ระบุหมวด)"}`;
    if (key == null) continue;
    out[key] = round2((out[key] ?? 0) + r.amt);
  }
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
