// A PR approval rule as data (owner 2026-12-09): "who must approve, how many, and which position each one holds".
// Pure (no DB) so the settings page and the server share it.
//
// A rule is one or more ALTERNATIVES joined by "|"; an alternative is a list of POSITION SLOTS joined by "+"; each slot needs a different
// person holding that position. The rule is met when ANY alternative has all its slots filled.
//   "top"            ผู้บริหารสูงสุด 1 คน
//   "top+exec"       ผู้บริหารสูงสุด 1 คน ร่วมกับผู้บริหารคนใดคนหนึ่ง
//   "exec+exec|top"  ผู้บริหาร 2 คน หรือผู้บริหารสูงสุด 1 คน
//   "sup+exec"       หัวหน้างาน 1 คน ร่วมกับผู้บริหารคนใดคนหนึ่ง
// Positions, high → low: top (ผู้บริหารสูงสุด / CEO), exec (ผู้บริหาร / C-level), am (ผู้จัดการเขต), bh (หัวหน้าสาขา), dh (หัวหน้าแผนก), sup (หัวหน้างาน).
// A top executive is also an executive (may fill an "exec" slot); the lower positions only fill their own slot.

export type Position = "top" | "exec" | "am" | "bh" | "dh" | "sup";
export const POSITIONS: Position[] = ["top", "exec", "am", "bh", "dh", "sup"];
export const POSITION_TH: Record<Position, string> = { top: "ผู้บริหารสูงสุด (CEO)", exec: "ผู้บริหาร (C-level)", am: "ผู้จัดการเขต (Area Manager)", bh: "หัวหน้าสาขา (Branch Manager)", dh: "หัวหน้าแผนก (Department Head)", sup: "หัวหน้างาน (Supervisor)" };
/** The positions an admin hands out per branch (top / exec come from the person's executive flags). */
export const BRANCH_POSITIONS: Array<"am" | "bh" | "dh" | "sup"> = ["am", "bh", "dh", "sup"];
export type Rule = string;
export const MAX_ALTERNATIVES = 6;
export const MAX_SLOTS = 4;



const LEGACY: Record<string, Rule> = { one_exec: "exec", two_execs_or_top: "exec+exec|top", top_only: "top" };
const LEGACY_BACK: Record<Rule, string> = { exec: "one_exec", "exec+exec|top": "two_execs_or_top", top: "top_only" };
/** Legacy rule names ("one_exec"…) → spec; a spec passes through. */
export const specOf = (rule: string | null | undefined, spec?: string | null): Rule => (spec && spec.trim() ? spec : LEGACY[rule ?? ""] ?? rule ?? "exec+exec|top");
/** The value for the old CHECK-constrained `rule` column (new rules park on the nearest legacy value; `rule_spec` is the truth). */
export const legacyColumnOf = (spec: Rule): string => LEGACY_BACK[spec] ?? "one_exec";

const ORDER: Record<Position, number> = { top: 0, exec: 1, am: 2, bh: 3, dh: 4, sup: 5 };
/** Parse and normalise (slots sorted high → low, duplicates dropped). null when it is not a valid rule. */
export function parseRule(input: string): Position[][] | null {
  const alts: Position[][] = [];
  for (const a of String(input ?? "").split("|")) {
    const slots = a.split("+").map((s) => s.trim());
    if (!slots.length || slots.length > MAX_SLOTS || slots.some((s) => !(s in ORDER))) return null;
    alts.push((slots as Position[]).sort((x, y) => ORDER[x] - ORDER[y]));
  }
  if (!alts.length || alts.length > MAX_ALTERNATIVES) return null;
  const seen = new Set<string>();
  return alts.filter((a) => { const k = a.join("+"); if (seen.has(k)) return false; seen.add(k); return true; });
}
export const normalizeRule = (input: string): Rule | null => { const p = parseRule(input); return p ? p.map((a) => a.join("+")).join("|") : null; };

const altText = (slots: Position[]): string => {
  const counts = new Map<Position, number>();
  for (const s of slots) counts.set(s, (counts.get(s) ?? 0) + 1);
  const parts = [...counts.entries()].map(([p, n]) => `${POSITION_TH[p]} ${n} คน`);
  if (parts.length === 2 && slots.length === 2 && slots.includes("exec") && !slots.every((s) => s === "exec")) {
    const other = slots.find((s) => s !== "exec") as Position;
    return `${POSITION_TH[other]} 1 คน ร่วมกับ${POSITION_TH.exec} คนใดคนหนึ่ง`;
  }
  return parts.join(" ร่วมกับ ");
};
/** The sentence shown to people. */
export function ruleText(spec: Rule): string {
  const n = normalizeRule(spec);
  const p = n ? parseRule(n) : null;
  return p ? p.map(altText).join(" หรือ ") : "—";
}
/** The same rule plus one more C-level on top (owner 2026-12-24: a PR over its quota always needs one extra C-level, whoever already has the authority). */
export function withExtraExec(spec: Rule): Rule {
  const alts = parseRule(spec);
  if (!alts) return spec;
  const out = alts.map((a) => (a.length < MAX_SLOTS ? [...a, "exec" as Position] : a));
  return normalizeRule(out.map((a) => a.join("+")).join("|")) ?? spec;
}

/** The same rule plus the CEO on top (over the reserve quota: the CEO always joins; a rule that already needs the CEO stays as it is). */
export function withExtraTop(spec: Rule): Rule {
  const alts = parseRule(spec);
  if (!alts) return spec;
  const out = alts.map((a) => (a.includes("top") || a.length >= MAX_SLOTS ? a : [...a, "top" as Position]));
  return normalizeRule(out.map((a) => a.join("+")).join("|")) ?? spec;
}

/** The ready-made rules offered in the picker (the label is the same sentence ruleText gives). */
const PRESET_SPECS: Rule[] = ["top", "top+exec", "exec", "exec+exec|top", "exec+exec", "am+exec", "bh+exec", "dh+exec", "sup+exec", "am", "bh", "dh", "sup",
  "sup|bh|am|exec", "bh|am|exec", "am|exec"];   // the last three: this position or anyone above it (the usual DOA ladder)
export const PRESETS: Array<{ spec: Rule; label: string }> = PRESET_SPECS.map((spec) => ({ spec, label: (parseRule(spec) ?? []).map(altText).join(" หรือ ") }));

/** Positions that appear in the rule (who needs to be asked). */
export const positionsIn = (spec: Rule): Set<Position> => new Set((parseRule(spec) ?? []).flat());

/**
 * Is the rule met by these approvers? `rolesOf(userId)` = the positions that person may fill. Distinct people fill distinct slots
 * (small backtracking — at most 4 slots).
 */
export function isMet(spec: Rule, approverIds: number[], rolesOf: (id: number) => Set<Position>): boolean {
  const alts = parseRule(spec);
  if (!alts) return false;
  const ids = [...new Set(approverIds)];
  const fill = (slots: Position[], i: number, used: Set<number>): boolean => {
    if (i === slots.length) return true;
    for (const id of ids) {
      if (used.has(id) || !rolesOf(id).has(slots[i])) continue;
      used.add(id);
      if (fill(slots, i + 1, used)) return true;
      used.delete(id);
    }
    return false;
  };
  return alts.some((a) => fill(a, 0, new Set()));
}

/** What is still missing, in words: for each alternative the slots nobody has filled yet ("ผู้บริหารอีก 1 คน"); alternatives joined by "หรือ". */
export function remainingText(spec: Rule, approverIds: number[], rolesOf: (id: number) => Set<Position>): string {
  const alts = parseRule(spec);
  if (!alts) return "รอผู้มีอำนาจอนุมัติ";
  if (isMet(spec, approverIds, rolesOf)) return "ครบตามเกณฑ์";
  const ids = [...new Set(approverIds)];
  const parts = alts.map((slots) => {
    // fill as many slots as possible (try every order of the slots; ≤ 4! = 24)
    let best: Position[] = slots;
    const go = (i: number, used: Set<number>, missing: Position[]) => {
      if (missing.length >= best.length && i === slots.length) return;
      if (i === slots.length) { if (missing.length < best.length) best = [...missing]; return; }
      for (const id of ids) {
        if (used.has(id) || !rolesOf(id).has(slots[i])) continue;
        used.add(id); go(i + 1, used, missing); used.delete(id);
      }
      go(i + 1, used, [...missing, slots[i]]);
    };
    go(0, new Set(), []);
    const counts = new Map<Position, number>();
    for (const s of best) counts.set(s, (counts.get(s) ?? 0) + 1);
    return [...counts.entries()].map(([p, n]) => `${POSITION_TH[p]}${ids.length ? "อีก " : " "}${n} คน`).join(" และ ");
  });
  return `รอ${[...new Set(parts)].join(" หรือ ")}`;
}
