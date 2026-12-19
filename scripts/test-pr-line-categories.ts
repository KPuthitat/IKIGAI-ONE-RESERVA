// One purchase order can hold lines of several ACCOUNTA categories (owner 2026-12-19): quotas and budgets are read from the LINES,
// a stock item moved to another category takes its open lines along, and the bills of one receipt are marked as the same bill.
// Run: node --import tsx scripts/test-pr-line-categories.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-pr-line-categories.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const PQ = await import("../src/lib/purchase-quota");
  const P = await import("../src/lib/purchasing");
  const A = await import("../src/lib/accounta-db");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บริษัท ทดสอบ')").run().lastInsertRowid);
  const br = Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('t1','สาขาทดสอบ',?)").run(co).lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('u','x','u','staff','active')").run().lastInsertRowid);
  const cat = (code: string, name: string) => { db.prepare("INSERT OR IGNORE INTO accounta_categories (code, name, active) VALUES (?,?,1)").run(code, name); return name; };
  const cog = cat("GD", "ต้นทุนสินค้า/วัตถุดิบ"), office = cat("OFFTEST", "วัสดุสำนักงาน"), other = cat("OTHTEST", "วัสดุสิ้นเปลืองอื่น ๆ");
  const item = Number(db.prepare("INSERT INTO inventa_items (name, accounta_category) VALUES ('ปากกา', ?)").run(office).lastInsertRowid);

  // one PR, header COG: 600 of COG, 300 of office (a line of its own category), 100 of the item whose category is office (line has none)
  const pr = Number(db.prepare("INSERT INTO purchase_requests (pr_no, branch_id, kind, category, title, status, subtotal, total, requested_by, needed_date) VALUES ('PR-T-1',?,?,?,?,?,?,?,?,?)")
    .run(br, "opex", cog, "สั่งจาโกต้า", "approved", 1000, 1070, u, "2026-12-10").lastInsertRowid);
  const line = (n: number, amt: number, c: string | null, itemId: number | null) => db.prepare("INSERT INTO purchase_request_items (pr_id, line_no, description, qty, unit_price, amount, category, inventa_item_id) VALUES (?,?,?,?,?,?,?,?)").run(pr, n, `line${n}`, 1, amt, amt, c, itemId);
  line(1, 600, null, null); line(2, 300, other, null); line(3, 100, null, item);

  const parts = PQ.prCategoryParts(pr);
  const of = (c: string) => parts.find((p) => p.category === c)?.share ?? 0;
  ok("parts: header category takes only its own lines (VAT shared by amount)", of(cog) === 642 && of(other) === 321 && of(office) === 107);
  ok("parts add up to the PR total", Math.round((of(cog) + of(other) + of(office)) * 100) / 100 === 1070);

  const created = db.prepare("SELECT created_at FROM purchase_requests WHERE id = ?").get(pr) as { created_at: string };
  const ym = created.created_at.slice(0, 7);
  ok("commitment of COG = its share only", PQ.prCommitments(br, ym, cog).total === 642);
  ok("commitment of the other category is counted too", PQ.prCommitments(br, ym, other).total === 321);

  const usage = P.usageTable(2026, [br]);
  const committed = (c: string) => usage.find((x) => x.category === c)?.committed ?? 0;
  ok("yearly budget table: committed per line category", committed(cog) === 642 && committed(other) === 321 && committed(office) === 107);

  // a bill of the same receipt is split in two postings, only the COG one is linked as COG actual
  const mkExp = (c: string, amt: number) => Number(db.prepare("INSERT INTO accounta_expenses (branch_id, company_id, bill_date, vendor_name, doc_type, category, amount_total, review_status, invoice_no) VALUES (?,?,?,?,?,?,?,?,?)").run(br, co, "2026-12-12", "จาโกต้า", "tax_invoice", c, amt, "confirmed", "INV-1").lastInsertRowid);
  const po = Number(db.prepare("INSERT INTO purchase_orders (po_no, pr_id) VALUES ('PO-T-1', ?)").run(pr).lastInsertRowid);
  const e1 = mkExp(cog, 650), e2 = mkExp(office, 120);
  for (const e of [e1, e2]) db.prepare("INSERT INTO purchase_order_bills (po_id, expense_id, linked_by) VALUES (?,?,?)").run(po, e, u);
  ok("once billed, the bills of that category replace the estimate", PQ.prCommitments(br, ym, cog).total === 650 && PQ.prCommitments(br, ym, office).total === 120 && PQ.prCommitments(br, ym, other).total === 0);
  ok("a bill inside a live PR is not counted twice", PQ.unlinkedBillsSpent(br, "2026-12", cog) === 0);
  const rows = A.listExpenses({ branchId: br });
  ok("the two postings are marked as the same bill", rows.length === 2 && rows.every((r) => r.bill_parts === 2 && r.bill_po_no === "PO-T-1"));
  db.prepare("DELETE FROM purchase_order_bills").run();

  // stock item moved to another category → open lines follow (the line that already had a chosen category does not)
  line(4, 50, office, item);
  db.prepare("UPDATE inventa_items SET accounta_category = ? WHERE id = ?").run(cog, item);
  const moved = PQ.followItemCategory(item, office, cog);
  ok("open lines of the item follow its new category (empty ones and ones on the old category)", moved === 2 && (db.prepare("SELECT category FROM purchase_request_items WHERE pr_id = ? AND line_no = 4").get(pr) as { category: string }).category === cog);
  const after = PQ.prCategoryParts(pr);
  ok("shares follow at once (item without own line category reads the item's category)", after.find((p) => p.category === cog)!.share > 642);
  db.prepare("UPDATE purchase_requests SET status = 'received' WHERE id = ?").run(pr);
  ok("received PRs are posted accounting and stay", PQ.followItemCategory(item, cog, other) === 0);

  const imp = P.budgetImpact(P.getPr(pr)!);
  ok("budget check reports every category on the PR", imp.parts.length === 2 && imp.parts.some((p) => p.category === other));

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall line-category checks passed");
})();
