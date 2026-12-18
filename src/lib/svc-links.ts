// Count a person's hours from another company's branch into a branch's Service Charge pool (owner 2026-12-01).
// GAF-05 / GAF-06 work at HYPOPLARAEMIA (อิคิไก เวลล์เทรด) but are rostered and clock at GROGGY AND FRIENDS (ศาลาชิลล์). A link says: from this day, this
// person's minutes at the SOURCE branch count in the TARGET branch's pool, by the ordinary SVC rules (roster-clamped, 8 h cap, no day without a shift, no
// incomplete punches). The source branch's own pool stops counting the same minutes for the same days, so nothing is paid twice.
//
// Rules kept here (not in the screens):
//   • only a super admin, or an admin of a branch of the TARGET company, may create or change a link (canManageSvcLinks);
//   • a month that is already closed (the target's or the source's payout batch is finalized / paid / posted) can never change: a link can only be created,
//     moved, ended or deleted where every month whose coverage changes is still open;
//   • one person has at most one link on any day; source and target belong to different companies (the same-company case is the old mid-day transfer);
//   • the person must be a member of the source branch; SVC months before the system's own computing started cannot be linked.
import { getDb, logPersonaAction } from "./db";
import { SVC_SYSTEM_START_MONTH } from "./service-charge";

export class SvcLinkError extends Error {
  constructor(public code: "forbidden" | "invalid" | "not_found" | "same_company" | "not_member" | "overlap" | "month_closed" | "too_early", public detail?: string) { super(code); }
}
export const SVC_LINK_ERROR_TH: Record<SvcLinkError["code"], string> = {
  forbidden: "เฉพาะผู้ดูแลระบบของบริษัทปลายทางเท่านั้นที่ตั้งค่านี้ได้", invalid: "ข้อมูลไม่ถูกต้อง", not_found: "ไม่พบรายการ",
  same_company: "สาขาต้นทางและปลายทางต้องเป็นคนละบริษัท", not_member: "พนักงานไม่ได้เป็นสมาชิกของสาขาต้นทาง",
  overlap: "พนักงานคนนี้มีการตั้งค่าที่ซ้อนช่วงวันที่นี้อยู่แล้ว", month_closed: "เดือนนี้ปิดยอดแล้ว แก้ไม่ได้ (มีผลเฉพาะเดือนที่ยังเปิดอยู่)",
  too_early: "ตั้งค่าย้อนไปก่อนเดือนที่ระบบเริ่มคำนวณเซอร์วิสชาร์จ ไม่ได้"
};

export type SvcLink = {
  id: number; userId: number; userName: string; employeeCode: string | null;
  sourceBranchId: number; sourceBranchName: string; targetBranchId: number; targetBranchName: string;
  effectiveFrom: string; effectiveTo: string | null; note: string | null; createdAt: string;
};

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const todayBkk = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const ymOf = (d: string) => d.slice(0, 7);
const lastDay = (ym: string) => { const [y, m] = ym.split("-").map(Number); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`; };
const addMonths = (ym: string, n: number) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); };

const SELECT = `SELECT l.id, l.user_id, COALESCE(u.title_prefix, '') || u.display_name AS user_name, u.employee_code, l.source_branch_id, sb.name AS source_name, l.target_branch_id, tb.name AS target_name,
    l.effective_from, l.effective_to, l.note, l.created_at
  FROM svc_branch_links l JOIN users u ON u.id = l.user_id JOIN branches sb ON sb.id = l.source_branch_id JOIN branches tb ON tb.id = l.target_branch_id`;
type Row = { id: number; user_id: number; user_name: string; employee_code: string | null; source_branch_id: number; source_name: string; target_branch_id: number; target_name: string; effective_from: string; effective_to: string | null; note: string | null; created_at: string };
const toLink = (r: Row): SvcLink => ({ id: r.id, userId: r.user_id, userName: r.user_name, employeeCode: r.employee_code, sourceBranchId: r.source_branch_id, sourceBranchName: r.source_name, targetBranchId: r.target_branch_id,
  targetBranchName: r.target_name, effectiveFrom: r.effective_from, effectiveTo: r.effective_to, note: r.note, createdAt: r.created_at });

export const listLinksForUser = (userId: number): SvcLink[] => (getDb().prepare(`${SELECT} WHERE l.user_id = ? ORDER BY l.effective_from DESC`).all(userId) as Row[]).map(toLink);
export const listLinksForTarget = (targetBranchId: number): SvcLink[] => (getDb().prepare(`${SELECT} WHERE l.target_branch_id = ? ORDER BY l.effective_from DESC, u.display_name`).all(targetBranchId) as Row[]).map(toLink);
export const getLink = (id: number): SvcLink | null => { const r = getDb().prepare(`${SELECT} WHERE l.id = ?`).get(id) as Row | undefined; return r ? toLink(r) : null; };

// ── what the SVC engine reads ────────────────────────────────────────────────
/** A link clamped to one month: the days of the month on which the person's source-branch hours count at the target. */
export type LinkSpan = { linkId: number; userId: number; sourceBranchId: number; sourceBranchName: string; targetBranchId: number; from: string; to: string };

function spansOf(rows: Row[], ym: string): LinkSpan[] {
  const a = `${ym}-01`, b = lastDay(ym);
  return rows.map((r) => ({ linkId: r.id, userId: r.user_id, sourceBranchId: r.source_branch_id, sourceBranchName: r.source_name, targetBranchId: r.target_branch_id,
    from: r.effective_from > a ? r.effective_from : a, to: r.effective_to && r.effective_to < b ? r.effective_to : b })).filter((s) => s.from <= s.to);
}
/** People whose hours at another branch count INTO this branch in the month. */
export function linkSpansIntoBranch(targetBranchId: number, ym: string): LinkSpan[] {
  if (ym < SVC_SYSTEM_START_MONTH) return [];
  return spansOf(getDb().prepare(`${SELECT} WHERE l.target_branch_id = ? AND l.effective_from <= ? AND (l.effective_to IS NULL OR l.effective_to >= ?)`).all(targetBranchId, lastDay(ym), `${ym}-01`) as Row[], ym);
}
/** People whose hours at THIS branch count somewhere else in the month — the source branch's own pool must leave those days out. */
export function linkSpansOutOfBranch(sourceBranchId: number, ym: string): LinkSpan[] {
  if (ym < SVC_SYSTEM_START_MONTH) return [];
  return spansOf(getDb().prepare(`${SELECT} WHERE l.source_branch_id = ? AND l.effective_from <= ? AND (l.effective_to IS NULL OR l.effective_to >= ?)`).all(sourceBranchId, lastDay(ym), `${ym}-01`) as Row[], ym);
}
export const dateInSpan = (s: { from: string; to: string }, date: string) => date >= s.from && date <= s.to;
/** The link (if any) that makes `userId`'s hours of `date` count in a branch other than where they were worked. */
export function linkOn(userId: number, date: string): SvcLink | null {
  const r = getDb().prepare(`${SELECT} WHERE l.user_id = ? AND l.effective_from <= ? AND (l.effective_to IS NULL OR l.effective_to >= ?) LIMIT 1`).get(userId, date, date) as Row | undefined;
  return r ? toLink(r) : null;
}

// ── who may manage ───────────────────────────────────────────────────────────
type Actor = { id: number; role: string; adminBranchIds: number[] };
const companyOf = (branchId: number): number | null => (getDb().prepare("SELECT company_id AS c FROM branches WHERE id = ?").get(branchId) as { c: number | null } | undefined)?.c ?? null;
/** A super admin, or an admin of a branch that belongs to the TARGET branch's company. Never the source company's admins. */
export function canManageSvcLinks(actor: Actor, targetBranchId: number): boolean {
  if (actor.role === "super_admin") return true;
  if (actor.role !== "admin") return false;
  const c = companyOf(targetBranchId);
  return c != null && actor.adminBranchIds.some((b) => companyOf(b) === c);
}

// ── closed months ────────────────────────────────────────────────────────────
const CLOSED = new Set(["finalized", "paid", "posted"]);
export function isSvcMonthClosed(branchId: number, ym: string): boolean {
  const r = getDb().prepare("SELECT status FROM svc_payout_batches WHERE branch_id = ? AND year_month = ?").get(branchId, ym) as { status: string } | undefined;
  return !!r && CLOSED.has(r.status);
}
/** Months of a period that matter for the closed-month rule (open-ended periods are looked at up to next month). */
function monthsCovered(from: string, to: string | null, today: string): string[] {
  const horizon = addMonths(ymOf(today), 1);
  const endYm = to ? (ymOf(to) < horizon ? ymOf(to) : horizon) : horizon;
  const out: string[] = [];
  for (let m = ymOf(from); m <= endYm && out.length < 60; m = addMonths(m, 1)) out.push(m);
  return out;
}
/** Every month whose coverage changes between the old and the new period must still be open (for both branches). */
function assertOpen(oldP: { from: string; to: string | null } | null, newP: { from: string; to: string | null } | null, branches: number[], today: string): void {
  const cover = (p: { from: string; to: string | null } | null) => new Set(p ? monthsCovered(p.from, p.to, today) : []);
  const a = cover(oldP), b = cover(newP);
  const changed = new Set<string>();
  for (const m of a) if (!b.has(m)) changed.add(m);
  for (const m of b) if (!a.has(m)) changed.add(m);
  // a change of the start or end DAY inside a month that stays covered also changes that month
  if (oldP && newP) {
    if (oldP.from !== newP.from) { changed.add(ymOf(oldP.from)); changed.add(ymOf(newP.from)); }
    if ((oldP.to ?? "") !== (newP.to ?? "")) { if (oldP.to) changed.add(ymOf(oldP.to)); if (newP.to) changed.add(ymOf(newP.to)); if (!oldP.to || !newP.to) changed.add(addMonths(ymOf(today), 1)); }
  }
  for (const m of changed) for (const br of branches) if (isSvcMonthClosed(br, m)) throw new SvcLinkError("month_closed", m);
}

// ── write ────────────────────────────────────────────────────────────────────
export type LinkInput = { userId: number; sourceBranchId: number; targetBranchId: number; effectiveFrom: string; effectiveTo?: string | null; note?: string | null };

function validate(i: LinkInput): void {
  if (!YMD.test(i.effectiveFrom) || (i.effectiveTo != null && (!YMD.test(i.effectiveTo) || i.effectiveTo < i.effectiveFrom))) throw new SvcLinkError("invalid");
  if (i.sourceBranchId === i.targetBranchId) throw new SvcLinkError("invalid");
  const db = getDb();
  if (!db.prepare("SELECT 1 FROM users WHERE id = ?").get(i.userId) || !db.prepare("SELECT 1 FROM branches WHERE id = ?").get(i.sourceBranchId) || !db.prepare("SELECT 1 FROM branches WHERE id = ?").get(i.targetBranchId)) throw new SvcLinkError("not_found");
  const cs = companyOf(i.sourceBranchId), ct = companyOf(i.targetBranchId);
  if (cs != null && cs === ct) throw new SvcLinkError("same_company");
  if (!db.prepare("SELECT 1 FROM user_branches WHERE user_id = ? AND branch_id = ?").get(i.userId, i.sourceBranchId)) throw new SvcLinkError("not_member");
  if (ymOf(i.effectiveFrom) < SVC_SYSTEM_START_MONTH) throw new SvcLinkError("too_early");
}
function assertNoOverlap(userId: number, from: string, to: string | null, exceptId: number | null): void {
  const clash = getDb().prepare(`SELECT 1 FROM svc_branch_links WHERE user_id = ? AND id <> ? AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?) LIMIT 1`).get(userId, exceptId ?? 0, to ?? "9999-12-31", from);
  if (clash) throw new SvcLinkError("overlap");
}
const audit = (linkId: number | null, userId: number, action: string, before: unknown, after: unknown, by: number) =>
  getDb().prepare("INSERT INTO svc_branch_link_audit (link_id, user_id, action, before_json, after_json, by_user_id) VALUES (?,?,?,?,?,?)").run(linkId, userId, action, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, by);

export function createLink(i: LinkInput, actor: Actor, today = todayBkk()): number {
  if (!canManageSvcLinks(actor, i.targetBranchId)) throw new SvcLinkError("forbidden");
  validate(i);
  assertNoOverlap(i.userId, i.effectiveFrom, i.effectiveTo ?? null, null);
  assertOpen(null, { from: i.effectiveFrom, to: i.effectiveTo ?? null }, [i.targetBranchId, i.sourceBranchId], today);
  const db = getDb();
  const id = Number(db.prepare("INSERT INTO svc_branch_links (user_id, source_branch_id, target_branch_id, effective_from, effective_to, note, created_by) VALUES (?,?,?,?,?,?,?)")
    .run(i.userId, i.sourceBranchId, i.targetBranchId, i.effectiveFrom, i.effectiveTo ?? null, (i.note ?? "").trim().slice(0, 300) || null, actor.id).lastInsertRowid);
  audit(id, i.userId, "create", null, i, actor.id);
  logPersonaAction(actor.id, "svc_link.create", id);
  return id;
}

export function updateLink(id: number, patch: { effectiveFrom?: string; effectiveTo?: string | null; note?: string | null }, actor: Actor, today = todayBkk()): void {
  const cur = getLink(id);
  if (!cur) throw new SvcLinkError("not_found");
  if (!canManageSvcLinks(actor, cur.targetBranchId)) throw new SvcLinkError("forbidden");
  const next: LinkInput = { userId: cur.userId, sourceBranchId: cur.sourceBranchId, targetBranchId: cur.targetBranchId,
    effectiveFrom: patch.effectiveFrom ?? cur.effectiveFrom, effectiveTo: patch.effectiveTo !== undefined ? patch.effectiveTo : cur.effectiveTo, note: patch.note !== undefined ? patch.note : cur.note };
  validate(next);
  assertNoOverlap(cur.userId, next.effectiveFrom, next.effectiveTo ?? null, id);
  assertOpen({ from: cur.effectiveFrom, to: cur.effectiveTo }, { from: next.effectiveFrom, to: next.effectiveTo ?? null }, [cur.targetBranchId, cur.sourceBranchId], today);
  getDb().prepare("UPDATE svc_branch_links SET effective_from = ?, effective_to = ?, note = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?")
    .run(next.effectiveFrom, next.effectiveTo ?? null, (next.note ?? "").toString().trim().slice(0, 300) || null, actor.id, id);
  audit(id, cur.userId, "update", { from: cur.effectiveFrom, to: cur.effectiveTo, note: cur.note }, { from: next.effectiveFrom, to: next.effectiveTo ?? null, note: next.note ?? null }, actor.id);
  logPersonaAction(actor.id, "svc_link.update", id);
}

export function deleteLink(id: number, actor: Actor, today = todayBkk()): void {
  const cur = getLink(id);
  if (!cur) throw new SvcLinkError("not_found");
  if (!canManageSvcLinks(actor, cur.targetBranchId)) throw new SvcLinkError("forbidden");
  assertOpen({ from: cur.effectiveFrom, to: cur.effectiveTo }, null, [cur.targetBranchId, cur.sourceBranchId], today);
  getDb().prepare("DELETE FROM svc_branch_links WHERE id = ?").run(id);
  audit(id, cur.userId, "delete", { from: cur.effectiveFrom, to: cur.effectiveTo, note: cur.note }, null, actor.id);
  logPersonaAction(actor.id, "svc_link.delete", id);
}

/** For the picker: people who could be linked into `targetBranchId` — members of branches of OTHER companies, found by employee code. Only code and name leave the source company. */
export function searchLinkablePeople(targetBranchId: number, query: string): Array<{ userId: number; employeeCode: string | null; name: string; sourceBranches: Array<{ id: number; name: string }> }> {
  const q = query.trim();   // empty = list everyone linkable (the picker shows the whole list up front)
  const ct = companyOf(targetBranchId);
  const rows = getDb().prepare(`
    SELECT u.id, u.employee_code AS code, COALESCE(u.title_prefix, '') || u.display_name AS name
      FROM users u
     WHERE u.status IN ('active', 'pending_invite') AND COALESCE(u.is_test_account, 0) = 0 AND u.role IN ('staff', 'admin')
       AND (u.employee_code LIKE ? OR u.display_name LIKE ?)
       AND EXISTS (SELECT 1 FROM user_branches ub JOIN branches b ON b.id = ub.branch_id WHERE ub.user_id = u.id AND (b.company_id IS NOT ? OR b.company_id IS NULL))
     ORDER BY u.employee_code COLLATE NOCASE LIMIT 300`).all(`${q}%`, `%${q}%`, ct) as Array<{ id: number; code: string | null; name: string }>;
  return rows.map((r) => ({ userId: r.id, employeeCode: r.code, name: r.name, sourceBranches:
    (getDb().prepare(`SELECT b.id, b.name FROM user_branches ub JOIN branches b ON b.id = ub.branch_id WHERE ub.user_id = ? AND (b.company_id IS NOT ? OR b.company_id IS NULL) ORDER BY b.name`).all(r.id, ct) as Array<{ id: number; name: string }>) }));
}

/** Same-day clash check for the roster page (owner 2026-12-01): does this person already have a WORK shift at a DIFFERENT branch that day?
 *  Generic wording for everyone (no branch/time leaves another company); a person who is SVC-linked to/from this branch gets the branch name and shift time,
 *  because their hours at the other branch feed this branch's pool. */
export function crossBranchShiftWarning(userId: number, date: string, activeBranchId: number): string | null {
  const rows = getDb().prepare(`
    SELECT ra.branch_id AS bid, b.name AS bname, sc.start_time AS st, sc.end_time AS et
      FROM roster_assignments ra JOIN shift_codes sc ON sc.id = ra.shift_code_id JOIN branches b ON b.id = ra.branch_id
     WHERE ra.user_id = ? AND ra.assignment_date = ? AND sc.kind = 'work' AND ra.branch_id <> ?`).all(userId, date, activeBranchId) as Array<{ bid: number; bname: string; st: string | null; et: string | null }>;
  if (rows.length === 0) return null;
  const link = linkOn(userId, date);
  const linked = link && (link.targetBranchId === activeBranchId || link.sourceBranchId === activeBranchId);
  if (!linked) return "พนักงานคนนี้มีกะที่สาขาอื่นในวันเดียวกันแล้ว — ตรวจสอบว่าเวลาไม่ซ้อนกัน";
  const o = rows.find((r) => r.bid === link.sourceBranchId || r.bid === link.targetBranchId) ?? rows[0];
  return `พนักงานคนนี้มีกะที่ ${o.bname} ในวันเดียวกัน (${o.st ?? "?"}–${o.et ?? "?"}) และชั่วโมงที่นั่นถูกนับกองเซอร์วิสชาร์จ ร่วมกัน — ตรวจสอบว่าเวลาไม่ซ้อนกัน`;
}

/** Read-only status for the SOURCE branch's admins: which of their people currently count at another company's SVC pool. */
export function linksOutOfBranchStatus(sourceBranchId: number, today = todayBkk()): SvcLink[] {
  return (getDb().prepare(`${SELECT} WHERE l.source_branch_id = ? AND l.effective_from <= ? AND (l.effective_to IS NULL OR l.effective_to >= ?) ORDER BY u.display_name`).all(sourceBranchId, lastDay(ymOf(today)), `${ymOf(today)}-01`) as Row[]).map(toLink);
}
