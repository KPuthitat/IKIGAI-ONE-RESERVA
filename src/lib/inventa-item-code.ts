// Every INVENTA item has a code (owner 2026-12-08: "ให้สินค้าทุกตัวมีรหัส เพื่อไปสร้างคิวอาร์โค้ด"): the QR label, the stock count scan and the order / PR
// quick-add all find an item by it. A code the person typed is kept as is; an item with none gets ITM-000123 — one running number for the whole system, so a code
// never means two things whichever branch scans it. Takes the database as a parameter so db.ts can run the backfill at boot without importing itself.
import type Database from "better-sqlite3";

export const ITEM_CODE_PREFIX = "ITM-";
const WIDTH = 6;

/** The next free ITM- code (highest number in use + 1). */
export function nextItemCode(db: Database.Database): string {
  const row = db.prepare("SELECT MAX(CAST(SUBSTR(item_code, ?) AS INTEGER)) AS n FROM inventa_items WHERE item_code GLOB 'ITM-[0-9]*'").get(ITEM_CODE_PREFIX.length + 1) as { n: number | null } | undefined;
  return `${ITEM_CODE_PREFIX}${String((row?.n ?? 0) + 1).padStart(WIDTH, "0")}`;
}

/** Give a code to every item that has none (blank counts as none). Returns how many were given one. Safe to run again. */
export function assignMissingItemCodes(db: Database.Database): number {
  const ids = db.prepare("SELECT id FROM inventa_items WHERE item_code IS NULL OR TRIM(item_code) = '' ORDER BY id").all() as Array<{ id: number }>;
  if (ids.length === 0) return 0;
  const upd = db.prepare("UPDATE inventa_items SET item_code = ? WHERE id = ?");
  db.transaction(() => { for (const r of ids) upd.run(nextItemCode(db), r.id); })();
  return ids.length;
}

/** Make sure one item has a code (after a patch that may have blanked it). */
export function ensureItemCode(db: Database.Database, id: number): void {
  const r = db.prepare("SELECT item_code FROM inventa_items WHERE id = ?").get(id) as { item_code: string | null } | undefined;
  if (r && !(r.item_code ?? "").trim()) db.prepare("UPDATE inventa_items SET item_code = ? WHERE id = ?").run(nextItemCode(db), id);
}
