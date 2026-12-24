// New stock item from a PR line (owner 2026-12-24). Run: node --import tsx scripts/test-quick-item.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-quick-item.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const Q = await import("../src/lib/inventa-quick-item");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const code = (f: () => unknown) => { try { f(); return ""; } catch (e) { return e instanceof Q.QuickItemError ? e.code : "other"; } };
  const b = Number(db.prepare("INSERT INTO branches (slug,name) VALUES ('n','NAMA')").run().lastInsertRowid);
  const b2 = Number(db.prepare("INSERT INTO branches (slug,name) VALUES ('h','HYPO')").run().lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('u','x','u','staff','active')").run().lastInsertRowid);
  const s1 = Number(db.prepare("INSERT INTO inventa_suppliers (branch_id,name) VALUES (?, 'เฟรช แวลู')").run(b).lastInsertRowid);
  const s2 = Number(db.prepare("INSERT INTO inventa_suppliers (branch_id,name) VALUES (?, 'ตลาดสด')").run(b).lastInsertRowid);
  const sOther = Number(db.prepare("INSERT INTO inventa_suppliers (branch_id,name) VALUES (?, 'ของสาขาอื่น')").run(b2).lastInsertRowid);
  const base = { branchId: b, userId: u, unit: "ลูก", costPrice: 2.5, confirmNew: false };

  ok("name is required", code(() => Q.createQuickItem(db, { ...base, name: "  ", supplierId: s1 })) === "name_required");
  ok("supplier is required", code(() => Q.createQuickItem(db, { ...base, name: "มะนาว", supplierId: null })) === "supplier_required");
  ok("a supplier of another branch is refused", code(() => Q.createQuickItem(db, { ...base, name: "มะนาว", supplierId: sOther })) === "supplier_not_found");
  ok("a branch is required", code(() => Q.createQuickItem(db, { ...base, branchId: null, name: "มะนาว", supplierId: s1 })) === "no_branch");
  const r = Q.createQuickItem(db, { ...base, name: "มะนาว", supplierId: s1 });
  const row = db.prepare("SELECT name, supplier_id, unit, cost_price, branch_id, item_code FROM inventa_items WHERE id = ?").get(r.id) as { name: string; supplier_id: number; unit: string; cost_price: number; branch_id: number; item_code: string };
  ok("nothing similar → created with the supplier, unit, price, branch and a code", row.supplier_id === s1 && row.unit === "ลูก" && row.cost_price === 2.5 && row.branch_id === b && /^ITM-/.test(row.item_code));
  ok("the same name of the same supplier is a duplicate even when confirmed", code(() => Q.createQuickItem(db, { ...base, name: "มะ นาว", supplierId: s1, confirmNew: true })) === "duplicate");
  ok("a similar name is always asked about: refused without confirmation, with the list", (() => { try { Q.createQuickItem(db, { ...base, name: "มะนาวแป้น", supplierId: s1 }); return false; } catch (e) { return e instanceof Q.QuickItemError && e.code === "similar_exists" && (e.similar ?? []).some((x) => x.id === r.id); } })());
  ok("the same name under ANOTHER supplier is similar, not a duplicate: confirmed → created", (() => { const x = Q.createQuickItem(db, { ...base, name: "มะนาว", supplierId: s2, confirmNew: true }); return x.id !== r.id; })());
  ok("an unrelated name finds nothing and is created without a question", Q.findSimilarItems(db, b, "เครื่องวัดความดัน").length === 0 && Q.createQuickItem(db, { ...base, name: "เครื่องวัดความดัน", supplierId: s1 }).id > 0);
  ok("another branch's items are not offered", Q.findSimilarItems(db, b2, "มะนาว").length === 0);
  ok("Thai names with spaces/typos rank: มะนาว ~ น้ำมะนาว", Q.nameSimilarity("น้ำมะนาว", "มะนาว") >= 0.6 && Q.nameSimilarity("มะนาว", "เครื่องวัดความดัน") < 0.4);
  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall quick-item checks passed");
})();
