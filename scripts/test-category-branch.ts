// Per-branch categories (owner 2026-12-19): own names, hidden categories, categories owned by one branch.
// Run: node --import tsx scripts/test-category-branch.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-category-branch.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const A = await import("../src/lib/accounta-db");
  const { visibleCategories } = await import("../src/lib/category-scope");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บริษัท ทดสอบ')").run().lastInsertRowid);
  const b1 = Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('b1','สาขา 1',?)").run(co).lastInsertRowid);
  const b2 = Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('b2','สาขา 2',?)").run(co).lastInsertRowid);
  const shared = A.createCategory({ name: "วัสดุทดสอบ" });
  const gd = (db.prepare("SELECT id FROM accounta_categories WHERE code = 'GD'").get() as { id: number }).id;

  A.setCategoryForBranch(b1, shared, { alias: "ของใช้ในร้าน" });
  ok("branch 1 sees its own name", A.listCategoriesForBranch(b1).find((c) => c.name === "วัสดุทดสอบ")?.label === "ของใช้ในร้าน");
  ok("branch 2 still sees the common name", A.listCategoriesForBranch(b2).find((c) => c.name === "วัสดุทดสอบ")?.label === "วัสดุทดสอบ");
  ok("the key stays the common name", A.listCategoriesForBranch(b1).some((c) => c.name === "วัสดุทดสอบ"));

  A.setCategoryForBranch(b2, shared, { hidden: true });
  ok("hidden for branch 2 only", !A.listCategoriesForBranch(b2).some((c) => c.name === "วัสดุทดสอบ") && A.listCategoriesForBranch(b1).some((c) => c.name === "วัสดุทดสอบ"));
  ok("a hidden category is refused for new documents of that branch", !A.categoryAllowedFor(b2, "วัสดุทดสอบ") && A.categoryAllowedFor(b1, "วัสดุทดสอบ"));
  A.setCategoryForBranch(b2, shared, { hidden: false });
  ok("shown again", A.categoryAllowedFor(b2, "วัสดุทดสอบ"));

  let locked = false; try { A.setCategoryForBranch(b1, gd, { hidden: true }); } catch (e) { locked = (e as Error).message === "locked"; }
  ok("the cost-of-goods category cannot be hidden", locked);
  A.setCategoryForBranch(b1, gd, { alias: "วัตถุดิบหน้าร้าน" });
  ok("…but it can be renamed", A.listCategoriesForBranch(b1).find((c) => c.code === "GD")?.label === "วัตถุดิบหน้าร้าน");

  const own = A.createCategory({ name: "ค่าตกแต่งสาขา 1", branchId: b1 });
  ok("a branch's own category is seen only by that branch", A.listCategoriesForBranch(b1).some((c) => c.id === own) && !A.listCategoriesForBranch(b2).some((c) => c.id === own));
  ok("and refused for the other branch", A.categoryAllowedFor(b1, "ค่าตกแต่งสาขา 1") && !A.categoryAllowedFor(b2, "ค่าตกแต่งสาขา 1"));
  let taken = false; try { A.createCategory({ name: "ค่าตกแต่งสาขา 1", branchId: b2 }); } catch (e) { taken = (e as Error).message === "name_taken"; }
  ok("the same name cannot be reused by another branch", taken);
  let other = false; try { A.setCategoryForBranch(b2, own, { alias: "x" }); } catch (e) { other = (e as Error).message === "other_branch"; }
  ok("another branch cannot edit it", other);

  A.setCategoryForBranch(b1, shared, { alias: "" });
  ok("clearing the name removes the override", A.listCategoriesForBranch(b1).find((c) => c.name === "วัสดุทดสอบ")?.label === "วัสดุทดสอบ" && (db.prepare("SELECT COUNT(*) n FROM accounta_category_branch WHERE category_id = ? AND branch_id = ?").get(shared, b1) as { n: number }).n === 0);

  const sc = A.categoryScope();
  const pick = visibleCategories(A.listCategories(), sc, b2);
  ok("client helper agrees with the server", pick.length === A.listCategoriesForBranch(b2).length && !pick.some((c) => c.name === "ค่าตกแต่งสาขา 1"));

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall category-branch checks passed");
})();
