// ตำแหน่งงานค่าตอบแทนพิเศษ — hooks into the roster (owner 2026-10-11).
//
//  • releaseInvalidDutyDays: when the roster changes, a booked/assigned day whose holder
//    is no longer on the roster that day becomes an open day at once and the manager is
//    alerted (a row in special_duty_alerts that the notifier sends immediately).
//  • openBookingOnPublish: the manager's "ประกาศตารางงาน" opens booking for a month that
//    is switched on; returns who to tell.
//  • coverageGaps: a day on which no rostered person may take a position (e.g. nobody
//    from the kitchen) — shown to the manager when the roster is published.
// Everything is a no-op for a branch/month where the scheme is off.

import { getDb } from "./db";
import { getMonth, listPositions, advanceMonth, bookingCloseDateFor, audit, daysInMonth, type DutyPosition } from "./special-duty";
import { assignDay, checkAssignment, isOnRoster, type RuleResult } from "./special-duty-rules";
import { sqlNameWithPrefix } from "./name";

type Released = { positionId: number; positionName: string; date: string; userId: number };

function raise(branchId: number, ym: string, kind: string, dedupe: string, payload: unknown): void {
  getDb().prepare(`INSERT OR IGNORE INTO special_duty_alerts (branch_id, year_month, kind, dedupe_key, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(branchId, ym, kind, dedupe, JSON.stringify(payload), new Date().toISOString());
}

/** Called by every roster write (assignment upsert/delete, CSV import, shift-request approval). */
export function releaseInvalidDutyDays(branchId: number, date: string): Released[] {
  const ym = date.slice(0, 7);
  const month = getMonth(branchId, ym);
  if (!month.enabled || month.status === "off" || month.status === "awaiting_roster") return [];
  const db = getDb();
  const rows = db.prepare(`
    SELECT d.id, d.user_id AS uid, p.id AS pid, p.name AS pname
      FROM special_duty_days d JOIN special_duty_positions p ON p.id = d.position_id
     WHERE p.branch_id = ? AND p.year_month = ? AND d.duty_date = ?
       AND d.status IN ('booked','assigned') AND d.absent_by_holder = 0
  `).all(branchId, ym, date) as Array<{ id: number; uid: number; pid: number; pname: string }>;
  const out: Released[] = [];
  for (const r of rows) {
    if (isOnRoster(r.uid, branchId, date)) continue;
    db.prepare("DELETE FROM special_duty_days WHERE id = ?").run(r.id);
    audit({ actorId: null, branchId, yearMonth: ym, entity: "day", entityId: r.id, action: "released_by_roster_change", before: { positionId: r.pid, date, userId: r.uid } });
    raise(branchId, ym, "slot_released", `${r.pid}:${date}`, { positionId: r.pid, positionName: r.pname, date });
    out.push({ positionId: r.pid, positionName: r.pname, date, userId: r.uid });
  }
  return out;
}

// ── days released by a roster change can come back (owner 2026-11-30) ─────────────────────────────
// A roster edit is often delete-then-add (moving someone to another position): for a moment the holder is "not on the roster" and the duty day was
// deleted for good, although the person is on the roster again right afterwards (HYPO, 27 Nov: two holders lost their day that way and could no
// longer send evidence). The release is already written to the audit log with the position, date and holder, so: (1) a later roster write that puts the
// holder back on that date reinstates the day by itself when the slot is still free and the normal rules allow it; (2) the manager can bring back any
// released day by hand, an exception (past day, holder not on that day's roster) only with their explicit say-so.
export type ReleasedDay = { auditId: number; at: string; positionId: number; positionName: string; date: string; userId: number; userName: string; holderOnRoster: boolean };

type RelRow = { id: number; at: string; before_json: string };
const releasedRows = (branchId: number, ym: string): RelRow[] => getDb().prepare(`
  SELECT a.id, a.at, a.before_json FROM special_duty_audit a
   WHERE a.branch_id = ? AND a.year_month = ? AND a.action = 'released_by_roster_change'
     AND NOT EXISTS (SELECT 1 FROM special_duty_audit r WHERE r.action = 'reinstated_after_release' AND r.entity_id = CAST(a.id AS TEXT))
   ORDER BY a.id DESC`).all(branchId, ym) as RelRow[];
const parseRel = (r: RelRow) => { try { const j = JSON.parse(r.before_json) as { positionId: number; date: string; userId: number }; return j && j.positionId && j.date && j.userId ? j : null; } catch { return null; } };
const slotFree = (positionId: number, date: string) => !getDb().prepare("SELECT 1 FROM special_duty_days WHERE position_id = ? AND duty_date = ?").get(positionId, date);

/** Days of the month the roster released and that nobody has taken since — for the manager's "restore" list. */
export function releasedDays(branchId: number, ym: string): ReleasedDay[] {
  const out: ReleasedDay[] = [];
  for (const r of releasedRows(branchId, ym)) {
    const j = parseRel(r); if (!j || !slotFree(j.positionId, j.date)) continue;
    const pos = getDb().prepare("SELECT name FROM special_duty_positions WHERE id = ? AND branch_id = ? AND active = 1").get(j.positionId, branchId) as { name: string } | undefined;
    if (!pos) continue;
    const u = getDb().prepare("SELECT display_name, nickname_th FROM users WHERE id = ?").get(j.userId) as { display_name: string; nickname_th: string | null } | undefined;
    out.push({ auditId: r.id, at: r.at, positionId: j.positionId, positionName: pos.name, date: j.date, userId: j.userId,
      userName: u ? `${u.display_name}${u.nickname_th ? ` (${u.nickname_th})` : ""}` : `#${j.userId}`, holderOnRoster: isOnRoster(j.userId, branchId, j.date) });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** The manager brings a released day back. Refused when the slot has been taken or the month no longer takes assignments; a past day or a holder who is
 *  not on that day's roster needs `override` (the manager's explicit exception). */
export function restoreReleasedDay(args: { branchId: number; yearMonth: string; auditId: number; managerId: number; override?: boolean; asOf?: string }): RuleResult | { ok: false; errors: Array<{ code: string }> } {
  const row = releasedRows(args.branchId, args.yearMonth).find((r) => r.id === args.auditId);
  const j = row ? parseRel(row) : null;
  if (!row || !j) return { ok: false, errors: [{ code: "released_not_found" }] };
  if (!slotFree(j.positionId, j.date)) return { ok: false, errors: [{ code: "slot_taken" }] };
  const r = assignDay({ userId: j.userId, branchId: args.branchId, yearMonth: args.yearMonth, positionId: j.positionId, date: j.date, managerId: args.managerId, override: args.override === true, asOf: args.asOf });
  if (r.ok) audit({ actorId: args.managerId, branchId: args.branchId, yearMonth: args.yearMonth, entity: "released", entityId: args.auditId, action: "reinstated_after_release", after: { ...j, restoredBy: "manager", overridden: "overridden" in r ? r.overridden : [] } });
  return r;
}

/** A roster write for `date` has just happened: give back the days released earlier whose holder is on the roster again and whose slot is still free.
 *  Only what the ordinary assignment rules accept (never a past day, never an exception). */
export function reinstateReleasedDays(branchId: number, date: string, actorId: number): Array<{ positionId: number; userId: number; date: string }> {
  const ym = date.slice(0, 7);
  const month = getMonth(branchId, ym);
  if (!month.enabled || month.status === "off" || month.status === "awaiting_roster") return [];
  const out: Array<{ positionId: number; userId: number; date: string }> = [];
  for (const r of releasedRows(branchId, ym)) {
    const j = parseRel(r);
    if (!j || j.date !== date || !slotFree(j.positionId, j.date)) continue;
    if (!checkAssignment({ userId: j.userId, branchId, yearMonth: ym, positionId: j.positionId, date: j.date }).ok) continue;
    if (!assignDay({ userId: j.userId, branchId, yearMonth: ym, positionId: j.positionId, date: j.date, managerId: actorId }).ok) continue;
    audit({ actorId, branchId, yearMonth: ym, entity: "released", entityId: r.id, action: "reinstated_after_release", after: { ...j, restoredBy: "roster" } });
    out.push(j);
  }
  return out;
}

/** Has this branch put any working shift on its roster for the month? */
export function branchHasRoster(branchId: number, ym: string): boolean {
  return !!getDb().prepare(`SELECT 1 FROM roster_assignments a JOIN shift_codes s ON s.id = a.shift_code_id
     WHERE a.branch_id = ? AND substr(a.assignment_date, 1, 7) = ? AND s.kind = 'work' LIMIT 1`).get(branchId, ym);
}

/** Everyone attached to the branch who may take at least one active position. Not limited to people already on
 *  the month's roster (owner 2026-10-31: ทุกคนที่มีชื่อในตารางต้องได้รับแจ้ง) — only the days they may pick still
 *  follow the roster. */
export function bookingAudience(branchId: number, ym: string): Array<{ userId: number; lineUserId: string | null }> {
  const positions = listPositions(branchId, ym, { activeOnly: true });
  if (positions.length === 0) return [];
  const rows = getDb().prepare(`
    SELECT DISTINCT u.id, u.line_user_id AS line, u.department AS dept
      FROM users u JOIN user_branches ub ON ub.user_id = u.id AND ub.branch_id = ?
     WHERE u.role IN ('staff','admin') AND u.status NOT IN ('disabled','resigned','terminated') AND COALESCE(u.is_test_account,0) = 0
  `).all(branchId) as Array<{ id: number; line: string | null; dept: string | null }>;
  return rows
    .filter((u) => positions.some((p) => p.eligibleGroups == null || (u.dept != null && (p.eligibleGroups as string[]).includes(u.dept))))
    .map((u) => ({ userId: u.id, lineUserId: u.line }));
}

export type AudienceReason = "ok" | "no_line" | "group_not_eligible" | "no_positions";
export type AudienceEntry = { userId: number; name: string; lineUserId: string | null; reason: AudienceReason; detail?: string };

const GROUP_LABEL_TH: Record<string, string> = { service: "บริการ", kitchen: "ครัว", management: "บริหาร", other: "อื่นๆ" };

/**
 * Everyone attached to this branch with the reason they would (not) receive the "choose your days" card
 * (owner 2026-10-20: ทำรายชื่อคนที่ไม่ได้รับแจ้งเตือน). Mirrors bookingAudience's rules, plus LINE.
 */
export function audienceReport(branchId: number, ym: string): AudienceEntry[] {
  const db = getDb();
  const positions = listPositions(branchId, ym, { activeOnly: true });
  const people = db.prepare(`
    SELECT u.id, ${sqlNameWithPrefix("u")} AS name, u.line_user_id AS line, u.department AS dept
      FROM users u JOIN user_branches ub ON ub.user_id = u.id AND ub.branch_id = ?
     WHERE u.role IN ('staff','admin') AND u.status NOT IN ('disabled','resigned','terminated') AND COALESCE(u.is_test_account,0) = 0
     ORDER BY u.display_name COLLATE NOCASE`).all(branchId) as Array<{ id: number; name: string; line: string | null; dept: string | null }>;
  // Which groups the active positions are open to, for the manager's "how do I fix it" hint.
  const openTo = new Set<string>();
  for (const p of positions) for (const g of (p.eligibleGroups ?? []) as string[]) openTo.add(g);
  const openToText = [...openTo].map((g) => GROUP_LABEL_TH[g] ?? g).join(", ");
  return people.map((u) => {
    let reason: AudienceReason = "ok";
    let detail: string | undefined;
    if (positions.length === 0) reason = "no_positions";
    else if (!positions.some((p) => p.eligibleGroups == null || (u.dept != null && (p.eligibleGroups as string[]).includes(u.dept)))) {
      reason = "group_not_eligible";
      detail = `${u.dept ? `ฝ่าย${GROUP_LABEL_TH[u.dept] ?? u.dept}` : "ยังไม่ได้ตั้งฝ่ายของพนักงาน"} · ตำแหน่งงานเปิดให้เฉพาะฝ่าย ${openToText}`;
    }
    else if (!u.line) reason = "no_line";
    return { userId: u.id, name: u.name, lineUserId: u.line, reason, detail };
  });
}

export const AUDIENCE_REASON_TH: Record<string, string> = {
  group_not_eligible: "แผนกไม่ตรงกลุ่มที่ตำแหน่งงานเปิดให้",
  no_line: "ยังไม่ได้ผูก LINE",
  push_failed: "ส่ง LINE ไม่สำเร็จ (เช่น บล็อกบอท)",
  no_positions: "ยังไม่มีตำแหน่งงานที่เปิดใช้"
};

export type CoverageGap = { positionId: number; positionName: string; date: string };

/** Days where nobody on the roster is eligible for a position. */
export function coverageGaps(branchId: number, ym: string): CoverageGap[] {
  const gaps: CoverageGap[] = [];
  const db = getDb();
  const positions = listPositions(branchId, ym, { activeOnly: true });
  if (positions.length === 0) return gaps;
  const rows = db.prepare(`
    SELECT a.assignment_date AS d, u.department AS dept
      FROM roster_assignments a JOIN shift_codes s ON s.id = a.shift_code_id JOIN users u ON u.id = a.user_id
     WHERE a.branch_id = ? AND substr(a.assignment_date, 1, 7) = ? AND s.kind = 'work'
       AND u.status NOT IN ('disabled','resigned','terminated')
  `).all(branchId, ym) as Array<{ d: string; dept: string | null }>;
  const byDate = new Map<string, Array<string | null>>();
  for (const r of rows) { const a = byDate.get(r.d) ?? []; a.push(r.dept); byDate.set(r.d, a); }
  const eligible = (p: DutyPosition, dept: string | null) => p.eligibleGroups == null || (dept != null && (p.eligibleGroups as string[]).includes(dept));
  for (let d = 1; d <= daysInMonth(ym); d++) {
    const date = `${ym}-${String(d).padStart(2, "0")}`;
    const depts = byDate.get(date) ?? [];
    for (const p of positions) if ((!p.startDate || date >= p.startDate) && !depts.some((x) => eligible(p, x))) gaps.push({ positionId: p.id, positionName: p.name, date });
  }
  return gaps;
}

/** The manager published the month's roster: open booking (if the scheme is on and was
 *  waiting for it) and report the audience + coverage gaps. */
export function openBookingOnPublish(args: { branchId: number; yearMonth: string; actorId: number | null; nowIso?: string }): {
  opened: boolean; closeDate: string | null; audience: Array<{ userId: number; lineUserId: string | null }>; gaps: CoverageGap[];
} {
  const { branchId, yearMonth } = args;
  const month = getMonth(branchId, yearMonth);
  if (!month.enabled || month.status !== "awaiting_roster") return { opened: false, closeDate: month.bookingCloseDate, audience: [], gaps: [] };
  const nowIso = args.nowIso ?? new Date().toISOString();
  const closeDate = bookingCloseDateFor(yearMonth, nowIso, branchId);
  getDb().prepare("UPDATE special_duty_months SET booking_close_date = ? WHERE branch_id = ? AND year_month = ?").run(closeDate, branchId, yearMonth);
  advanceMonth({ branchId, yearMonth, to: "booking_open", actorId: args.actorId });
  const gaps = coverageGaps(branchId, yearMonth);
  for (const g of gaps) raise(branchId, yearMonth, "coverage_gap", `${g.positionId}:${g.date}`, g);
  return { opened: true, closeDate, audience: bookingAudience(branchId, yearMonth), gaps };
}

/** The roster changed after booking opened: how many of the month's bookings no longer hold. */
export function pendingAlerts(branchId: number): Array<{ id: number; yearMonth: string; kind: string; payload: unknown }> {
  return (getDb().prepare("SELECT id, year_month AS ym, kind, payload_json AS p FROM special_duty_alerts WHERE branch_id = ? AND notified_at IS NULL ORDER BY id").all(branchId) as Array<{ id: number; ym: string; kind: string; p: string | null }>)
    .map((r) => ({ id: r.id, yearMonth: r.ym, kind: r.kind, payload: r.p ? JSON.parse(r.p) : null }));
}
export function markAlertsNotified(ids: number[]): void {
  const st = getDb().prepare("UPDATE special_duty_alerts SET notified_at = ? WHERE id = ?");
  const now = new Date().toISOString();
  for (const id of ids) st.run(now, id);
}
