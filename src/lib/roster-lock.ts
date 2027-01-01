// Roster announce / lock policy (owner 2026-12-19).
//
//  draft      no roster_month_state row — admin edits freely, staff cannot clock in on this branch's roster
//  locked     published — edits refused until the admin unlocks with PIN + a written reason
//  unlocked   edits allowed (they take effect at once); month shows "รอประกาศแก้ไข" until the edit is announced
//
// Removing a person from a published month (work day → no shift / day off) is refused unless that person has an
// approved leave on the day (or has left the company): leave must be filed as a leave request so statistics are kept.
import { getDb } from "./db";

export type MonthState = {
  status: "draft" | "locked" | "unlocked";
  published_at: string | null;
  unlocked_at: string | null;
  unlocked_by: number | null;
  unlock_reason: string | null;
  /** Edits were made after publishing and not yet announced. */
  pending_edit: boolean;
};

export function getMonthState(branchId: number, yearMonth: string): MonthState {
  const r = getDb().prepare(
    "SELECT published_at, unlocked_at, unlocked_by, unlock_reason, pending_edit FROM roster_month_state WHERE branch_id = ? AND year_month = ?"
  ).get(branchId, yearMonth) as
    | { published_at: string; unlocked_at: string | null; unlocked_by: number | null; unlock_reason: string | null; pending_edit: number }
    | undefined;
  if (!r) return { status: "draft", published_at: null, unlocked_at: null, unlocked_by: null, unlock_reason: null, pending_edit: false };
  return {
    status: r.unlocked_at ? "unlocked" : "locked",
    published_at: r.published_at, unlocked_at: r.unlocked_at, unlocked_by: r.unlocked_by,
    unlock_reason: r.unlock_reason, pending_edit: r.pending_edit === 1
  };
}

export const isPublished = (branchId: number, ym: string): boolean => getMonthState(branchId, ym).status !== "draft";

/** Error code when a manual roster edit of this month is not allowed right now, else null. */
export function editBlocked(branchId: number, ym: string): "roster_locked" | null {
  return getMonthState(branchId, ym).status === "locked" ? "roster_locked" : null;
}

/** After an edit to a published month: flag it "รอประกาศแก้ไข". No-op for drafts. */
export function markPendingEdit(branchId: number, ym: string): void {
  getDb().prepare("UPDATE roster_month_state SET pending_edit = 1 WHERE branch_id = ? AND year_month = ?").run(branchId, ym);
}

export function publishMonth(branchId: number, ym: string, userId: number): { ok: true } | { ok: false; error: "already_published" | "empty_month" } {
  const db = getDb();
  if (isPublished(branchId, ym)) return { ok: false, error: "already_published" };
  const n = (db.prepare("SELECT COUNT(*) AS n FROM roster_assignments WHERE branch_id = ? AND assignment_date LIKE ?").get(branchId, `${ym}-%`) as { n: number }).n;
  if (n === 0) return { ok: false, error: "empty_month" };
  db.prepare("INSERT INTO roster_month_state (branch_id, year_month, published_at, published_by) VALUES (?, ?, ?, ?)")
    .run(branchId, ym, new Date().toISOString(), userId);
  return { ok: true };
}

export function unlockMonth(branchId: number, ym: string, userId: number, reason: string): { ok: true } | { ok: false; error: "not_published" | "reason_required" } {
  const why = reason.trim();
  if (why.length < 3) return { ok: false, error: "reason_required" };
  const r = getDb().prepare(
    "UPDATE roster_month_state SET unlocked_at = ?, unlocked_by = ?, unlock_reason = ? WHERE branch_id = ? AND year_month = ? AND unlocked_at IS NULL"
  ).run(new Date().toISOString(), userId, why, branchId, ym);
  if (r.changes === 0) return getMonthState(branchId, ym).status === "draft" ? { ok: false, error: "not_published" } : { ok: true };
  return { ok: true };
}

/** Lock a published month again after its edit was announced (or, with no edits made, simply cancel the unlock). */
export function relockMonth(branchId: number, ym: string): void {
  getDb().prepare(
    "UPDATE roster_month_state SET unlocked_at = NULL, unlocked_by = NULL, unlock_reason = NULL, pending_edit = 0 WHERE branch_id = ? AND year_month = ?"
  ).run(branchId, ym);
}

/** Published months of a branch still waiting for the edit announcement. */
export function pendingEditMonths(branchId: number): string[] {
  return (getDb().prepare(
    "SELECT year_month FROM roster_month_state WHERE branch_id = ? AND (pending_edit = 1 OR unlocked_at IS NOT NULL) ORDER BY year_month"
  ).all(branchId) as Array<{ year_month: string }>).map((r) => r.year_month);
}

/** Is a month that clock-in depends on still a draft although it already has assignments? */
export function unpublishedWithAssignments(branchId: number, ym: string): boolean {
  if (isPublished(branchId, ym)) return false;
  return !!getDb().prepare("SELECT 1 FROM roster_assignments WHERE branch_id = ? AND assignment_date LIKE ? LIMIT 1").get(branchId, `${ym}-%`);
}

/** A person may only be taken off a PUBLISHED month's work day when they have approved leave that day or have left the company.
 *  Returns an error code, or null when removal is fine (draft months are never restricted). */
export function removalBlocked(branchId: number, userId: number, date: string): "remove_needs_leave" | null {
  const ym = date.slice(0, 7);
  if (!isPublished(branchId, ym)) return null;
  const db = getDb();
  const leave = db.prepare(
    "SELECT 1 FROM leave_requests WHERE user_id = ? AND status = 'approved' AND date_from <= ? AND date_to >= ? LIMIT 1"
  ).get(userId, date, date);
  if (leave) return null;
  const u = db.prepare("SELECT status FROM users WHERE id = ?").get(userId) as { status: string } | undefined;
  if (!u || u.status === "resigned" || u.status === "disabled" || u.status === "terminated") return null;
  return "remove_needs_leave";
}

export const ROSTER_LOCK_MESSAGES: Record<string, string> = {
  roster_locked: "ตารางเดือนนี้ประกาศแล้วและถูกล็อก ต้องปลดล็อกด้วยรหัส PIN พร้อมระบุเหตุผลก่อนจึงจะแก้ไขได้",
  remove_needs_leave: "ถอนพนักงานออกจากกะที่ประกาศแล้วไม่ได้ ถ้าลงตารางผิดให้ส่งคำขอให้ super admin พิจารณา (กดส่งคำขอด้านล่าง) หากพนักงานต้องการลา ให้ยื่นใบลาที่ถูกต้องเพื่อเก็บสถิติ แล้วจัดผู้ปฏิบัติงานแทน"
};

const TH_MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const thMonth = (ym: string) => `${TH_MONTHS[Number(ym.slice(5, 7)) - 1]} ${Number(ym.slice(0, 4)) + 543}`;

/** Reminder lines for the branch admins' daily digest: this month still a draft, next month a draft from the 20th on,
 *  and any month with edits waiting for "ประกาศแก้ไข". */
export function rosterAnnounceItems(branchId: number, todayBkk: string): Array<{ name: string; detail: string; ref: null }> {
  const out: Array<{ name: string; detail: string; ref: null }> = [];
  const ym = todayBkk.slice(0, 7);
  const next = (() => { const d = new Date(`${ym}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 7); })();
  if (unpublishedWithAssignments(branchId, ym)) {
    out.push({ name: `ตารางเวรเดือน${thMonth(ym)}`, detail: "ลงตารางแล้วแต่ยังไม่ประกาศ พนักงานลงเวลาเข้างานไม่ได้", ref: null });
  }
  if (Number(todayBkk.slice(8, 10)) >= 20 && !isPublished(branchId, next)) {
    out.push({ name: `ตารางเวรเดือน${thMonth(next)}`, detail: "ยังไม่ได้ประกาศ ต้องประกาศก่อนวันที่ 1 เพื่อให้พนักงานลงเวลาได้", ref: null });
  }
  for (const m of pendingEditMonths(branchId)) {
    const st = getMonthState(branchId, m);
    out.push({ name: `ตารางเวรเดือน${thMonth(m)}`, detail: st.pending_edit ? "รอประกาศแก้ไข" : "ปลดล็อกค้างอยู่ ยังไม่ได้ล็อกกลับ", ref: null });
  }
  return out;
}
