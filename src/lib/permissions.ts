// Permissions by position — server side (owner 2026-12-27). The pure rules are in permissions-catalog.ts.
//   can(user, key, { branchId?, department? })  → the decision (allowed / limit / scope / round-bound) for that person
//   permitted(user, key, { branchId, amount })   → true/false, the limit checked
// A feature switches over to this in its own release; until the policy for a key has been saved (policyConfigured), the feature keeps its old rule.
import { getDb, logPersonaAction } from "./db";
import { POSITIONS, type Position } from "./approval-rule";
import { executiveIds, topExecIds, rolesFor } from "./pr-authority";
import { checkPin } from "./pr-authority-admin";
import { PERMISSIONS, permDef, resolve, sanitizeRows, withinLimit, type Decision, type Held, type Override, type PermDef, type PosGrant, type PolicyInput } from "./permissions-catalog";

export class PermError extends Error { constructor(public code: "invalid" | "not_found" | "forbidden", msg: string) { super(msg); } }
type Who = { id: number; role: string };
const ACTIVE = "status NOT IN ('disabled','resigned','terminated')";

type PosRow = { permission_key: string; position: Position; limit_value: number | null; scope: "own_branch" | "all"; round_bound: number };
const toGrant = (r: PosRow): PosGrant => ({ allowed: true, limit: r.limit_value, scope: r.scope, roundBound: r.round_bound === 1 });

/** The saved policy of one permission: position → what it has. */
export function policyOf(key: string): Partial<Record<Position, PosGrant>> {
  const out: Partial<Record<Position, PosGrant>> = {};
  for (const r of getDb().prepare("SELECT * FROM position_permissions WHERE permission_key = ?").all(key) as PosRow[]) out[r.position] = toGrant(r);
  return out;
}
/** True once the owner has saved a policy for this permission (a feature then follows it instead of its old rule). */
export const policyConfigured = (key: string): boolean => !!getDb().prepare("SELECT 1 FROM position_permissions WHERE permission_key = ? LIMIT 1").get(key)
  || !!getDb().prepare("SELECT 1 FROM pr_authority_settings WHERE key = ? LIMIT 1").get(`perm_saved:${key}`);

/** Replace the policy of one permission (PIN needed once a policy exists for it). An empty selection is a policy too: nobody has it. */
export function savePolicy(key: string, raw: PolicyInput, userId: number, pin: string): void {
  const def = permDef(key);
  if (!def) throw new PermError("not_found", "ไม่พบสิทธิ์นี้");
  checkPinOrThrow(userId, pin);
  const rows = sanitizeRows(def, raw);
  const db = getDb();
  db.transaction(() => {
    db.prepare("DELETE FROM position_permissions WHERE permission_key = ?").run(key);
    const ins = db.prepare("INSERT INTO position_permissions (permission_key, position, limit_value, scope, round_bound) VALUES (?,?,?,?,?)");
    for (const p of POSITIONS) { const r = rows[p]; if (r) ins.run(key, p, r.limit, r.scope, r.roundBound ? 1 : 0); }
    db.prepare("INSERT INTO pr_authority_settings (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run(`perm_saved:${key}`);
  })();
  logPersonaAction(userId, `permissions.policy.${key}`, 0);
}
function checkPinOrThrow(userId: number, pin: string): void {
  try { checkPin(userId, pin); } catch (e) { throw new PermError("invalid", e instanceof Error ? e.message : "PIN ไม่ถูกต้อง"); }
}

// ── who holds which position ──
/** Every position each active person holds anywhere (top / exec from the executive flags, the rest from the branch and department lists). */
export function allPositionHolders(): Map<number, Set<Position>> {
  const db = getDb(), m = new Map<number, Set<Position>>();
  const add = (id: number, p: Position) => { (m.get(id) ?? m.set(id, new Set()).get(id)!).add(p); };
  for (const id of topExecIds()) add(id, "top");
  for (const id of executiveIds()) add(id, "exec");
  for (const t of ["pr_approver_positions", "pr_dept_positions"]) {
    for (const r of db.prepare(`SELECT p.user_id, p.position FROM ${t} p JOIN users u ON u.id = p.user_id WHERE u.${ACTIVE}`).all() as Array<{ user_id: number; position: Position }>) add(r.user_id, r.position);
  }
  return m;
}
function heldBy(userId: number, branchId: number | null, department: string | null): Held[] {
  const everywhere = allPositionHolders().get(userId) ?? new Set<Position>();
  const here = branchId == null ? everywhere : rolesFor(branchId, department)(userId);
  return POSITIONS.filter((p) => everywhere.has(p) || here.has(p)).map((p) => ({ position: p, local: here.has(p) }));
}
function activeOverrides(userId: number, key: string): Override[] {
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  return (getDb().prepare("SELECT effect, limit_value, scope, round_bound FROM user_permission_overrides WHERE user_id = ? AND permission_key = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at >= ?)")
    .all(userId, key, today) as Array<{ effect: "grant" | "deny"; limit_value: number | null; scope: "own_branch" | "all"; round_bound: number }>)
    .map((o) => ({ effect: o.effect, limit: o.limit_value, scope: o.scope, roundBound: o.round_bound === 1 }));
}

export function can(user: Who, key: string, ctx: { branchId?: number | null; department?: string | null } = {}): Decision {
  return resolve(user.role === "super_admin", heldBy(user.id, ctx.branchId ?? null, ctx.department ?? null), policyOf(key), activeOverrides(user.id, key));
}
export function permitted(user: Who, key: string, ctx: { branchId?: number | null; department?: string | null; amount?: number | null } = {}): boolean {
  return withinLimit(can(user, key, ctx), ctx.amount);
}

// ── the gate a feature calls ──
/**
 * Once the owner has SAVED a policy for this permission, the person must also hold it (position + limit + branch) — on top of the feature's own
 * rule (owner 2026-12-28: round 2). No saved policy → always ok, so nothing changes until the owner decides. The owner (super admin) always passes.
 */
export function policyGate(user: Who, key: string, ctx: { branchId?: number | null; amount?: number | null } = {}): { ok: true } | { ok: false; message: string } {
  if (user.role === "super_admin" || !policyConfigured(key)) return { ok: true };
  const def = permDef(key), d = can(user, key, { branchId: ctx.branchId ?? null });
  if (!d.allowed) return { ok: false, message: `ตำแหน่งของคุณไม่มีสิทธิ์${def ? ` ${def.labelTh}` : ""} ตามที่เจ้าของระบบกำหนด` };
  if (!withinLimit(d, ctx.amount)) return { ok: false, message: `เกินวงเงินของตำแหน่งคุณ (ไม่เกิน ${(d.limit ?? 0).toLocaleString("th-TH")} ${def?.unit ?? ""}) ต้องให้ตำแหน่งที่สูงกว่าพิจารณา` };
  return { ok: true };
}

// ── reports ──
/** "What can this person do": every permission with the decision. */
export function effectiveFor(userId: number): Array<{ def: PermDef; decision: Decision }> {
  const u = getDb().prepare("SELECT id, role FROM users WHERE id = ?").get(userId) as Who | undefined;
  if (!u) throw new PermError("not_found", "ไม่พบพนักงาน");
  return PERMISSIONS.map((def) => ({ def, decision: can(u, def.key) }));
}
/** "Who holds this permission": people with a position that has it, a grant exception, or a super admin; deny exceptions are listed apart. */
export function holdersOf(key: string): Array<{ userId: number; name: string; positions: Position[]; decision: Decision }> {
  const db = getDb();
  const users = db.prepare(`SELECT id, role, display_name, title_prefix FROM users WHERE ${ACTIVE} AND role IN ('staff','admin','super_admin') AND COALESCE(is_test_account, 0) = 0`).all() as Array<Who & { display_name: string; title_prefix: string | null }>;
  const holders = allPositionHolders();
  return users.map((u) => ({ userId: u.id, name: `${u.title_prefix ?? ""}${u.display_name}`, positions: POSITIONS.filter((p) => holders.get(u.id)?.has(p)), decision: can(u, key) }))
    .filter((r) => r.decision.allowed).sort((a, b) => a.name.localeCompare(b.name, "th"));
}

// ── individual exceptions ──
export type OverrideRow = { id: number; userId: number; userName: string; key: string; effect: "grant" | "deny"; limit: number | null; scope: "own_branch" | "all"; roundBound: boolean; reason: string; expiresAt: string | null; createdAt: string; createdByName: string | null; active: boolean };
export function listOverrides(includeEnded = false): OverrideRow[] {
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const rows = getDb().prepare(`SELECT o.*, u.display_name AS uname, u.title_prefix AS upre, c.display_name AS cname FROM user_permission_overrides o JOIN users u ON u.id = o.user_id LEFT JOIN users c ON c.id = o.created_by ORDER BY o.id DESC LIMIT 300`).all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: r.id as number, userId: r.user_id as number, userName: `${(r.upre as string | null) ?? ""}${r.uname as string}`, key: r.permission_key as string, effect: r.effect as "grant" | "deny",
    limit: (r.limit_value as number | null) ?? null, scope: r.scope as "own_branch" | "all", roundBound: r.round_bound === 1, reason: r.reason as string, expiresAt: (r.expires_at as string | null) ?? null,
    createdAt: r.created_at as string, createdByName: (r.cname as string | null) ?? null,
    active: r.revoked_at == null && (r.expires_at == null || (r.expires_at as string) >= today)
  })).filter((r) => includeEnded || r.active);
}
export function addOverride(a: { userId: number; key: string; effect: "grant" | "deny"; limit?: number | null; scope?: "own_branch" | "all"; roundBound?: boolean; reason: string; expiresAt?: string | null }, adminId: number, pin: string): number {
  const def = permDef(a.key);
  if (!def) throw new PermError("not_found", "ไม่พบสิทธิ์นี้");
  checkPinOrThrow(adminId, pin);
  if (!getDb().prepare(`SELECT 1 FROM users WHERE id = ? AND ${ACTIVE}`).get(a.userId)) throw new PermError("not_found", "ไม่พบพนักงาน");
  const reason = (a.reason ?? "").trim();
  if (reason.length < 5) throw new PermError("invalid", "ต้องระบุเหตุผลอย่างน้อย 5 ตัวอักษร");
  const exp = a.expiresAt && /^\d{4}-\d{2}-\d{2}$/.test(a.expiresAt) ? a.expiresAt : null;
  const roundBound = !!def.roundBoundCapable && a.roundBound === true;
  if (!exp && !roundBound) throw new PermError("invalid", "ข้อยกเว้นต้องมีวันสิ้นสุด หรือจำกัดเฉพาะรอบของรายการ");
  const lim = def.kind === "limit" && a.limit != null && Number.isFinite(Number(a.limit)) && Number(a.limit) >= 0 ? Number(a.limit) : null;
  const id = Number(getDb().prepare("INSERT INTO user_permission_overrides (user_id, permission_key, effect, limit_value, scope, round_bound, reason, expires_at, created_by) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(a.userId, a.key, a.effect === "deny" ? "deny" : "grant", lim, a.scope === "all" ? "all" : "own_branch", roundBound ? 1 : 0, reason.slice(0, 300), exp, adminId).lastInsertRowid);
  logPersonaAction(adminId, `permissions.override.add.${a.key}`, a.userId);
  return id;
}
export function revokeOverride(id: number, adminId: number, pin: string): void {
  checkPinOrThrow(adminId, pin);
  const r = getDb().prepare("UPDATE user_permission_overrides SET revoked_at = datetime('now'), revoked_by = ? WHERE id = ? AND revoked_at IS NULL").run(adminId, id);
  if (!r.changes) throw new PermError("not_found", "ไม่พบข้อยกเว้นนี้");
  logPersonaAction(adminId, "permissions.override.revoke", id);
}
