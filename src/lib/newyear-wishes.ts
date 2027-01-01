import { getDb } from "./db";
import { sqlNameWithPrefix } from "./name";

// New-year wishes board (owner 2027-01-01): one optional short wish per person per year, to colleagues and executives in general.
// An admin checks each wish before it goes on the board; the board is then read by everyone logged in. A wish that is not published is kept (hidden), never deleted.

export const WISH_MAX = 300;
export const bkkYear = () => new Date(Date.now() + 7 * 3600_000).getUTCFullYear();
export class WishError extends Error { constructor(public code: "empty" | "too_long" | "not_found", message: string) { super(message); } }
export type Wish = { id: number; userId: number; name: string; message: string; createdAt: string };
export type MyWish = { message: string; state: "pending" | "published" | "rejected" };

const ACTIVE = "u.role IN ('staff', 'admin') AND u.status NOT IN ('disabled', 'resigned')";

/** Save (or replace) this person's wish for the year. A changed wish is checked again. */
export function saveWish(userId: number, message: string, year = bkkYear()): void {
  const m = (message ?? "").replace(/\s+/g, " ").trim();
  if (!m) throw new WishError("empty", "พิมพ์คำอวยพรก่อนส่ง");
  if (m.length > WISH_MAX) throw new WishError("too_long", `คำอวยพรยาวเกิน ${WISH_MAX} ตัวอักษร`);
  getDb().prepare(`INSERT INTO newyear_wishes (year, user_id, message) VALUES (?, ?, ?)
    ON CONFLICT(year, user_id) DO UPDATE SET message = excluded.message, approved = 0, hidden = 0, hidden_by = NULL, updated_at = datetime('now')`).run(year, userId, m);
}
export function removeOwnWish(userId: number, year = bkkYear()): void { getDb().prepare("DELETE FROM newyear_wishes WHERE year = ? AND user_id = ?").run(year, userId); }
/** An admin publishes a wish to the board, or declines it (hidden, kept). */
export function reviewWish(id: number, publish: boolean, byUserId: number): void {
  const r = getDb().prepare("UPDATE newyear_wishes SET approved = ?, hidden = ?, hidden_by = ? WHERE id = ?").run(publish ? 1 : 0, publish ? 0 : 1, byUserId, id);
  if (!r.changes) throw new WishError("not_found", "ไม่พบคำอวยพร");
}
export function myWish(userId: number, year = bkkYear()): MyWish | null {
  const r = getDb().prepare("SELECT message, approved, hidden FROM newyear_wishes WHERE year = ? AND user_id = ?").get(year, userId) as { message: string; approved: number; hidden: number } | undefined;
  return r ? { message: r.message, state: r.hidden ? "rejected" : r.approved ? "published" : "pending" } : null;
}
/** The board: published wishes only, newest first; people who left are not listed. */
export function listWishes(year = bkkYear()): Wish[] {
  return (getDb().prepare(`SELECT w.id, w.user_id, ${sqlNameWithPrefix("u")} AS name, w.message, w.updated_at FROM newyear_wishes w JOIN users u ON u.id = w.user_id
      WHERE w.year = ? AND w.approved = 1 AND w.hidden = 0 AND u.status NOT IN ('disabled', 'resigned') ORDER BY w.updated_at DESC, w.id DESC LIMIT 500`).all(year) as Array<{ id: number; user_id: number; name: string; message: string; updated_at: string }>)
    .map((r) => ({ id: r.id, userId: r.user_id, name: r.name, message: r.message, createdAt: r.updated_at }));
}
/** For the admin: wishes waiting to be checked, oldest first. */
export function pendingWishes(year = bkkYear()): Wish[] {
  return (getDb().prepare(`SELECT w.id, w.user_id, ${sqlNameWithPrefix("u")} AS name, w.message, w.updated_at FROM newyear_wishes w JOIN users u ON u.id = w.user_id
      WHERE w.year = ? AND w.approved = 0 AND w.hidden = 0 AND u.status NOT IN ('disabled', 'resigned') ORDER BY w.updated_at, w.id LIMIT 500`).all(year) as Array<{ id: number; user_id: number; name: string; message: string; updated_at: string }>)
    .map((r) => ({ id: r.id, userId: r.user_id, name: r.name, message: r.message, createdAt: r.updated_at }));
}
/** For the admin: who has sent a wish (whatever its state) and who has not, among the people currently employed. */
export function sendStatus(year = bkkYear()): { total: number; sent: Array<{ name: string; state: MyWish["state"] }>; notSent: string[] } {
  const rows = getDb().prepare(`SELECT ${sqlNameWithPrefix("u")} AS name, w.approved, w.hidden, w.id AS wid FROM users u LEFT JOIN newyear_wishes w ON w.user_id = u.id AND w.year = ?
      WHERE ${ACTIVE} ORDER BY u.display_name COLLATE NOCASE`).all(year) as Array<{ name: string; approved: number | null; hidden: number | null; wid: number | null }>;
  const sent = rows.filter((r) => r.wid != null).map((r) => ({ name: r.name, state: (r.hidden ? "rejected" : r.approved ? "published" : "pending") as MyWish["state"] }));
  return { total: rows.length, sent, notSent: rows.filter((r) => r.wid == null).map((r) => r.name) };
}
