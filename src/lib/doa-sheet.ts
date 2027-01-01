// The delegation of authority as a plain, printable sheet (owner 2027-01-02): one clean structure used by the screen, the PNG and the always-current public link.
import { breakpoints, compileRule, policyProblem, sanitizePolicy, type DoaPolicy } from "./doa-policy";
import { parseRule, type Position } from "./approval-rule";

export const POS_SHORT: Record<Position, string> = { top: "CEO", exec: "C-level", am: "AM", bh: "BM", dh: "HOD", sup: "Supervisor" };
export const POS_LEGEND = "CEO = Chief Executive Officer · C-level = ผู้บริหารระดับ C · AM = Area Manager · BM = Branch Manager · HOD = Head of Department · Supervisor = หัวหน้างาน";

export type DoaCell = { tag: string; solo: string[]; combos: string[] };
export type DoaBandRow = { label: string; cells: DoaCell[] };
export type DoaBranch = { name: string; am: string[]; bm: string[]; hod: string[]; sup: string[] };
export type DoaSheet = { title: string; updatedAt: string; saved: boolean; problem: string | null; ceo: string[]; clevel: string[]; bands: DoaBandRow[]; branches: DoaBranch[]; legend: string };

const baht = (n: number) => n.toLocaleString("en-US");

function cellOf(tag: string, rule: string | null): DoaCell {
  const alts = rule ? parseRule(rule) ?? [] : [];
  const solo = alts.filter((a) => a.length === 1).map((a) => POS_SHORT[a[0]]);
  const combos = alts.filter((a) => a.length > 1).map((a) => {
    const c = new Map<Position, number>();
    a.forEach((x) => c.set(x, (c.get(x) ?? 0) + 1));
    return [...c.entries()].map(([x, k]) => (k > 1 ? `${POS_SHORT[x]} ${k} คน` : POS_SHORT[x])).join(" + ");
  });
  return { tag, solo, combos };
}

export function buildDoaSheet(a: {
  policy: DoaPolicy | null; fallback: DoaPolicy; ceo: string[]; clevel: string[]; updatedAt: string;
  branches: Array<{ name: string; am: string[]; bm: string[]; hod: string[]; sup: string[] }>;
}): DoaSheet {
  const clean = sanitizePolicy(a.policy ?? a.fallback);
  const problem = policyProblem(clean);
  const bps = problem ? [] : breakpoints(clean);
  const rows = [...bps.map((b, i) => ({ label: i === 0 ? `ไม่เกิน ${baht(b)} บาท` : `เกิน ${baht(bps[i - 1])} ถึง ${baht(b)} บาท`, total: b })),
    { label: bps.length ? `เกิน ${baht(bps[bps.length - 1])} บาท` : "ทุกยอด", total: (bps[bps.length - 1] ?? 0) + 1 }];
  return {
    title: "อำนาจอนุมัติใบขอซื้อ", updatedAt: a.updatedAt, saved: !!a.policy, problem, ceo: a.ceo, clevel: a.clevel,
    bands: problem ? [] : rows.map((r) => ({ label: r.label, cells: [
      cellOf("ปกติ", compileRule(clean, r.total, "none")), cellOf("เกินโควตาหลัก", compileRule(clean, r.total, "main")), cellOf("เกินโควตาสำรอง", compileRule(clean, r.total, "ceiling"))
    ] })),
    branches: a.branches, legend: POS_LEGEND
  };
}
