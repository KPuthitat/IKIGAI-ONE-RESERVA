import { getDb } from "./db";
import { sqlNameWithPrefix } from "./name";

// New-year wishes board (owner 2027-01-01): one optional short wish per person per year, to colleagues and executives in general.
// A wish goes on the board at once (owner 2027-01-01: no prior check); everyone logged in reads the board. An admin can take a wish off the board — it is kept (hidden), never deleted — and sees who has / has not sent.

export const WISH_MAX = 300;
export const bkkYear = () => new Date(Date.now() + 7 * 3600_000).getUTCFullYear();
export class WishError extends Error { constructor(public code: "empty" | "too_long" | "not_found", message: string) { super(message); } }
export type Wish = { id: number; userId: number; name: string; message: string; createdAt: string };
export type MyWish = { message: string; state: "published" | "rejected" };

const ACTIVE = "u.role IN ('staff', 'admin') AND u.status NOT IN ('disabled', 'resigned')";

/** Save (or replace) this person's wish for the year; it is on the board straight away. */
export function saveWish(userId: number, message: string, year = bkkYear()): void {
  const m = (message ?? "").replace(/\s+/g, " ").trim();
  if (!m) throw new WishError("empty", "พิมพ์คำอวยพรก่อนส่ง");
  if (m.length > WISH_MAX) throw new WishError("too_long", `คำอวยพรยาวเกิน ${WISH_MAX} ตัวอักษร`);
  getDb().prepare(`INSERT INTO newyear_wishes (year, user_id, message, approved) VALUES (?, ?, ?, 1)
    ON CONFLICT(year, user_id) DO UPDATE SET message = excluded.message, approved = 1, hidden = 0, hidden_by = NULL, updated_at = datetime('now')`).run(year, userId, m);
}
export function removeOwnWish(userId: number, year = bkkYear()): void { getDb().prepare("DELETE FROM newyear_wishes WHERE year = ? AND user_id = ?").run(year, userId); }
/** An admin takes a wish off the board (hidden, kept) or puts it back. */
export function reviewWish(id: number, publish: boolean, byUserId: number): void {
  const r = getDb().prepare("UPDATE newyear_wishes SET approved = ?, hidden = ?, hidden_by = ? WHERE id = ?").run(publish ? 1 : 0, publish ? 0 : 1, byUserId, id);
  if (!r.changes) throw new WishError("not_found", "ไม่พบคำอวยพร");
}
export function myWish(userId: number, year = bkkYear()): MyWish | null {
  const r = getDb().prepare("SELECT message, approved, hidden FROM newyear_wishes WHERE year = ? AND user_id = ?").get(year, userId) as { message: string; approved: number; hidden: number } | undefined;
  return r ? { message: r.message, state: r.hidden ? "rejected" : "published" } : null;
}
/** The board: published wishes only, newest first; people who left are not listed. */
export function listWishes(year = bkkYear()): Wish[] {
  return (getDb().prepare(`SELECT w.id, w.user_id, ${sqlNameWithPrefix("u")} AS name, w.message, w.updated_at FROM newyear_wishes w JOIN users u ON u.id = w.user_id
      WHERE w.year = ? AND w.approved = 1 AND w.hidden = 0 AND u.status NOT IN ('disabled', 'resigned') ORDER BY w.updated_at DESC, w.id DESC LIMIT 500`).all(year) as Array<{ id: number; user_id: number; name: string; message: string; updated_at: string }>)
    .map((r) => ({ id: r.id, userId: r.user_id, name: r.name, message: r.message, createdAt: r.updated_at }));
}
/** For the admin: who has sent a wish (whatever its state), among the people currently employed. Who has NOT sent is not listed — sending is optional. */
export function sendStatus(year = bkkYear()): { sent: Array<{ name: string; state: MyWish["state"] }> } {
  const rows = getDb().prepare(`SELECT ${sqlNameWithPrefix("u")} AS name, w.hidden FROM newyear_wishes w JOIN users u ON u.id = w.user_id
      WHERE w.year = ? AND ${ACTIVE} ORDER BY w.updated_at DESC, w.id DESC`).all(year) as Array<{ name: string; hidden: number }>;
  return { sent: rows.map((r) => ({ name: r.name, state: (r.hidden ? "rejected" : "published") as MyWish["state"] })) };
}

/** A gentle, skippable reminder (owner 2027-01-02): shown on the home page while the person has not written their wish and today is one of their first
 *  `days` (3) working days of the year — a working day = a day with a clock-in (Bangkok date). Only in January of the year; never required. */
export function wishReminderDue(userId: number, today: string, days = 3): boolean {
  const year = Number(today.slice(0, 4));
  if (today.slice(5, 7) !== "01") return false;
  const db = getDb();
  if (db.prepare("SELECT 1 FROM newyear_wishes WHERE year = ? AND user_id = ?").get(year, userId)) return false;
  const r = db.prepare(`SELECT COUNT(DISTINCT date(ts, '+7 hours')) AS n FROM time_entries
      WHERE user_id = ? AND type = 'in' AND date(ts, '+7 hours') >= ? AND date(ts, '+7 hours') < ?`).get(userId, `${year}-01-01`, today) as { n: number };
  return r.n < days;   // the days worked BEFORE today; today is then one of the first `days`
}
