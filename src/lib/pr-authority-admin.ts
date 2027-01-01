// Editing the approval authority (owner only): tiers per account, the account's own approvers, who is the top executive.
import { quotesRequired } from "./quotes";
import { getDb, logPersonaAction } from "./db";
import { doaPolicy } from "./pr-authority";
import { verifyAdminPin } from "./admin-pin";
import { DEFAULT_POLICY, policyProblem, sanitizePolicy } from "./doa-policy";
import { accountApproverIds, branchPositions, departmentsOf, executiveIds, fundRule, LIMITED_POSITIONS, overQuotaRule, positionLimits, putSetting, tiersFor, type Tier } from "./pr-authority";
import { BRANCH_POSITIONS, legacyColumnOf, normalizeRule, specOf } from "./approval-rule";

export class AuthorityError extends Error { constructor(public code: "invalid" | "not_found", msg: string) { super(msg); } }

export function authoritySnapshot() {
  const db = getDb();
  const accounts = (db.prepare("SELECT id, name, bank_name, account_no, purpose FROM accounta_cash_accounts WHERE type = 'bank' AND active = 1 ORDER BY sort_order, name").all() as Array<{ id: number; name: string; bank_name: string | null; account_no: string | null; purpose: string | null }>)
    .map((a) => ({ id: a.id, name: a.name, last4: a.account_no ? a.account_no.replace(/\D/g, "").slice(-4) || null : null, purpose: a.purpose,
      ownTiers: ownTiers(a.id), approverIds: accountApproverIds(a.id), effective: tiersFor(a.id) }));
  const people = (db.prepare(`SELECT id, display_name, title_prefix, role, COALESCE(is_c_level,0) AS c, COALESCE(is_top_exec,0) AS top FROM users
      WHERE status NOT IN ('disabled','resigned','terminated') AND COALESCE(is_test_account,0) = 0 AND (role IN ('admin','super_admin') OR COALESCE(is_c_level,0) = 1 OR COALESCE(is_top_exec,0) = 1) ORDER BY top DESC, c DESC, display_name`).all() as
    Array<{ id: number; display_name: string; title_prefix: string | null; role: string; c: number; top: number }>)
    .map((u) => ({ id: u.id, name: `${u.title_prefix ?? ""}${u.display_name}`, role: u.role, cLevel: u.c === 1, top: u.top === 1 }));
  const branches = (db.prepare("SELECT id, name FROM branches ORDER BY display_order, name").all() as Array<{ id: number; name: string }>).map((b) => ({ ...b, positions: branchPositions(b.id), tiers: ownTiers(null, b.id), explicit: explicitPositions(b.id), departments: deptRows(b.id), execs: (getDb().prepare("SELECT user_id FROM pr_branch_execs WHERE branch_id = ?").all(b.id) as Array<{ user_id: number }>).map((r) => r.user_id) }));
  const staff = (db.prepare(`SELECT id, display_name, title_prefix, nickname_th FROM users WHERE status NOT IN ('disabled','resigned','terminated') AND COALESCE(is_test_account,0) = 0 AND role IN ('staff','admin','super_admin') ORDER BY display_name`).all() as Array<{ id: number; display_name: string; title_prefix: string | null; nickname_th: string | null }>)
    .map((u) => ({ id: u.id, name: `${u.title_prefix ?? ""}${u.display_name}${u.nickname_th ? ` (${u.nickname_th})` : ""}` }));
  return { policy: doaPolicy(), defaultPolicy: DEFAULT_POLICY, limits: positionLimits(), overQuotaRule: overQuotaRule(), fundRule: fundRule(), accounts, globalTiers: ownTiers(null), defaultTiers: tiersFor(null), people, executiveIds: executiveIds(), quotesRequired: quotesRequired(), branches, staff };
}
function ownTiers(accountId: number | null, branchId: number | null = null): Tier[] {
  const rows = getDb().prepare(`SELECT id, account_id, up_to, rule, rule_spec, sort_no FROM pr_approval_tiers WHERE ${branchId != null ? "branch_id = ?" : `branch_id IS NULL AND ${accountId == null ? "account_id IS NULL" : "account_id = ?"}`} ORDER BY COALESCE(up_to, 1e18), id`).all(...(branchId != null ? [branchId] : accountId == null ? [] : [accountId])) as Array<{ id: number; account_id: number | null; up_to: number | null; rule: string; rule_spec: string | null; sort_no: number }>;
  return rows.map((r) => ({ id: r.id, accountId: r.account_id, upTo: r.up_to, rule: specOf(r.rule, r.rule_spec), sortNo: r.sort_no }));
}
/** The positions handed out explicitly at a branch (the PERSONA supervisors are counted on top of these, not stored here). */
function explicitPositions(branchId: number): Record<"am" | "bh" | "dh" | "sup", number[]> {
  const out: Record<"am" | "bh" | "dh" | "sup", number[]> = { am: [], bh: [], dh: [], sup: [] };
  for (const r of getDb().prepare("SELECT position, user_id FROM pr_approver_positions WHERE branch_id = ?").all(branchId) as Array<{ position: "am" | "bh" | "dh" | "sup"; user_id: number }>) out[r.position].push(r.user_id);
  return out;
}

/** Hand out one branch-level position (หัวหน้าสาขา / หัวหน้าแผนก / หัวหน้างาน) at one branch: replaces that position's list. */
export function setPositionHolders(branchId: number, position: string, userIds: number[], userId: number): void {
  const db = getDb();
  if (!(BRANCH_POSITIONS as string[]).includes(position)) throw new AuthorityError("invalid", "ตำแหน่งไม่ถูกต้อง");
  if (!db.prepare("SELECT 1 FROM branches WHERE id = ?").get(branchId)) throw new AuthorityError("not_found", "ไม่พบสาขา");
  const ids = [...new Set(userIds)];
  if (ids.length > 30) throw new AuthorityError("invalid", "ตั้งได้ไม่เกิน 30 คนต่อตำแหน่ง");
  for (const id of ids) if (!db.prepare("SELECT 1 FROM users WHERE id = ? AND status NOT IN ('disabled','resigned','terminated') AND COALESCE(is_test_account,0) = 0").get(id)) throw new AuthorityError("invalid", "ผู้ใช้ไม่ถูกต้อง");
  db.transaction(() => {
    db.prepare("DELETE FROM pr_approver_positions WHERE branch_id = ? AND position = ?").run(branchId, position);
    const ins = db.prepare("INSERT INTO pr_approver_positions (branch_id, user_id, position) VALUES (?,?,?)");
    ids.forEach((id) => ins.run(branchId, id, position));
  })();
  logPersonaAction(userId, "authority.positions", branchId);
}

/** Replace the tiers of one account (or the company-wide ones). Limits must rise; the last tier has no limit. An empty list removes them (back to the default). */
export function setTiers(accountId: number | null, tiers: Array<{ upTo: number | null; rule: string }>, userId: number, branchId: number | null = null): void {
  const norm = tiers.map((t) => ({ upTo: t.upTo, spec: normalizeRule(specOf(t.rule)) }));
  const db = getDb();
  if (accountId != null && !db.prepare("SELECT 1 FROM accounta_cash_accounts WHERE id = ? AND type = 'bank'").get(accountId)) throw new AuthorityError("not_found", "ไม่พบบัญชี");
  if (branchId != null && !db.prepare("SELECT 1 FROM branches WHERE id = ?").get(branchId)) throw new AuthorityError("not_found", "ไม่พบสาขา");
  if (tiers.length > 8) throw new AuthorityError("invalid", "ตั้งได้ไม่เกิน 8 ขั้น");
  tiers.forEach((t, i) => {
    if (!norm[i].spec) throw new AuthorityError("invalid", "เกณฑ์ไม่ถูกต้อง");
    const last = i === tiers.length - 1;
    if (last ? t.upTo != null : !(typeof t.upTo === "number" && t.upTo > 0 && Number.isFinite(t.upTo))) throw new AuthorityError("invalid", last ? "ขั้นสุดท้ายต้องไม่จำกัดยอด" : "ทุกขั้นก่อนขั้นสุดท้ายต้องระบุยอดสูงสุดเป็นตัวเลขมากกว่า 0");
    if (i > 0 && !(t.upTo == null || (tiers[i - 1].upTo != null && t.upTo > (tiers[i - 1].upTo as number)))) throw new AuthorityError("invalid", "ยอดของแต่ละขั้นต้องเพิ่มขึ้นตามลำดับ");
  });
  db.transaction(() => {
    db.prepare(`DELETE FROM pr_approval_tiers WHERE ${branchId != null ? "branch_id = ?" : `branch_id IS NULL AND ${accountId == null ? "account_id IS NULL" : "account_id = ?"}`}`).run(...(branchId != null ? [branchId] : accountId == null ? [] : [accountId]));
    const ins = db.prepare("INSERT INTO pr_approval_tiers (account_id, branch_id, up_to, rule, rule_spec, sort_no) VALUES (?,?,?,?,?,?)");
    tiers.forEach((t, i) => ins.run(branchId != null ? null : accountId, branchId, t.upTo, legacyColumnOf(norm[i].spec as string), norm[i].spec, i + 1));
  })();
  logPersonaAction(userId, branchId != null ? "authority.tiers.branch" : accountId == null ? "authority.tiers.global" : "authority.tiers.account", branchId ?? accountId ?? 0);
}

/** Per-branch tiers (owner 2026-12-24): amount ceilings and who may approve within each. An empty list clears them (the branch falls back to the account / company-wide tiers). */
export const setBranchTiers = (branchId: number, tiers: Array<{ upTo: number | null; rule: string }>, userId: number): void => setTiers(null, tiers, userId, branchId);

/** Copy one branch's own tiers onto another, replacing what the target had. */
export function copyBranchTiers(fromBranchId: number, toBranchId: number, userId: number): void {
  if (fromBranchId === toBranchId) throw new AuthorityError("invalid", "เลือกสาขาต้นทางคนละสาขากับสาขาปลายทาง");
  const src = ownTiers(null, fromBranchId);
  if (!src.length) throw new AuthorityError("invalid", "สาขาต้นทางยังไม่ได้ตั้งขั้นอนุมัติของตัวเอง");
  setTiers(null, src.map((t) => ({ upTo: t.upTo, rule: t.rule })), userId, toBranchId);
}

export function setAccountApprovers(accountId: number, userIds: number[], userId: number): void {
  const db = getDb();
  if (!db.prepare("SELECT 1 FROM accounta_cash_accounts WHERE id = ? AND type = 'bank'").get(accountId)) throw new AuthorityError("not_found", "ไม่พบบัญชี");
  const ok = new Set(executiveIds());
  const ids = [...new Set(userIds)];
  if (ids.some((id) => !ok.has(id))) throw new AuthorityError("invalid", "ผู้อนุมัติประจำบัญชีต้องเป็นผู้บริหาร");
  db.transaction(() => {
    db.prepare("DELETE FROM account_approvers WHERE account_id = ?").run(accountId);
    const ins = db.prepare("INSERT INTO account_approvers (account_id, user_id) VALUES (?,?)");
    ids.forEach((id) => ins.run(accountId, id));
  })();
  logPersonaAction(userId, "authority.approvers", accountId);
}

export function setTopExec(targetId: number, value: boolean, userId: number): void {
  const r = getDb().prepare("UPDATE users SET is_top_exec = ? WHERE id = ?").run(value ? 1 : 0, targetId);
  if (!r.changes) throw new AuthorityError("not_found", "ไม่พบผู้ใช้");
  logPersonaAction(userId, value ? "authority.top_exec.on" : "authority.top_exec.off", targetId);
}

/** The most each branch-level position may approve on one PR (null/0 = no limit). */
export function setPositionLimits(limits: Partial<Record<"sup" | "dh" | "bh" | "am", number | null>>, userId: number): void {
  for (const p of LIMITED_POSITIONS) {
    if (limits[p] === undefined) continue;
    const v = limits[p];
    if (v != null && !(Number.isFinite(v) && v >= 0)) throw new AuthorityError("invalid", "วงเงินต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป");
    putSetting(`limit_${p}`, v != null && v > 0 ? String(v) : null);
  }
  logPersonaAction(userId, "authority.limits", 0);
}
/** Save the three-step DOA policy (owner 2026-12-24); from then on it replaces the amount tiers, the per-position limits and the fund rule. */
export function checkPin(userId: number, pin: string): void {
  const st = verifyAdminPin(userId, pin);
  if (!st.ok) throw new AuthorityError("invalid", st.reason === "no_pin" ? "ยังไม่ได้ตั้ง PIN ของคุณ" : "PIN ไม่ถูกต้อง");
}
export function setDoaPolicy(raw: unknown, userId: number, pin?: string): void {
  if (doaPolicy()) checkPin(userId, pin ?? "");   // changing a saved policy needs the owner's PIN (owner 2026-12-24)
  const pol = sanitizePolicy(raw);
  const bad = policyProblem(pol);
  if (bad) throw new AuthorityError("invalid", bad);
  putSetting("doa_policy", JSON.stringify(pol));
  logPersonaAction(userId, "authority.doa_policy", 0);
}
/** The rule a PR beyond its quota must meet (instead of its amount tier). */
export function setOverQuotaRule(rule: string, userId: number): void {
  const n = normalizeRule(specOf(rule));
  if (!n) throw new AuthorityError("invalid", "เกณฑ์ไม่ถูกต้อง");
  putSetting("over_quota_rule", n);
  logPersonaAction(userId, "authority.over_quota_rule", 0);
}

/** The departments on a branch's org chart with the people holding หัวหน้าแผนก / หัวหน้างาน in each, and who the chart suggests as head (the first person placed in it). */
function deptRows(branchId: number): Array<{ name: string; dh: number[]; sup: number[]; suggested: number | null }> {
  const db = getDb();
  const held = db.prepare("SELECT department, position, user_id FROM pr_dept_positions WHERE branch_id = ?").all(branchId) as Array<{ department: string; position: "dh" | "sup"; user_id: number }>;
  return departmentsOf(branchId).map((name) => {
    const top = db.prepare(`SELECT n.user_id FROM org_chart_nodes n
        WHERE n.branch_id = ? AND TRIM(n.department) = ? AND NOT EXISTS (SELECT 1 FROM org_chart_edges e JOIN org_chart_nodes pn ON pn.id = e.parent_node_id WHERE e.node_id = n.id AND TRIM(pn.department) = TRIM(n.department))
        ORDER BY n.sort_order, n.id LIMIT 1`).get(branchId, name) as { user_id: number } | undefined;
    return { name, dh: held.filter((h) => h.department === name && h.position === "dh").map((h) => h.user_id), sup: held.filter((h) => h.department === name && h.position === "sup").map((h) => h.user_id), suggested: top?.user_id ?? null };
  });
}

/** Hand out หัวหน้าแผนก / หัวหน้างาน of ONE department (it must be on the branch's org chart): replaces that position's list for the department. */
export function setDeptPositionHolders(branchId: number, department: string, position: string, userIds: number[], userId: number): void {
  const db = getDb();
  if (position !== "dh" && position !== "sup") throw new AuthorityError("invalid", "ตำแหน่งไม่ถูกต้อง");
  if (!db.prepare("SELECT 1 FROM branches WHERE id = ?").get(branchId)) throw new AuthorityError("not_found", "ไม่พบสาขา");
  if (!departmentsOf(branchId).includes(department)) throw new AuthorityError("invalid", "ไม่พบแผนกนี้ในผังองค์กรของสาขา");
  const ids = [...new Set(userIds)];
  if (ids.length > 30) throw new AuthorityError("invalid", "ตั้งได้ไม่เกิน 30 คนต่อตำแหน่ง");
  for (const id of ids) if (!db.prepare("SELECT 1 FROM users WHERE id = ? AND status NOT IN ('disabled','resigned','terminated') AND COALESCE(is_test_account,0) = 0").get(id)) throw new AuthorityError("invalid", "ผู้ใช้ไม่ถูกต้อง");
  db.transaction(() => {
    db.prepare("DELETE FROM pr_dept_positions WHERE branch_id = ? AND department = ? AND position = ?").run(branchId, department, position);
    const ins = db.prepare("INSERT INTO pr_dept_positions (branch_id, department, user_id, position) VALUES (?,?,?,?)");
    ids.forEach((id) => ins.run(branchId, department, id, position));
  })();
  logPersonaAction(userId, "authority.dept_positions", branchId);
}

/** The rule for a PR paid out of money already requested for the week (within what was transferred to its account). */
export function setFundRule(rule: string, userId: number): void {
  const n = normalizeRule(specOf(rule));
  if (!n) throw new AuthorityError("invalid", "เกณฑ์ไม่ถูกต้อง");
  putSetting("fund_rule", n);
  logPersonaAction(userId, "authority.fund_rule", 0);
}

/** The executives named for one branch: only they (plus the top executive and the system owner) act on its PRs; an empty list goes back to "executives of the same company". */
export function setBranchExecs(branchId: number, userIds: number[], userId: number): void {
  const db = getDb();
  if (!db.prepare("SELECT 1 FROM branches WHERE id = ?").get(branchId)) throw new AuthorityError("not_found", "ไม่พบสาขา");
  const ids = [...new Set(userIds)], ok = new Set(executiveIds());
  if (ids.length > 30) throw new AuthorityError("invalid", "ตั้งได้ไม่เกิน 30 คน");
  if (ids.some((id) => !ok.has(id))) throw new AuthorityError("invalid", "ผู้อนุมัติของสาขาต้องเป็นผู้บริหาร");
  db.transaction(() => {
    db.prepare("DELETE FROM pr_branch_execs WHERE branch_id = ?").run(branchId);
    const ins = db.prepare("INSERT INTO pr_branch_execs (branch_id, user_id) VALUES (?,?)");
    ids.forEach((id) => ins.run(branchId, id));
  })();
  logPersonaAction(userId, "authority.branch_execs", branchId);
}

// ── The delegation of authority as a sheet + its always-current public link (owner 2027-01-02) ──
import { buildDoaSheet, type DoaSheet } from "./doa-sheet";
import { randomBytes } from "node:crypto";

/** The sheet as it is RIGHT NOW (policy, people and branch holders are read fresh every call). */
export function currentDoaSheet(): DoaSheet {
  const s = authoritySnapshot();
  const nm = (id: number) => (s.staff.find((x: { id: number; name: string }) => x.id === id)?.name ?? `#${id}`);
  const updated = (getDb().prepare("SELECT MAX(created_at) AS t FROM persona_activity_log WHERE action LIKE 'authority.%' AND action NOT LIKE 'authority.share.%'").get() as { t: string | null } | undefined)?.t;
  return buildDoaSheet({
    policy: s.policy, fallback: s.defaultPolicy,
    ceo: s.people.filter((p: { top: boolean }) => p.top).map((p: { id: number }) => nm(p.id)),
    clevel: s.people.filter((p: { cLevel: boolean; top: boolean }) => p.cLevel && !p.top).map((p: { id: number }) => nm(p.id)),
    updatedAt: (updated ?? new Date().toISOString()).slice(0, 10),
    branches: s.branches.map((b: { name: string; positions: Record<"am" | "bh" | "dh" | "sup", number[]> }) => ({ name: b.name, am: b.positions.am.map(nm), bm: b.positions.bh.map(nm), hod: b.positions.dh.map(nm), sup: b.positions.sup.map(nm) }))
  });
}
const SHARE_KEY = "doa_share_token";
export function doaShareToken(): string | null { return (getDb().prepare("SELECT value FROM pr_authority_settings WHERE key = ?").get(SHARE_KEY) as { value: string } | undefined)?.value ?? null; }
export function createDoaShareToken(userId: number): string {
  const t = randomBytes(16).toString("hex");
  getDb().prepare("INSERT INTO pr_authority_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(SHARE_KEY, t);
  logPersonaAction(userId, "authority.share.create", 0);
  return t;
}
export function revokeDoaShareToken(userId: number): void {
  getDb().prepare("DELETE FROM pr_authority_settings WHERE key = ?").run(SHARE_KEY);
  logPersonaAction(userId, "authority.share.revoke", 0);
}
