// Budget boxes (owner 2026-12-10): one box per cost line of the month — budget, used so far, held by open PRs, what is left — and a PROFIT box:
//   profit box = profit target + what was saved − what was overspent  (+ any % of sales the plan has not shared out yet)
// The profit box is a VIEW of where the month's profit comes from, not money moved: real profit is still sales − real spend. A month can be CLOSED once its bills and payroll are
// in; the numbers are then locked as a snapshot. Money amounts are rounded to satang; the sales base is the forecast / real sales / target of lib/budget-plan.ts.
import { getDb, logPersonaAction } from "./db";
import { PR_SHARE_SQL } from "./purchase-quota";
import { actualByKey, getPlanPcts, pctFor, planKeyOfCategory, planLines, PROFIT_KEY, salesBasis, type SalesBasis } from "./budget-plan";

const round2 = (n: number) => Math.round(n * 100) / 100;
const COMMITTED = ["submitted", "approved", "ordered", "received"];
const monthEnd = (ym: string) => { const [y, m] = ym.split("-").map(Number); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`; };

export type BudgetBox = {
  key: string; label: string; kind: "cog" | "col" | "other";
  pct: number; budget: number; used: number; held: number; left: number;     // left = budget − used − held
  tone: "ok" | "warn" | "over";                                              // ok < 80% · warn 80–100% · over > 100% of the budget (used + held)
  usedPct: number;
};
export type ProfitBox = {
  targetPct: number; target: number; saved: number; overspent: number; unallocated: number; projected: number; projectedPct: number | null; vsTarget: number;
  /** "final" = the month is over (what was saved really was saved); "projection" = still running — the budget that is left is ASSUMED to be spent as planned. */
  mode: "final" | "projection";
  /** Budget not used so far on lines that are not over — it only becomes profit if nobody spends it before the month ends. */
  unspentSoFar: number;
};
export type BudgetBoxes = {
  branchId: number; ym: string; asOf: string; basis: SalesBasis; totalPct: number;
  boxes: BudgetBox[]; profit: ProfitBox;
  state: "live" | "closed"; closedAt: string | null; closedByName: string | null;
  warnings: string[];                  // things that make the numbers look better than they are (e.g. no payroll yet)
};

function heldByKey(branchId: number, ym: string): Record<string, number> {
  const db = getDb();
  const cats = db.prepare("SELECT code, name FROM accounta_categories WHERE active = 1").all() as Array<{ code: string | null; name: string }>;
  const out: Record<string, number> = {};
  for (const r of db.prepare(`SELECT category AS c, SUM(share) AS a FROM (${PR_SHARE_SQL}) WHERE branch_id = ? AND status IN (${COMMITTED.map(() => "?").join(",")}) AND substr(COALESCE(needed_date, created_at), 1, 7) = ? GROUP BY category`).all(branchId, ...COMMITTED, ym) as Array<{ c: string; a: number }>) {
    const cat = cats.find((x) => x.name === r.c);
    const key = cat ? planKeyOfCategory(cat) : null;
    if (key) out[key] = round2((out[key] ?? 0) + r.a);
  }
  return out;
}

/** The live boxes of a month (what the page shows for an open month). */
export function liveBoxes(branchId: number, ym: string, todayIso: string): BudgetBoxes {
  const lines = planLines(), plan = getPlanPcts(branchId, Number(ym.slice(0, 4)));
  const basis = salesBasis(branchId, ym, todayIso);
  const actual = actualByKey(branchId, ym, todayIso), held = heldByKey(branchId, ym);
  const boxes: BudgetBox[] = [];
  let totalPct = 0, saved = 0, overspent = 0;
  for (const l of lines) {
    const p = pctFor(plan, lines, ym, l.key);
    // a line with no number of its own is a box only if money was really spent on it (rule-target fallbacks are just ceilings to look at)
    const own = p.source === "month" || p.source === "year";
    const pct = own ? (p.pct as number) : 0;
    if (!own && !((actual[l.key] ?? 0) > 0) && !((held[l.key] ?? 0) > 0)) continue;
    totalPct += pct;
    const budget = round2((pct / 100) * basis.basis), used = round2(actual[l.key] ?? 0), h = round2(held[l.key] ?? 0);
    if (pct === 0 && used === 0 && h === 0) continue;   // a line the plan gives 0% and nobody spent on is not worth a box
    const spent = used + h;
    boxes.push({ key: l.key, label: l.label, kind: l.kind, pct, budget, used, held: h, left: round2(budget - spent), tone: budget <= 0 ? (spent > 0 ? "over" : "ok") : spent > budget ? "over" : spent >= budget * 0.8 ? "warn" : "ok", usedPct: budget > 0 ? Math.round((spent / budget) * 100) : (spent > 0 ? 100 : 0) });
    const d = round2(budget - used);                        // saved / overspent are measured on what was really used (held PRs are not spent yet)
    if (d >= 0) saved += d; else overspent += -d;
  }
  const profitPct = (plan.months[ym]?.[PROFIT_KEY] ?? plan.defaults[PROFIT_KEY] ?? 20);
  totalPct += profitPct;
  const target = round2((profitPct / 100) * basis.basis);
  const unalloc = totalPct < 100 ? round2(((100 - totalPct) / 100) * basis.basis) : 0;
  const finished = todayIso >= monthEnd(ym) || ym < todayIso.slice(0, 7);
  // A month still running has used only part of its budget, so what is left is NOT yet saved: assume it will be spent as planned; only what is already over counts.
  const savedCounted = finished ? round2(saved) : 0;
  const projected = round2(target + savedCounted - overspent + unalloc);
  const warnings: string[] = [];
  const col = boxes.find((b) => b.key === "COL");
  if (col && col.used <= 0 && col.budget > 0) warnings.push("ค่าแรง (COL) ยังไม่มีในระบบ — ยังไม่ได้ลงบัญชีรอบเงินเดือนของเดือนนี้ งบค่าแรงจึงดูเหลือเต็ม และกำไรคาดการณ์สูงกว่าความเป็นจริง");
  if (!(basis.basis > 0)) warnings.push("ยังไม่มีฐานยอดขาย (ไม่มียอดขายและไม่ได้ตั้งเป้ายอดขาย) — ตั้งเป้ายอดขายที่หน้าแผนงบประมาณก่อน");
  if (totalPct > 100.005) warnings.push(`รวม % ของแผนเกิน 100% (${round2(totalPct)}%) — ปรับที่หน้าแผนงบประมาณ`);
  return {
    branchId, ym, asOf: todayIso, basis, totalPct: round2(totalPct), boxes,
    profit: { targetPct: profitPct, target, saved: savedCounted, overspent: round2(overspent), unallocated: unalloc, projected, projectedPct: basis.basis > 0 ? round2((projected / basis.basis) * 100) : null, vsTarget: round2(projected - target), mode: finished ? "final" : "projection", unspentSoFar: round2(saved) },
    state: "live", closedAt: null, closedByName: null, warnings
  };
}

/** The boxes of a month: the locked snapshot when the month is closed, else the live numbers. */
export function budgetBoxes(branchId: number, ym: string, todayIso: string): BudgetBoxes {
  const row = getDb().prepare("SELECT c.snapshot, c.closed_at, u.display_name FROM budget_month_close c LEFT JOIN users u ON u.id = c.closed_by WHERE c.branch_id = ? AND c.ym = ?").get(branchId, ym) as { snapshot: string; closed_at: string; display_name: string | null } | undefined;
  if (row) { try { const s = JSON.parse(row.snapshot) as BudgetBoxes; return { ...s, state: "closed", closedAt: row.closed_at, closedByName: row.display_name }; } catch { /* fall through to live */ } }
  return liveBoxes(branchId, ym, todayIso);
}

export class CloseError extends Error { constructor(public code: "too_early" | "already_closed" | "not_closed" | "warnings", msg: string, public warnings: string[] = []) { super(msg); } }

/** A month may be closed once it is over (or today is its last day). With warnings (e.g. no payroll in it yet) it needs `acknowledge`. */
export function closeMonth(branchId: number, ym: string, todayIso: string, userId: number, acknowledge = false): BudgetBoxes {
  const db = getDb();
  if (todayIso < monthEnd(ym)) throw new CloseError("too_early", "ปิดเดือนได้เมื่อถึงวันสุดท้ายของเดือนหรือหลังจากนั้น");
  if (db.prepare("SELECT 1 FROM budget_month_close WHERE branch_id = ? AND ym = ?").get(branchId, ym)) throw new CloseError("already_closed", "เดือนนี้ปิดแล้ว");
  const snap = liveBoxes(branchId, ym, todayIso);
  if (snap.warnings.length && !acknowledge) throw new CloseError("warnings", "มีข้อควรระวังก่อนปิดเดือน", snap.warnings);
  db.prepare("INSERT INTO budget_month_close (branch_id, ym, closed_by, snapshot) VALUES (?,?,?,?)").run(branchId, ym, userId, JSON.stringify(snap));
  logPersonaAction(userId, "budget_boxes.close", branchId);
  return budgetBoxes(branchId, ym, todayIso);
}
export function reopenMonth(branchId: number, ym: string, userId: number): void {
  const r = getDb().prepare("DELETE FROM budget_month_close WHERE branch_id = ? AND ym = ?").run(branchId, ym);
  if (!r.changes) throw new CloseError("not_closed", "เดือนนี้ยังไม่ได้ปิด");
  logPersonaAction(userId, "budget_boxes.reopen", branchId);
}
