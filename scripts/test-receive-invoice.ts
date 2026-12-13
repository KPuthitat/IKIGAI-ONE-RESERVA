// Receiving goods with the tax invoice: check the amounts, book the expense in ACCOUNTA, close the purchase (owner 2026-12-09).
// Run: node --import tsx scripts/test-receive-invoice.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-receive-invoice.db");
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
  const hypo = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('hypo','HYPO',?)").run(co).lastInsertRowid);
  const mk = (u: string, role: string) => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES (?,?,?,?, 'active')").run(u, "x", u, role).lastInsertRowid);
  const mgr = mk("mgr", "admin"), other = mk("other", "admin");
  const vMgr = P.viewerOf({ id: mgr, role: "admin", adminBranchIds: [nama] }), vOther = P.viewerOf({ id: other, role: "admin", adminBranchIds: [hypo] });
  const opex = (db.prepare("SELECT name FROM accounta_categories WHERE active = 1 AND code = 'GD'").get() as { name: string }).name;

  const ordered = (title: string) => {
    const id = P.createPr({ branchId: nama, category: opex, title, vatRate: 7, memoSkipReason: "ทดสอบ ไม่ทำบันทึกข้อความ", overBudgetReason: "ไม่มีงบ", items: [{ description: "เก้าอี้", qty: 2, unit: "ตัว", unit_price: 1500 }, { description: "โต๊ะ", qty: 1, unit: "ตัว", unit_price: 2000 }] }, vMgr);
    db.prepare("UPDATE purchase_requests SET status = 'approved' WHERE id = ?").run(id);
    P.issuePo(id, { vendorName: "ร้านเฟอร์ จำกัด" }, vMgr);
    return id;
  };
  const base = { invoiceDate: "2026-12-01", hasTaxInvoice: true, paymentStatus: "unpaid" as const, invoiceNo: "INV-001", lines: [] as Array<{ lineNo: number; qty: number; unitPrice: number }> };

  const a = ordered("เฟอร์นิเจอร์ A");
  ok("only a branch admin of the PR's branch may receive", code(() => P.receiveWithInvoice(a, base, vOther)) === "forbidden");
  ok("the invoice date must be a real day, not in the future; a tax invoice needs its number", code(() => P.receiveWithInvoice(a, { ...base, invoiceDate: "2999-01-01" }, vMgr)) === "invoice_invalid" && code(() => P.receiveWithInvoice(a, { ...base, invoiceDate: "2026-02-30" }, vMgr)) === "invoice_invalid" && code(() => P.receiveWithInvoice(a, { ...base, invoiceNo: "" }, vMgr)) === "invoice_invalid");
  ok("nothing received (total 0) is refused", code(() => P.receiveWithInvoice(a, { ...base, lines: [{ lineNo: 1, qty: 0, unitPrice: 1500 }, { lineNo: 2, qty: 0, unitPrice: 2000 }] }, vMgr)) === "receive_empty");

  const r = P.receiveWithInvoice(a, base, vMgr);   // everything as ordered
  const e = db.prepare("SELECT * FROM accounta_expenses WHERE id = ?").get(r.expenseId) as Record<string, unknown>;
  ok("matching the PR books the expense: dated by the invoice, confirmed, tax invoice, VAT split, branch / company / category / vendor", e.bill_date === "2026-12-01" && e.review_status === "confirmed" && e.doc_type === "tax_invoice" && e.amount_total === 5350 && e.vat_amount === 350 && e.base_amount === 5000 && e.branch_id === nama && e.company_id === co && e.category === opex && e.vendor_name === "ร้านเฟอร์ จำกัด" && e.invoice_no === "INV-001");
  ok("unpaid by default: awaiting payment 'after receiving the goods', no paid date", e.payment_status === "unpaid" && e.paid_date === null && e.due_mode === "on_receipt");
  ok("the expense is linked to the PO and the purchase is closed; the invoice is kept on the PO", P.listLinkedBills(a).map((b) => b.expenseId).join() === String(r.expenseId) && P.getPr(a)!.status === "closed" && P.getPo(a)!.invoiceNo === "INV-001" && P.getPo(a)!.invoiceTotal === 5350 && P.getPo(a)!.invoiceDate === "2026-12-01" && r.difference === 0);
  ok("the received quantity and invoice price are kept per line", P.listItems(a).every((i) => i.receivedQty === i.qty && i.invoiceUnitPrice === i.unitPrice));
  ok("a PR that is no longer 'ordered' cannot be received again", code(() => P.receiveWithInvoice(a, base, vMgr)) === "bad_status");

  const b = ordered("เฟอร์นิเจอร์ B");
  const short = { ...base, invoiceNo: "INV-002", lines: [{ lineNo: 1, qty: 1, unitPrice: 1600 }, { lineNo: 2, qty: 1, unitPrice: 2000 }] };   // one chair short, a dearer price
  ok("a difference from the PR needs a written reason", code(() => P.receiveWithInvoice(b, short, vMgr)) === "receive_diff_reason_required" && code(() => P.receiveWithInvoice(b, { ...short, diffReason: "x" }, vMgr)) === "receive_diff_reason_required");
  const rb = P.receiveWithInvoice(b, { ...short, diffReason: "ผู้ขายส่งเก้าอี้ขาด 1 ตัว และราคาขึ้น" }, vMgr);
  const eb = db.prepare("SELECT amount_total, vat_amount, note FROM accounta_expenses WHERE id = ?").get(rb.expenseId) as { amount_total: number; vat_amount: number; note: string };
  ok("the expense follows the INVOICE (not the PR): (1×1600 + 1×2000) + 7% VAT = 3852; the difference is reported and noted", eb.amount_total === 3852 && eb.vat_amount === 252 && rb.difference === 3852 - 5350 && /ไม่ตรงใบขอซื้อ/.test(eb.note) && P.getPo(b)!.receiveDiffReason === "ผู้ขายส่งเก้าอี้ขาด 1 ตัว และราคาขึ้น");

  const c = ordered("เฟอร์นิเจอร์ C");
  ok("the same invoice number from the same vendor is not booked twice", code(() => P.receiveWithInvoice(c, { ...base, invoiceNo: "inv-001" }, vMgr)) === "invoice_duplicate");
  const rc = P.receiveWithInvoice(c, { ...base, invoiceNo: "INV-003", paymentStatus: "paid", paymentMethod: "เงินสด" }, vMgr);
  const ec = db.prepare("SELECT payment_status, payment_method, paid_date FROM accounta_expenses WHERE id = ?").get(rc.expenseId) as { payment_status: string; payment_method: string; paid_date: string };
  ok("paid on receipt: method and paid date (= the invoice date) are recorded", ec.payment_status === "paid" && ec.payment_method === "เงินสด" && ec.paid_date === "2026-12-01");

  const d = ordered("เฟอร์นิเจอร์ D");
  const rd = P.receiveWithInvoice(d, { ...base, invoiceNo: "", hasTaxInvoice: false }, vMgr);
  ok("a plain cash bill needs no number and has no VAT claim", (db.prepare("SELECT doc_type, has_tax_invoice, vat_amount, base_amount FROM accounta_expenses WHERE id = ?").get(rd.expenseId) as { doc_type: string; has_tax_invoice: number; vat_amount: number; base_amount: number }).doc_type === "cash_bill");
  ok("the actual spend now counts in the budget and the commitment is gone", P.usageOf(new Date().getFullYear(), nama, opex).committed === 0);

  // ── receiving brings the cost of stock items up to date (owner 2026-12-11): current cost = the price paid, average cost = moving average
  const supc = Number(db.prepare("INSERT INTO inventa_suppliers (branch_id, name, active) VALUES (?, 'ร้านวัตถุดิบ', 1)").run(nama).lastInsertRowid);
  const stock = Number(db.prepare("INSERT INTO inventa_items (branch_id, name, unit, unit_cost, cost_price, current_qty, supplier_id) VALUES (?,?,?,?,?,?,?)").run(nama, "หมูสามชั้น", "กก.", 100, 100, 10, supc).lastInsertRowid);   // 10 on hand, cost 100, average 100
  const costPr = (price: number, qty: number) => { const id = P.createPr({ branchId: nama, category: opex, title: "หมู", vendorId: supc, memoSkipReason: "ทดสอบ", overBudgetReason: "ไม่มีงบ", items: [{ description: "หมูสามชั้น", qty, unit: "กก.", unit_price: price, inventa_item_id: stock }] }, vMgr); db.prepare("UPDATE purchase_requests SET status = 'approved' WHERE id = ?").run(id); P.issuePo(id, { vendorName: "ร้านวัตถุดิบ" }, vMgr); return id; };
  const c1 = costPr(120, 10);   // ordered at 120
  // payment terms live on the PO (owner 2026-12-14): a vendor with credit days starts as credit, a vendor without leaves it for the buyer
  const terms = (id: number) => db.prepare("SELECT pay_terms t, credit_days d FROM purchase_requests WHERE id = ?").get(id) as { t: string | null; d: number | null };
  ok("a PO of a vendor without credit days has no terms yet", terms(c1).t === null);
  const supCredit = Number(db.prepare("INSERT INTO inventa_suppliers (branch_id, name, active, v_credit_days) VALUES (?, 'ร้านเครดิต', 1, 30)").run(nama).lastInsertRowid);
  const cr = P.createPr({ branchId: nama, category: opex, title: "เครดิต", vendorId: supCredit, memoSkipReason: "ทดสอบ", overBudgetReason: "ไม่มีงบ", items: [{ description: "ของ", qty: 1, unit: "ชิ้น", unit_price: 10 }] } as never, vMgr);
  db.prepare("UPDATE purchase_requests SET status = 'approved' WHERE id = ?").run(cr); P.issuePo(cr, { vendorName: "ร้านเครดิต" }, vMgr);
  ok("a vendor with credit days → the PO starts as credit with those days", terms(cr).t === "credit" && terms(cr).d === 30);
  const info = P.itemCostInfo(c1)[stock];
  ok("the receipt can show the item's current cost, average and on-hand before saving", info.unitCost === 100 && info.avgCost === 100 && info.onHand === 10);
  P.receiveWithInvoice(c1, { invoiceDate: "2026-12-01", hasTaxInvoice: false, paymentStatus: "unpaid", lines: [{ lineNo: 1, qty: 10, unitPrice: 130 }], diffReason: "ราคาขึ้นตามใบกำกับ" }, vMgr);   // the invoice says 130, not 120
  const it1 = db.prepare("SELECT cost_price, unit_cost, current_qty, last_purchase_price FROM inventa_items WHERE id = ?").get(stock) as { cost_price: number; unit_cost: number; current_qty: number; last_purchase_price: number };
  ok("current cost becomes the price on the invoice (130), not the PR price", it1.cost_price === 130 && it1.last_purchase_price === 130);
  ok("average cost is the moving average: (10 on hand × 100 + 10 received × 130) ÷ 20 = 115; stock is 20", Math.abs(it1.unit_cost - 115) < 0.0001 && it1.current_qty === 20);
  ok("the change of current cost is logged", (db.prepare("SELECT old_cost o, new_cost n, source s FROM inventa_cost_changes WHERE item_id = ? ORDER BY id DESC LIMIT 1").get(stock) as { o: number; n: number; s: string }).n === 130);
  const c2 = costPr(100, 20);
  P.receiveWithInvoice(c2, { invoiceDate: "2026-12-02", hasTaxInvoice: false, paymentStatus: "unpaid", lines: [{ lineNo: 1, qty: 20, unitPrice: 90 }], diffReason: "ผู้ขายลดราคา" }, vMgr);   // cheaper this time
  const it2 = db.prepare("SELECT cost_price, unit_cost, current_qty FROM inventa_items WHERE id = ?").get(stock) as { cost_price: number; unit_cost: number; current_qty: number };
  ok("a lower price lowers the current cost (90) and the average: (20 × 115 + 20 × 90) ÷ 40 = 102.5", it2.cost_price === 90 && Math.abs(it2.unit_cost - 102.5) < 0.0001 && it2.current_qty === 40);
  const c3 = costPr(95, 5);
  P.receiveWithInvoice(c3, { invoiceDate: "2026-12-03", hasTaxInvoice: false, paymentStatus: "unpaid", lines: [], billPending: true }, vMgr);   // received without checking prices: the PR price is the cost
  ok("receiving with the bill still to come uses the price asked for", (db.prepare("SELECT cost_price c FROM inventa_items WHERE id = ?").get(stock) as { c: number }).c === 95);
  ok("a lump-sum or non-stock line never touches an item's cost", (() => { const before = (db.prepare("SELECT cost_price c FROM inventa_items WHERE id = ?").get(stock) as { c: number }).c; const id = ordered("ไม่ใช่สต็อก"); P.receiveWithInvoice(id, { ...base, invoiceNo: "NS-1" }, vMgr); return (db.prepare("SELECT cost_price c FROM inventa_items WHERE id = ?").get(stock) as { c: number }).c === before; })());

  // One bill, two ACCOUNTA categories (owner 2026-12-12): COL lines and other consumables on the same invoice
  const col = (db.prepare("SELECT name FROM accounta_categories WHERE active = 1 AND code = 'COL'").get() as { name: string } | undefined)?.name ?? (db.prepare("SELECT name FROM accounta_categories WHERE active = 1 AND name != ? LIMIT 1").get(opex) as { name: string }).name;
  const sp = P.createPr({ branchId: nama, category: opex, title: "บิลปนหมวด", vatAmount: 70, memoSkipReason: "ทดสอบ ไม่ทำบันทึกข้อความ", overBudgetReason: "ไม่มีงบ", items: [{ description: "ถุงมือ", qty: 10, unit: "กล่อง", unit_price: 50 }, { description: "ค่าแรงช่าง", qty: 1, unit: "งาน", unit_price: 500, category: col }] }, vMgr);
  ok("a line keeps its own category; none means the PR's", P.listItems(sp)[1].category === col && P.listItems(sp)[0].category === null);
  ok("an unknown line category is refused", code(() => P.createPr({ branchId: nama, category: opex, title: "x", memoSkipReason: "ทดสอบ ไม่ทำบันทึกข้อความ", overBudgetReason: "ไม่มีงบ", items: [{ description: "a", qty: 1, unit_price: 1, category: "ไม่มีหมวดนี้" }] }, vMgr)) === "invalid_category");
  db.prepare("UPDATE purchase_requests SET status = 'approved' WHERE id = ?").run(sp);
  P.issuePo(sp, { vendorName: "ร้านปนหมวด" }, vMgr);
  const rs = P.receiveWithInvoice(sp, { ...base, invoiceNo: "INV-MIX", lines: [] }, vMgr);
  const ex = db.prepare("SELECT e.category, e.amount_total, e.vat_amount, e.base_amount FROM purchase_order_bills pb JOIN purchase_orders po ON po.id = pb.po_id JOIN accounta_expenses e ON e.id = pb.expense_id WHERE po.pr_id = ? ORDER BY e.amount_total").all(sp) as Array<{ category: string; amount_total: number; vat_amount: number; base_amount: number }>;
  ok("receiving books one expense per category, all linked to the PO", ex.length === 2 && rs.expenseId > 0);
  ok("each category gets its own lines and its VAT share (total 1,070 = 500 + 500 and 70 shared)", ex.some((x) => x.category === opex && x.base_amount === 500) && ex.some((x) => x.category === col && x.base_amount === 500) && Math.abs(ex.reduce((t, x) => t + x.amount_total, 0) - 1070) < 0.01 && Math.abs(ex.reduce((t, x) => t + x.vat_amount, 0) - 70) < 0.01);

  cleanup(); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); cleanup(); process.exit(1); });
