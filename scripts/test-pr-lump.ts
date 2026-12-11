// Lump-sum PR + "no bill yet" receiving (owner 2026-12-11). Run: node --import tsx scripts/test-pr-lump.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-pr-lump.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const P = await import("../src/lib/purchasing");
  const db = getDb();
  db.prepare("INSERT OR REPLACE INTO purchasing_settings (key, value) VALUES ('quotes_required', '0')").run();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const code = (fn: () => unknown): string => { try { fn(); return ""; } catch (e) { return e instanceof P.PurchasingError ? e.code : e instanceof Error ? e.message : String(e); } };

  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บริษัททดสอบ')").run().lastInsertRowid);
  const nama = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('nama','NAMA',?)").run(co).lastInsertRowid);
  const mgr = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('mgr','x','mgr','admin','active')").run().lastInsertRowid);
  const v = P.viewerOf({ id: mgr, role: "admin", adminBranchIds: [nama] });
  const cat = (db.prepare("SELECT name FROM accounta_categories WHERE active = 1 AND code = 'GD'").get() as { name: string }).name;
  const sup = Number(db.prepare("INSERT INTO inventa_suppliers (branch_id, name, active) VALUES (?, 'ร้านลุงสม', 1)").run(nama).lastInsertRowid);
  const base = { branchId: nama, category: cat, title: "ผักและเนื้อสัตว์ประจำสัปดาห์", memoSkipReason: "ทดสอบ", overBudgetReason: "ไม่มีงบ", items: [] as Array<{ description: string; qty: number; unit?: string; unit_price: number }> };

  ok("lump sum needs a vendor", code(() => P.createPr({ ...base, lumpSum: { amount: 8000, note: "ผักและเนื้อประจำสัปดาห์" } }, v)) === "lump_invalid");
  ok("lump sum needs an amount > 0", code(() => P.createPr({ ...base, vendorId: sup, lumpSum: { amount: 0, note: "ผักและเนื้อประจำสัปดาห์" } }, v)) === "lump_invalid");
  ok("lump sum needs a typed description (5+ chars)", code(() => P.createPr({ ...base, vendorId: sup, lumpSum: { amount: 8000, note: "ผัก" } }, v)) === "lump_invalid");
  ok("without lump sum, no items is still refused", code(() => P.createPr({ ...base, vendorId: sup }, v)) === "no_items");

  const id = P.createPr({ ...base, vendorId: sup, vatRate: 7, lumpSum: { amount: 8000, note: "ผักและเนื้อสัตว์ประจำสัปดาห์จากร้านลุงสม ตามที่ตกลงทางโทรศัพท์" } }, v);
  const pr = P.getPr(id)!;
  ok("a lump PR is flagged, keeps the text, totals amount + VAT", pr.lumpSum && pr.lumpNote.includes("ลุงสม") && pr.subtotal === 8000 && pr.vatAmount === 560 && pr.total === 8560 && pr.vendorName === "ร้านลุงสม");
  ok("it carries one synthetic line (so approval / PO / receiving work unchanged)", (() => { const it = P.listItems(id); return it.length === 1 && it[0].qty === 1 && it[0].unitPrice === 8000 && it[0].unit === "ยอดรวม"; })());
  ok("editing keeps lump mode and updates the amount", (() => { P.updatePr(id, { ...base, vendorId: sup, vatRate: 7, lumpSum: { amount: 9000, note: "แก้ยอดเป็น 9,000 ตามใบเสนอราคา" } }, v); const p = P.getPr(id)!; return p.total === 9630 && p.lumpNote.startsWith("แก้ยอด"); })());

  db.prepare("UPDATE purchase_requests SET status = 'approved' WHERE id = ?").run(id);
  P.issuePo(id, {}, v);
  const r = P.receiveWithInvoice(id, { invoiceDate: "2026-12-01", hasTaxInvoice: true, paymentStatus: "unpaid", lines: [], billPending: true }, v);
  const e = db.prepare("SELECT * FROM accounta_expenses WHERE id = ?").get(r.expenseId) as Record<string, unknown>;
  ok("no bill yet: the expense is booked for the PR total, confirmed, tagged awaiting_doc, no tax invoice / VAT claimed", e.amount_total === 9630 && e.review_status === "confirmed" && e.awaiting_doc === 1 && e.has_tax_invoice === 0 && e.vat_amount === 0 && e.invoice_no === null && e.bill_date === "2026-12-01" && e.branch_id === nama && e.category === cat);
  ok("it is linked to the PO and the purchase closes; the link shows the awaiting flag", P.getPr(id)!.status === "closed" && P.listLinkedBills(id)[0].awaitingDoc === true);
  ok("only a branch admin of that branch may tick the bill as received", code(() => P.markBillReceived(id, r.expenseId, P.viewerOf({ id: 999, role: "staff", adminBranchIds: [] }))) === "forbidden");
  ok("a bill not linked to this PR cannot be ticked through it", code(() => P.markBillReceived(id, 12345, v)) === "bill_invalid");
  P.markBillReceived(id, r.expenseId, v);
  ok("ticking removes the awaiting tag, the amount stays", (db.prepare("SELECT awaiting_doc a, amount_total t FROM accounta_expenses WHERE id = ?").get(r.expenseId) as { a: number; t: number }).a === 0 && P.listLinkedBills(id)[0].awaitingDoc === false);

  ok("a supplier chosen from INVENTA no longer breaks the ACCOUNTA bill (separate vendor tables: matched by name, else left unset)", (db.prepare("SELECT vendor_id v, vendor_name n FROM accounta_expenses WHERE id = ?").get(r.expenseId) as { v: number | null; n: string }).n === "ร้านลุงสม");
  // a normal itemised PR can also be received without the bill
  const b = P.createPr({ ...base, vendorId: sup, items: [{ description: "ผักกาด", qty: 10, unit: "กก.", unit_price: 40 }] }, v);
  db.prepare("UPDATE purchase_requests SET status = 'approved' WHERE id = ?").run(b); P.issuePo(b, {}, v);
  const rb = P.receiveWithInvoice(b, { invoiceDate: "2026-12-02", hasTaxInvoice: false, paymentStatus: "paid", paymentMethod: "เงินสด", lines: [], billPending: true }, v);
  ok("an itemised PR can be received with the bill still to come", (db.prepare("SELECT awaiting_doc a, amount_total t FROM accounta_expenses WHERE id = ?").get(rb.expenseId) as { a: number; t: number }).a === 1);
  // and the normal path is untouched: a tax invoice still needs its number
  const c = P.createPr({ ...base, vendorId: sup, items: [{ description: "ผักบุ้ง", qty: 1, unit: "กก.", unit_price: 100 }] }, v);
  db.prepare("UPDATE purchase_requests SET status = 'approved' WHERE id = ?").run(c); P.issuePo(c, {}, v);
  ok("without billPending a tax invoice still needs its number", code(() => P.receiveWithInvoice(c, { invoiceDate: "2026-12-02", hasTaxInvoice: true, paymentStatus: "unpaid", lines: [] }, v)) === "invoice_invalid");

  cleanup();
  if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
  console.log("\nall passed");
})();
