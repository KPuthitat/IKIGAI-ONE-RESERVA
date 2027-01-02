// PR / PO numbers per branch. Run: node --import tsx scripts/test-doc-numbers.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-doc-numbers.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const P = await import("../src/lib/purchasing");
  const E = await import("../src/lib/purchase-erase");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  db.prepare("INSERT OR REPLACE INTO purchasing_settings (key, value) VALUES ('quotes_required', '0')").run();
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บ')").run().lastInsertRowid);
  const mkBranch = (slug: string, doc: string | null) => Number(db.prepare("INSERT INTO branches (slug,name,company_id,doc_code) VALUES (?,?,?,?)").run(slug, slug, co, doc).lastInsertRowid);
  const nama = mkBranch("nama", "NAMA"), hypo = mkBranch("hypo", "HYPO"), plain = mkBranch("plain", null);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('o','x','o','super_admin','active')").run().lastInsertRowid);
  const viewer = P.viewerOf({ id: u, role: "super_admin", adminBranchIds: [] });
  db.prepare("INSERT INTO pr_approval_tiers (account_id, up_to, rule) VALUES (NULL, NULL, 'one_exec')").run();
  const opex = (db.prepare("SELECT name FROM accounta_categories WHERE active = 1 AND name != 'CapEx' LIMIT 1").get() as { name: string }).name;
  const mk = (branchId: number) => P.getPr(P.createPr({ branchId, category: opex, title: "t", neededDate: "2027-02-01", vatRate: 0, items: [{ description: "x", qty: 1, unit_price: 100 }], memoSkipReason: "ทดสอบ ไม่ทำ Memo" }, viewer))!;
  const y = new Date().getFullYear();
  const day = new Date(Date.now() + 7 * 3600_000).toISOString().slice(2, 10).replace(/-/g, "");

  const a1 = mk(nama), a2 = mk(nama), h1 = mk(hypo), p1 = mk(plain), p2 = mk(plain);
  ok("a branch code + the Bangkok date go into the PR number, running 001.. per branch per day, no dashes", a1.prNo === `PR-NAMA-${day}001` && a2.prNo === `PR-NAMA-${day}002` && h1.prNo === `PR-HYPO-${day}001`);
  ok("a branch without a code keeps the company-wide number", p1.prNo === `PR-${y}-0001` && p2.prNo === `PR-${y}-0002`);
  // PO: issue one for a1
  db.prepare("UPDATE purchase_requests SET status = 'approved' WHERE id = ?").run(a1.id);
  const po = P.issuePo(a1.id, { vendorName: "ผู้ขาย" }, viewer);
  ok("the PO number carries the branch code too", po.poNo === `PO-NAMA-${day}001`);
  // renumber keeps the code
  const r = E.renumberPurchase(a2.id, 7, false);
  ok("renumbering keeps the branch code", r.prNo === `PR-NAMA-${day}007` && r.poNo === null);
  const a3 = mk(nama);
  ok("the next number continues after the highest", a3.prNo === `PR-NAMA-${day}008`);
  cleanup();
  if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
  console.log("\nall doc-number checks passed");
})();
