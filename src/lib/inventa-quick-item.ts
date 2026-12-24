// A brand-new stock item entered straight from a purchase request line (owner 2026-12-24).
// Rules: only for something that was never entered before; the name AND the supplier are always required; before creating, the nearest existing
// items are always listed so the person can choose one of them instead (the server enforces the question: without `confirmNew` it refuses while
// anything similar exists).
import type Database from "better-sqlite3";
import { nextItemCode } from "./inventa-item-code";

export class QuickItemError extends Error {
  constructor(public code: "name_required" | "supplier_required" | "supplier_not_found" | "duplicate" | "similar_exists" | "no_branch", msg: string, public similar?: SimilarItem[]) { super(msg); }
}
export type SimilarItem = { id: number; name: string; unit: string | null; supplierId: number | null; supplierName: string | null; itemCode: string | null; price: number | null; score: number };

/** Lower-case, no spaces or punctuation — so "น้ำ มะนาว" and "น้ำมะนาว" compare equal. */
export const normName = (s: string): string => s.toLowerCase().normalize("NFC").replace(/[\s\-_.,()/\\'"]+/g, "");
const bigrams = (s: string): Map<string, number> => { const m = new Map<string, number>(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) ?? 0) + 1); } return m; };
/** 0..1: Dice overlap of character pairs (works for Thai, which has no word breaks), lifted when one name contains the other. */
export function nameSimilarity(a: string, b: string): number {
  const x = normName(a), y = normName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  let dice = 0;
  if (x.length > 1 && y.length > 1) {
    const bx = bigrams(x), by = bigrams(y); let hit = 0, tx = 0, ty = 0;
    bx.forEach((n, g) => { tx += n; hit += Math.min(n, by.get(g) ?? 0); }); by.forEach((n) => { ty += n; });
    dice = (2 * hit) / (tx + ty);
  }
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  const contain = s.length >= 2 && l.includes(s) ? 0.6 + 0.4 * (s.length / l.length) : 0;
  return Math.max(dice, contain);
}

/** The branch's items whose names are close to `name`, best first (any supplier — a supplier switch is exactly the case to catch). */
export function findSimilarItems(db: Database.Database, branchId: number | null, name: string, limit = 6): SimilarItem[] {
  const rows = db.prepare(`SELECT i.id, i.name, i.unit, i.supplier_id, s.name AS supplier_name, i.item_code, COALESCE(i.cost_price, i.unit_cost) AS price
      FROM inventa_items i LEFT JOIN inventa_suppliers s ON s.id = i.supplier_id WHERE i.active = 1 AND (i.branch_id IS ? OR i.branch_id = ?)`).all(branchId, branchId) as Array<{ id: number; name: string; unit: string | null; supplier_id: number | null; supplier_name: string | null; item_code: string | null; price: number | null }>;
  return rows.map((r) => ({ id: r.id, name: r.name, unit: r.unit, supplierId: r.supplier_id, supplierName: r.supplier_name, itemCode: r.item_code, price: r.price, score: Math.round(nameSimilarity(name, r.name) * 100) / 100 }))
    .filter((r) => r.score >= 0.4).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "th")).slice(0, limit);
}

export function createQuickItem(db: Database.Database, input: { branchId: number | null; userId: number; name: string; supplierId: number | null; unit?: string | null; costPrice?: number | null; category?: string | null; confirmNew: boolean }): { id: number; code: string } {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name) throw new QuickItemError("name_required", "ต้องใส่ชื่อรายการสินค้า");
  if (!input.supplierId) throw new QuickItemError("supplier_required", "ต้องเลือกผู้ขายสินค้า");
  if (input.branchId == null) throw new QuickItemError("no_branch", "ต้องเลือกสาขาที่ทำงานก่อน");
  if (!db.prepare("SELECT 1 FROM inventa_suppliers WHERE id = ? AND active = 1 AND (branch_id IS ? OR branch_id = ?)").get(input.supplierId, input.branchId, input.branchId)) throw new QuickItemError("supplier_not_found", "ไม่พบผู้ขายรายนี้");
  const similar = findSimilarItems(db, input.branchId, name);
  if (similar.some((s) => normName(s.name) === normName(name) && s.supplierId === input.supplierId)) throw new QuickItemError("duplicate", "มีรายการนี้ของผู้ขายรายนี้ในคลังแล้ว", similar);
  if (similar.length && !input.confirmNew) throw new QuickItemError("similar_exists", "มีรายการใกล้เคียงในคลัง ต้องเลือกหรือยืนยันก่อน", similar);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const price = input.costPrice != null && input.costPrice > 0 ? r2(input.costPrice) : null;
  const code = nextItemCode(db);
  const info = db.prepare(`INSERT INTO inventa_items (branch_id, item_code, name, item_type, unit, unit_cost, cost_price, supplier_id, safety_stock, current_qty, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(input.branchId, code, name, "drug", (input.unit ?? "").trim() || null, price ?? 0, price, input.supplierId, 0, 0, input.userId);
  const id = Number(info.lastInsertRowid);
  if (input.category) db.prepare("UPDATE inventa_items SET accounta_category = ? WHERE id = ?").run(input.category, id);
  return { id, code };
}
