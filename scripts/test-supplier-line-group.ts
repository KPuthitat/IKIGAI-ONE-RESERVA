// Supplier LINE groups: each supplier row has its own group id; a PO's lines are split per supplier, only suppliers with a group are
// included, quantities only (no prices) (owner 2026-12-07).
// Run:  node --import tsx scripts/test-supplier-line-group.ts
import fs from "node:fs";
import path from "node:path";

const TMP = path.join(process.cwd(), "data", "test-supplier-line-group.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup();
fs.mkdirSync(path.dirname(TMP), { recursive: true });
process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const S = await import("../src/lib/supplier-notify");
  const db = getDb();
  let passed = 0, failed = 0;
  const ok = (n: string, c: boolean) => { if (c) { passed++; console.log(`  ✓ ${n}`); } else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  const B = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('b1','B1')").run().lastInsertRowid);
  const G1 = "C" + "a".repeat(32), G2 = "C" + "b".repeat(32);
  const sup = (name: string, g: string | null) => Number(db.prepare("INSERT INTO inventa_suppliers (branch_id, name, line_group_id) VALUES (?,?,?)").run(B, name, g).lastInsertRowid);
  const s1 = sup("S1", G1), s2 = sup("S2", G2), s3 = sup("S3", null), s4 = sup("S4", "  ");
  const item = (n: string) => Number(db.prepare("INSERT INTO inventa_items (branch_id, name) VALUES (?,?)").run(B, n).lastInsertRowid);
  const o = Number(db.prepare("INSERT INTO inventa_orders (branch_id, status) VALUES (?, 'approved')").run(B).lastInsertRowid);
  const line = (s: number, n: string, q: number) => db.prepare("INSERT INTO inventa_order_lines (order_id, item_id, supplier_id, order_qty, unit_cost_at_order) VALUES (?,?,?,?,99)").run(o, item(n), s, q);
  line(s1, "A", 2); line(s1, "B", 3); line(s2, "C", 5); line(s3, "D", 1); line(s4, "E", 1); line(s2, "Z", 0);

  const m = S.supplierGroupLines(o);
  ok("only suppliers with a group id", m.size === 2 && m.has(G1) && m.has(G2));
  ok("S1 gets only its 2 lines", m.get(G1)!.items.length === 2);
  ok("S2 skips zero-qty line", m.get(G2)!.items.length === 1 && m.get(G2)!.items[0].qty === 5);
  ok("no price carried", !JSON.stringify([...m.values()]).includes("99"));
  ok("group id validation", S.normalizeGroupId(G1) === G1 && S.normalizeGroupId("") === null && S.normalizeGroupId(" ") === null && S.normalizeGroupId("U123") === undefined && S.normalizeGroupId("C12") === undefined);
  ok("no OA configured → quiet 0", (await S.notifySuppliersOfOrder(o, "approved")) === 0);

  console.log(`\n${passed} passed, ${failed} failed`);
  cleanup();
  process.exit(failed ? 1 : 0);
})();
