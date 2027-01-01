import { getDb } from "./db";
import { sqlNameWithPrefix } from "./name";

// New-year wishes board (owner 2027-01-01): one optional short wish per person per year, to colleagues and executives in general.
// Everyone who is logged in reads the board; an admin may hide a wish (it is kept, not deleted).

export const WISH_MAX = 300;
export const bkkYear = () => new Date(Date.now() + 7 * 3600_000).getUTCFullYear();
export class WishError extends Error { constructor(public code: "empty" | "too_long" | "not_found", message: string) { super(message); } }
export type Wish = { id: number; userId: number; name: string; message: string; createdAt: string };

/** Save (or replace) this person's wish for the year. */
export function saveWish(userId: number, message: string, year = bkkYear()): void {
  const m = (message ?? "").replace(/\s+/g, " ").trim();
  if (!m) throw new WishError("empty", "พิมพ์คำอวยพรก่อนส่ง");
  if (m.length > WISH_MAX) throw new WishError("too_long", `คำอวยพรยาวเกิน ${WISH_MAX} ตัวอักษร`);
  getDb().prepare(`INSERT INTO newyear_wishes (year, user_id, message) VALUES (?, ?, ?)
    ON CONFLICT(year, user_id) DO UPDATE SET message = excluded.message, hidden = 0, hidden_by = NULL, updated_at = datetime('now')`).run(year, userId, m);
}
export function removeOwnWish(userId: number, year = bkkYear()): void { getDb().prepare("DELETE FROM newyear_wishes WHERE year = ? AND user_id = ?").run(year, userId); }
export function hideWish(id: number, byUserId: number): void {
  const r = getDb().prepare("UPDATE newyear_wishes SET hidden = 1, hidden_by = ? WHERE id = ?").run(byUserId, id);
  if (!r.changes) throw new WishError("not_found", "ไม่พบคำอวยพร");
}
export function myWish(userId: number, year = bkkYear()): string | null {
  return (getDb().prepare("SELECT message FROM newyear_wishes WHERE year = ? AND user_id = ? AND hidden = 0").get(year, userId) as { message: string } | undefined)?.message ?? null;
}
/** Newest first; people who left the company are not listed. */
export function listWishes(year = bkkYear()): Wish[] {
  return (getDb().prepare(`SELECT w.id, w.user_id, ${sqlNameWithPrefix("u")} AS name, w.message, w.updated_at FROM newyear_wishes w JOIN users u ON u.id = w.user_id
      WHERE w.year = ? AND w.hidden = 0 AND u.status NOT IN ('disabled', 'resigned') ORDER BY w.updated_at DESC, w.id DESC LIMIT 500`).all(year) as Array<{ id: number; user_id: number; name: string; message: string; updated_at: string }>)
    .map((r) => ({ id: r.id, userId: r.user_id, name: r.name, message: r.message, createdAt: r.updated_at }));
}
