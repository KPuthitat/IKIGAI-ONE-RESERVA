// Who may approve a PR, and how many approvals it needs (owner 2026-11-26, round 2; positions + flexible rules 2026-12-09).
//
// A PR is paid from one company account. The rule depends on the PR's total and is read from tiers kept per account (or company-wide for
// accounts without their own tiers); with no tiers at all the rule is "two executives, or the top executive alone". A rule is data
// (lib/approval-rule.ts): alternatives of position slots, e.g. "top+exec" = the top executive together with any other executive.
// Positions: ผู้บริหารสูงสุด / ผู้บริหาร come from the person's flags (executives = C-level + super admins; top = flagged "ผู้บริหารสูงสุด",
// super admins stand in while nobody is flagged); หัวหน้าสาขา / หัวหน้าแผนก / หัวหน้างาน are handed out PER BRANCH
// (table pr_approver_positions; branch supervisors from the PERSONA chain of command count as หัวหน้างาน too).
import { getDb } from "./db";
import { fundWarning } from "./funding";
import { compileRule, limitOf, sanitizePolicy, policyProblem, type DoaPolicy, type Over } from "./doa-policy";
import { isMet, normalizeRule, parseRule, positionsIn, POSITION_TH, remainingText as remainingTextOf, ruleText, specOf, withExtraExec, withExtraTop, type Position, type Rule } from "./approval-rule";

export type { Rule, Position };
export type Tier = { id: number | null; accountId: number | null; upTo: number | null; rule: Rule; sortNo: number };

const ACTIVE = "status NOT IN ('disabled','resigned','terminated') AND COALESCE(is_test_account, 0) = 0";
const round2 = (n: number) => Math.round(n * 100) / 100;

export function executiveIds(): number[] {
  return (getDb().prepare(`SELECT id FROM users WHERE (COALESCE(is_c_level, 0) = 1 OR role = 'super_admin' OR COALESCE(is_top_exec, 0) = 1) AND ${ACTIVE}`).all() as Array<{ id: number }>).map((r) => r.id);
}
export function topExecIds(): number[] {
  const db = getDb();
  const flagged = (db.prepare(`SELECT id FROM users WHERE COALESCE(is_top_exec, 0) = 1 AND ${ACTIVE}`).all() as Array<{ id: number }>).map((r) => r.id);
  if (flagged.length) return flagged;
  return (db.prepare(`SELECT id FROM users WHERE role = 'super_admin' AND ${ACTIVE}`).all() as Array<{ id: number }>).map((r) => r.id);
}
export const accountApproverIds = (accountId: number): number[] =>
  (getDb().prepare("SELECT a.user_id FROM account_approvers a JOIN users u ON u.id = a.user_id WHERE a.account_id = ? AND u.status NOT IN ('disabled','resigned','terminated') AND COALESCE(u.is_test_account, 0) = 0").all(accountId) as Array<{ user_id: number }>).map((r) => r.user_id);

/**
 * The tiers that apply to a PR: the PR's BRANCH's own (owner 2026-12-24), else the paying account's, else the company-wide ones, else the default.
 * Sorted by limit (no limit last).
 */
export function tiersFor(accountId: number | null, branchId: number | null = null): Tier[] {
  const db = getDb();
  const read = (acc: number | null) => (db.prepare(`SELECT id, account_id, up_to, rule, rule_spec, sort_no FROM pr_approval_tiers WHERE branch_id IS NULL AND ${acc == null ? "account_id IS NULL" : "account_id = ?"}`).all(...(acc == null ? [] : [acc])) as Array<{ id: number; account_id: number | null; up_to: number | null; rule: string; rule_spec: string | null; sort_no: number }>)
    .map((r) => ({ id: r.id, accountId: r.account_id, upTo: r.up_to, rule: specOf(r.rule, r.rule_spec), sortNo: r.sort_no }));
  const readBranch = (b: number): Tier[] => (db.prepare("SELECT id, account_id, up_to, rule, rule_spec, sort_no FROM pr_approval_tiers WHERE branch_id = ?").all(b) as Array<{ id: number; account_id: number | null; up_to: number | null; rule: string; rule_spec: string | null; sort_no: number }>)
    .map((r) => ({ id: r.id, accountId: r.account_id, upTo: r.up_to, rule: specOf(r.rule, r.rule_spec), sortNo: r.sort_no }));
  let t: Tier[] = branchId != null ? readBranch(branchId) : [];
  if (!t.length && accountId != null) t = read(accountId);
  if (!t.length) t = read(null);
  if (!t.length) t = [{ id: null, accountId: null, upTo: null, rule: "exec+exec|top", sortNo: 0 }];
  return t.sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity));
}
/** The owner's delegation-of-authority policy (3 steps, 2026-12-24); null until he saves one — then the old tiers still apply. */
export function doaPolicy(): DoaPolicy | null {
  const raw = (getDb().prepare("SELECT value FROM pr_authority_settings WHERE key = 'doa_policy'").get() as { value: string } | undefined)?.value;
  if (!raw) return null;
  try { const p = sanitizePolicy(JSON.parse(raw)); return policyProblem(p) ? null : p; } catch { return null; }
}
export function ruleFor(accountId: number | null, total: number, branchId: number | null = null): Rule {
  const pol = doaPolicy();
  if (pol) { const r = compileRule(pol, total); if (r) return r; }
  const tiers = tiersFor(accountId, branchId);
  return (tiers.find((t) => t.upTo == null || round2(total) <= t.upTo) ?? tiers[tiers.length - 1]).rule;
}


// ── per-position limits and the over-quota rule (owner 2026-12-10) ───────────────────────────────────────────────────────────────────────────
export const LIMITED_POSITIONS = ["sup", "dh", "bh", "am"] as const;
export type LimitedPosition = (typeof LIMITED_POSITIONS)[number];
export const DEFAULT_OVER_QUOTA_RULE: Rule = "exec+exec|top";
const getSetting = (key: string): string | null => (getDb().prepare("SELECT value FROM pr_authority_settings WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;
export const putSetting = (key: string, value: string | null): void => {
  if (value == null) getDb().prepare("DELETE FROM pr_authority_settings WHERE key = ?").run(key);
  else getDb().prepare("INSERT INTO pr_authority_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
};
/** Which levels are told about a PR waiting for approval, one by one (owner 2027-01-02); the purchasing group always gets the card. Default: the executives. */
export const NOTIFY_LEVEL_KEYS: Position[] = ["top", "exec", "am", "bh", "dh", "sup"];
export function approvalNotifyLevels(): Position[] {
  const raw = getSetting("approval_notify_levels");
  if (raw == null) return ["top", "exec"];
  try { const a = JSON.parse(raw); return Array.isArray(a) ? NOTIFY_LEVEL_KEYS.filter((k) => a.includes(k)) : ["top", "exec"]; } catch { return ["top", "exec"]; }
}
export function setApprovalNotifyLevels(levels: string[]): void { putSetting("approval_notify_levels", JSON.stringify(NOTIFY_LEVEL_KEYS.filter((k) => levels.includes(k)))); }
/** Of the people who may still approve, only those holding a level that is set to be notified. */
export function notifiableApprovers(prId: number): Array<{ id: number; name: string }> {
  const pr = getDb().prepare("SELECT branch_id, department FROM purchase_requests WHERE id = ?").get(prId) as { branch_id: number | null; department: string | null } | undefined;
  const roles = rolesFor(pr?.branch_id ?? null, pr?.department || null), on = new Set(approvalNotifyLevels());
  return approvalState(prId).eligible.filter((e) => [...roles(e.id)].some((r) => on.has(r)));
}

/** The most a position may approve on ONE PR (null = no limit). Executives and the top executive are never limited. */
export function positionLimits(): Record<LimitedPosition, number | null> {
  const out = { sup: null, dh: null, bh: null, am: null } as Record<LimitedPosition, number | null>;
  const pol = doaPolicy();
  if (pol) { for (const p of LIMITED_POSITIONS) out[p] = limitOf(pol, p) ?? null; return out; }   // informational: the bands are inside the rules
  for (const p of LIMITED_POSITIONS) { const v = getSetting(`limit_${p}`); const n = v == null ? NaN : Number(v); out[p] = Number.isFinite(n) && n > 0 ? n : null; }
  return out;
}
/** The rule a PR that goes beyond its quota must meet instead of its amount tier. */
export function overQuotaRule(): Rule { return normalizeRule(getSetting("over_quota_rule") ?? "") ?? DEFAULT_OVER_QUOTA_RULE; }
/** May this position sign a PR of this total? */
export function positionCovers(pos: Position, total: number, limits = positionLimits()): boolean {
  if (doaPolicy()) return true;   // with a policy the amount limits live in the rule itself (a co-signer is not bound by its own solo limit)
  if (pos === "top" || pos === "exec") return true;
  const l = limits[pos as LimitedPosition];
  return l == null || round2(total) <= l;
}
export const DEFAULT_FUND_RULE: Rule = "bh|dh|exec";   // executives may still approve, of course
/** The rule for a PR paid out of money already requested for the week (within what was transferred to its account). */
export function fundRule(): Rule { return normalizeRule(getSetting("fund_rule") ?? "") ?? DEFAULT_FUND_RULE; }
export type RuleSource = "tier" | "reserve" | "over_quota" | "fund";
/**
 * The rule a PR must meet — in this order: beyond its quota → the amount tier's rule plus one more C-level; paid from a funded account and within what was transferred →
 * the fund rule (e.g. หัวหน้าสาขา หรือ หัวหน้าแผนก); otherwise its amount tier.
 */
export function ruleForPr(pr: { id?: number; payAccountId: number | null; total: number; overBudget: boolean; overCeiling?: boolean; branchId?: number | null }): { rule: Rule; source: RuleSource } {
  const pol = doaPolicy();
  if (pol) {
    const over: Over = !pr.overBudget ? "none" : pr.overCeiling === false ? "main" : "ceiling";
    const r = compileRule(pol, pr.total, over);
    if (r) return { rule: r, source: over === "none" ? "tier" : over === "main" ? "reserve" : "over_quota" };
  }
  if (pr.overBudget) {
    const tier = ruleFor(pr.payAccountId, pr.total, pr.branchId ?? null);
    // over the main quota but inside the reserve: a C-level joins; over the reserve ceiling too: the CEO joins (owner 2026-12-24)
    return pr.overCeiling === false ? { rule: withExtraExec(tier), source: "reserve" } : { rule: withExtraTop(tier), source: "over_quota" };
  }   // the amount tier's rule, plus one more C-level (owner 2026-12-24)
  if (pr.id != null) { const f = fundWarning({ id: pr.id, payAccountId: pr.payAccountId, total: pr.total }); if (f && !f.over) return { rule: fundRule(), source: "fund" }; }
  return { rule: ruleFor(pr.payAccountId, pr.total, pr.branchId ?? null), source: "tier" };
}

export type BranchPositions = Record<"am" | "bh" | "dh" | "sup", number[]>;
/** The department names on a branch's org chart (the list a PR and the authority page choose from). */
export function departmentsOf(branchId: number | null): string[] {
  if (branchId == null) return [];
  return (getDb().prepare("SELECT DISTINCT TRIM(department) AS d FROM org_chart_nodes WHERE branch_id = ? AND department IS NOT NULL AND TRIM(department) != '' ORDER BY d").all(branchId) as Array<{ d: string }>).map((r) => r.d);
}
/**
 * The people holding the branch-level positions at one branch . With a department, หัวหน้าแผนก /
 * หัวหน้างาน are that department's heads plus the branch-wide holders; with none, every department's heads count.
 */
export function branchPositions(branchId: number | null, department: string | null = null): BranchPositions {
  const out: BranchPositions = { am: [], bh: [], dh: [], sup: [] };
  if (branchId == null) return out;
  const db = getDb();
  const rows = db.prepare(`SELECT p.position, p.user_id FROM pr_approver_positions p JOIN users u ON u.id = p.user_id WHERE p.branch_id = ? AND u.${ACTIVE}`).all(branchId) as Array<{ position: "am" | "bh" | "dh" | "sup"; user_id: number }>;
  for (const r of rows) out[r.position].push(r.user_id);
  const dep = (department ?? "").trim();
  const drows = db.prepare(`SELECT p.position, p.user_id FROM pr_dept_positions p JOIN users u ON u.id = p.user_id WHERE p.branch_id = ? AND u.${ACTIVE} ${dep ? "AND p.department = ?" : ""}`).all(...(dep ? [branchId, dep] : [branchId])) as Array<{ position: "dh" | "sup"; user_id: number }>;
  for (const r of drows) out[r.position].push(r.user_id);
  (Object.keys(out) as Array<keyof BranchPositions>).forEach((k) => { out[k] = [...new Set(out[k])]; });
  return out;
}
/**
 * The executives who may act on a PR of this branch (owner 2026-12-09: the approvers must match the branch). Top executives and super admins always may;
 * other executives only when they belong to a branch of the same company as the PR's branch. A company with no executive of its own falls back to all
 * executives, so a PR can never be left with nobody to approve it. No branch (funding memos) or a branch without a company → everyone.
 */
export function executivesFor(branchId: number | null): number[] {
  const all = [...new Set([...executiveIds(), ...topExecIds()])];
  if (branchId == null) return all;
  const db = getDb();
  const tops = new Set(topExecIds());
  const supers = new Set((db.prepare("SELECT id FROM users WHERE role = 'super_admin'").all() as Array<{ id: number }>).map((r) => r.id));
  // 1) executives named for THIS branch (authority page): only them, plus the top executive and the system owner
  const named = new Set((db.prepare("SELECT user_id FROM pr_branch_execs WHERE branch_id = ?").all(branchId) as Array<{ user_id: number }>).map((r) => r.user_id));
  if (named.size) return all.filter((id) => tops.has(id) || supers.has(id) || named.has(id));
  // 2) none named: the executives who belong to a branch of the same company
  const co = (db.prepare("SELECT company_id FROM branches WHERE id = ?").get(branchId) as { company_id: number | null } | undefined)?.company_id ?? null;
  if (co == null) return all;   // a branch with no company: everyone (as before)
  const sameCompany = new Set((db.prepare("SELECT DISTINCT ub.user_id AS id FROM user_branches ub JOIN branches b ON b.id = ub.branch_id WHERE b.company_id = ?").all(co) as Array<{ id: number }>).map((r) => r.id));
  // never "all executives" any more: another branch's executives must not act here; the top executive and the owner always can, so a PR is never left without approvers
  return all.filter((id) => tops.has(id) || supers.has(id) || sameCompany.has(id));
}

/** What each person may fill on a PR of this branch. */
export function rolesFor(branchId: number | null, department: string | null = null): (id: number) => Set<Position> {
  const tops = new Set(topExecIds()), execs = new Set([...executivesFor(branchId), ...tops]), bp = branchPositions(branchId, department);
  return (id) => {
    const r = new Set<Position>();
    if (tops.has(id)) r.add("top");
    if (execs.has(id)) r.add("exec");
    if (bp.am.includes(id)) r.add("am");
    if (bp.bh.includes(id)) r.add("bh");
    if (bp.dh.includes(id)) r.add("dh");
    if (bp.sup.includes(id)) r.add("sup");
    return r;
  };
}

/** Who may press "approve" on a PR under this rule: everybody who could fill any slot of it. */
export function eligibleApprovers(accountId: number | null, rule: Rule, branchId: number | null = null, total: number | null = null, department: string | null = null): number[] {
  const spec = specOf(rule);
  if (spec === "exec" && accountId != null) { const own = accountApproverIds(accountId); if (own.length) return own; }   // e.g. the procurement-side executive for KBANK
  const used = positionsIn(spec), bp = branchPositions(branchId, department), out = new Set<number>();
  if (used.has("top")) topExecIds().forEach((i) => out.add(i));
  if (used.has("exec")) executivesFor(branchId).forEach((i) => out.add(i));
  if (used.has("am")) bp.am.forEach((i) => out.add(i));
  if (used.has("bh")) bp.bh.forEach((i) => out.add(i));
  if (used.has("dh")) bp.dh.forEach((i) => out.add(i));
  if (used.has("sup")) bp.sup.forEach((i) => out.add(i));
  if (total != null) { const lim = positionLimits(), roles = rolesFor(branchId, department); return [...out].filter((id) => [...roles(id)].some((p) => used.has(p) || (p === "top" && used.has("exec"))) ? [...roles(id)].some((p) => (used.has(p) || (p === "top" && used.has("exec"))) && positionCovers(p, total, lim)) : true); }
  return [...out];
}
export const canApprove = (userId: number, accountId: number | null, rule: Rule, branchId: number | null = null, total: number | null = null, department: string | null = null): boolean => eligibleApprovers(accountId, rule, branchId, total, department).includes(userId);
/** Does this person hold a branch-level approving position anywhere (so the PR page opens for them)? */
export const holdsApprovingPosition = (userId: number): boolean => {
  const db = getDb();
  return !!db.prepare("SELECT 1 FROM pr_approver_positions WHERE user_id = ?").get(userId) || !!db.prepare("SELECT 1 FROM pr_dept_positions WHERE user_id = ?").get(userId) || !!db.prepare("SELECT 1 FROM branch_approval_tiers WHERE user_id = ? AND tier_level = 1").get(userId);
};
/** Branches where this person holds a branch-level approving position. */
export const positionBranchIds = (userId: number): number[] => {
  const db = getDb();
  return [...new Set([...(db.prepare("SELECT branch_id FROM pr_approver_positions WHERE user_id = ?").all(userId) as Array<{ branch_id: number }>), ...(db.prepare("SELECT branch_id FROM pr_dept_positions WHERE user_id = ?").all(userId) as Array<{ branch_id: number }>), ...(db.prepare("SELECT branch_id FROM branch_approval_tiers WHERE user_id = ? AND tier_level = 1").all(userId) as Array<{ branch_id: number }>)].map((r) => r.branch_id))];
};


const RANK: Position[] = ["sup", "dh", "bh", "am", "exec", "top"];   // low → high
/** The positions this person may sign IN on a PR: they hold it, the rule has a slot it can fill, and the PR's total is within its limit. */
export function capacitiesFor(userId: number, rule: Rule, branchId: number | null, total: number, department: string | null = null): Position[] {
  const used = positionsIn(rule), held = rolesFor(branchId, department)(userId), lim = positionLimits();
  return RANK.filter((p) => held.has(p) && (used.has(p) || (p === "top" && used.has("exec"))) && positionCovers(p, total, lim));
}
/** Which capacity a signature takes when the signer did not say: the one that completes the rule, else the highest one (the scarcest slot, e.g. "top" before "exec"). */
export function autoCapacity(caps: Position[], rule: Rule, signedPicks: Position[]): Position | null {
  if (!caps.length) return null;
  const fake = (picks: Position[]) => ({ ids: picks.map((_, i) => i), rolesOf: (i: number) => new Set<Position>(picks[i] === "top" ? ["top", "exec"] : [picks[i]]) });
  for (const c of caps) { const f = fake([...signedPicks, c]); if (isMet(rule, f.ids, f.rolesOf)) return c; }
  return caps[caps.length - 1];
}

export type ApprovalState = {
  rule: Rule; ruleText: string; approved: boolean; approvals: Array<{ userId: number; name: string; decision: "approve" | "reject"; note: string; at: string; top: boolean; asPosition: Position | null; asText: string }>;
  approveCount: number; remainingText: string; eligible: Array<{ id: number; name: string }>;
  ruleSource: RuleSource; department: string; limits: Record<LimitedPosition, number | null>;
};
const nameOf = (id: number) => { const u = getDb().prepare("SELECT display_name, title_prefix FROM users WHERE id = ?").get(id) as { display_name: string; title_prefix: string | null } | undefined; return u ? `${u.title_prefix ?? ""}${u.display_name}` : `#${id}`; };

/** Where a submitted PR stands against its rule. */
export function approvalState(prId: number): ApprovalState {
  const db = getDb();
  const pr = db.prepare("SELECT pay_account_id, total, branch_id, over_budget, over_ceiling, department, requested_by FROM purchase_requests WHERE id = ?").get(prId) as { requested_by: number | null; over_ceiling: number | null; pay_account_id: number | null; total: number; branch_id: number; over_budget: number; department: string } | undefined;
  const total = pr?.total ?? 0;
  const dept = pr?.department || null;
  const { rule, source } = ruleForPr({ id: prId, payAccountId: pr?.pay_account_id ?? null, total, overBudget: pr?.over_budget === 1, overCeiling: pr?.over_ceiling !== 0, branchId: pr?.branch_id ?? null });
  const tops = new Set(topExecIds());
  const rows = db.prepare("SELECT user_id, decision, note, decided_at, as_position FROM pr_approvals WHERE pr_id = ? ORDER BY id").all(prId) as Array<{ user_id: number; decision: "approve" | "reject"; note: string; decided_at: string; as_position: Position | null }>;
  const roles = rolesFor(pr?.branch_id ?? null, dept);
  // a signature made before capacities existed (as_position NULL) counts as the highest position the signer holds
  const pickOf = (r: { user_id: number; as_position: Position | null }): Position => r.as_position ?? ([...RANK].reverse().find((p) => roles(r.user_id).has(p)) ?? "sup");
  const approvals = rows.map((r) => { const ap = r.decision === "approve" ? pickOf(r) : null; return { userId: r.user_id, name: nameOf(r.user_id), decision: r.decision, note: r.note, at: r.decided_at, top: tops.has(r.user_id), asPosition: ap, asText: ap ? `ในฐานะ${POSITION_TH[ap]}` : "" }; });
  const ok = rows.filter((r) => r.decision === "approve");
  const picks = new Map(ok.map((r) => [r.user_id, pickOf(r)]));
  const rolesOfPick = (id: number) => { const p = picks.get(id); return new Set<Position>(p === "top" ? ["top", "exec"] : p ? [p] : []); };
  const okIds = ok.map((r) => r.user_id);
  // the requester may sign too, but never alone: somebody else must have approved as well — except a C-level, the CEO or the system owner, who may approve their own PR alone (owner 2026-12-24)
  const pol = doaPolicy();
  const requesterIsOwner = pr?.requested_by != null && (pol
    ? [...roles(pr.requested_by)].some((p) => pol.selfApprove[p] === true)                       // the policy says which positions may approve their own PR
    : new Set([...executiveIds(), ...topExecIds()]).has(pr.requested_by));
  const selfOnly = pr?.requested_by != null && !requesterIsOwner && okIds.length > 0 && okIds.every((i) => i === pr.requested_by);
  const approved = isMet(rule, okIds, rolesOfPick) && !selfOnly;
  const eligible = eligibleApprovers(pr?.pay_account_id ?? null, rule, pr?.branch_id ?? null, total, dept).filter((id) => !rows.some((r) => r.user_id === id)).map((id) => ({ id, name: nameOf(id) }));
  return { rule, ruleText: ruleText(rule), approved, approvals, approveCount: ok.length, remainingText: selfOnly ? "ต้องมีผู้อนุมัติคนอื่นที่ไม่ใช่ผู้ขออย่างน้อย 1 คน" : remainingTextOf(rule, okIds, rolesOfPick), eligible, ruleSource: source, department: pr?.department ?? "", limits: positionLimits() };
}
export { parseRule };
