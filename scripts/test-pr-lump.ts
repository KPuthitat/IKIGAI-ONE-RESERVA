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
  const gd = cat;
  const sup = Number(db.prepare("INSERT INTO inventa_suppliers (branch_id, name, active) VALUES (?, 'ร้านลุงสม', 1)").run(nama).lastInsertRowid);
  const base = { branchId: nama, category: cat, title: "ผักและเนื้อสัตว์ประจำสัปดาห์", memoSkipReason: "ทดสอบ", overBudgetReason: "ไม่มีงบ", items: [] as Array<{ description: string; qty: number; unit?: string; unit_price: number }> };

  ok("lump sum needs a vendor", code(() => P.createPr({ ...base, lumpSum: { amount: 8000, note: "ผักและเนื้อประจำสัปดาห์" } }, v)) === "lump_invalid");
  ok("lump sum needs an amount > 0", code(() => P.createPr({ ...base, vendorId: sup, lumpSum: { amount: 0, note: "ผักและเนื้อประจำสัปดาห์" } }, v)) === "lump_invalid");
  ok("lump sum needs a typed description (5+ chars)", code(() => P.createPr({ ...base, vendorId: sup, lumpSum: { amount: 8000, note: "ผัก" } }, v)) === "lump_invalid");
  ok("without lump sum, no items is still refused", code(() => P.createPr({ ...base, vendorId: sup }, v)) === "no_items");

  const id = P.createPr({ ...base, vendorId: sup, vatRate: 7, lumpSum: { amount: 8000, note: "ผักและเนื้อสัตว์ประจำสัปดาห์จากร้านลุงสม ตามที่ตกลงทางโทรศัพท์" } }, v);
  // VAT as a typed amount (owner 2026-12-12): only part of the bill carries VAT
  const idV = P.createPr({ ...base, vendorId: sup, vatAmount: 245.5, lumpSum: { amount: 8000, note: "ผักและเนื้อสัตว์ประจำสัปดาห์จากร้านลุงสม" } }, v);
  const pV = P.getPr(idV)!;
  ok("a typed VAT amount is kept as typed (not 7% of everything)", pV.vatAmount === 245.5 && pV.total === 8245.5 && pV.vatRate === 7);
  ok("VAT 0 means none", (() => { const x = P.getPr(P.createPr({ ...base, vendorId: sup, vatAmount: 0, lumpSum: { amount: 8000, note: "ผักและเนื้อสัตว์ประจำสัปดาห์" } }, v))!; return x.vatAmount === 0 && x.vatRate === 0 && x.total === 8000; })());
  ok("VAT above the subtotal or negative is refused", code(() => P.createPr({ ...base, vendorId: sup, vatAmount: 9000, lumpSum: { amount: 8000, note: "ผักและเนื้อสัตว์ประจำสัปดาห์" } }, v)) === "invalid_vat" && code(() => P.createPr({ ...base, vendorId: sup, vatAmount: -1, lumpSum: { amount: 8000, note: "ผักและเนื้อสัตว์ประจำสัปดาห์" } }, v)) === "invalid_vat");
  // payment terms (owner 2026-12-12)
  const mkT = (extra: object) => P.createPr({ ...base, vendorId: sup, lumpSum: { amount: 1000, note: "ผักและเนื้อสัตว์ประจำสัปดาห์" }, ...extra }, v);
  ok("payment terms are stored: credit with days, COD, cycle, advance", (() => { const c = P.getPr(mkT({ payTerms: "credit", creditDays: 30 }))!; const d = P.getPr(mkT({ payTerms: "cod", creditDays: 9 }))!; return c.payTerms === "credit" && c.creditDays === 30 && d.payTerms === "cod" && d.creditDays === null && P.getPr(mkT({ payTerms: "cycle" }))!.payTerms === "cycle" && P.getPr(mkT({ payTerms: "advance" }))!.payTerms === "advance"; })());
  ok("none is allowed; credit needs 1-365 days; an unknown term is refused", P.getPr(mkT({}))!.payTerms === null && code(() => mkT({ payTerms: "credit" })) === "invalid_terms" && code(() => mkT({ payTerms: "credit", creditDays: 400 })) === "invalid_terms" && code(() => mkT({ payTerms: "barter" })) === "invalid_terms");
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

  // ── approved material PR → PO at once; the requester receives it; later the real bill is paired (owner 2026-12-11)
  const staff = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('nong','x','nong','staff','active')").run().lastInsertRowid);
  const other = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('other','x','other','staff','active')").run().lastInsertRowid);
  const vStaff = P.viewerOf({ id: staff, role: "staff", adminBranchIds: [] }), vOther = P.viewerOf({ id: other, role: "staff", adminBranchIds: [] });
  const exec = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,is_c_level) VALUES ('exec','x','exec','admin','active',1)").run().lastInsertRowid);
  db.prepare("INSERT INTO pr_delegations (branch_id, delegate_user_id, supervisor_user_id, status, valid_date, requested_at) VALUES (?,?,?,?,?,datetime('now'))").run(nama, staff, mgr, "acknowledged", new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10));
  const mkPr = (cat: string, amt: number) => { const id = Number(db.prepare("INSERT INTO purchase_requests (pr_no, branch_id, kind, category, title, status, total, subtotal, vendor_id, vendor_name, requested_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(`PR-T-${Math.random()}`, nama, "opex", cat, "หมูพารวย", "submitted", amt, amt, sup, "ร้านลุงสม", staff).lastInsertRowid); db.prepare("INSERT INTO purchase_request_items (pr_id, line_no, description, qty, unit, unit_price, amount) VALUES (?,1,'หมู',1,'ยอดรวม',?,?)").run(id, amt, amt); return id; };
  const gdPr = mkPr(gd, 4000);
  db.prepare("UPDATE purchase_requests SET status = 'approved' WHERE id = ?").run(gdPr);
  // the approval path auto-issues the PO: exercise it through decidePr's helper by approving a fresh submitted PR with the owner's rights
  const gd2 = mkPr(gd, 4000);
  const owner = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('boss','x','boss','super_admin','active')").run().lastInsertRowid);
  const vOwner = P.viewerOf({ id: owner, role: "super_admin", adminBranchIds: [nama] });
  P.decidePr(gd2, true, "", vOwner);
  ok("an approved material PR with a vendor is ordered at once (PO issued automatically)", P.getPr(gd2)!.status === "ordered" && !!P.getPo(gd2) && P.getPo(gd2)!.vendorName === "ร้านลุงสม");
  const other2 = (db.prepare("SELECT name FROM accounta_categories WHERE code = 'MK'").get() as { name: string }).name;
  const mkId = mkPr(other2, 5000); P.decidePr(mkId, true, "", vOwner);
  ok("other categories keep the manual PO (approved, not ordered)", P.getPr(mkId)!.status === "approved" && !P.getPo(mkId));
  ok("someone else cannot receive the requester's PR", code(() => P.receiveWithInvoice(gd2, { invoiceDate: "2026-12-02", hasTaxInvoice: false, paymentStatus: "unpaid", lines: [], billPending: true }, vOther)) === "forbidden");
  const rr = P.receiveWithInvoice(gd2, { invoiceDate: "2026-12-02", hasTaxInvoice: false, paymentStatus: "unpaid", dueMode: "on_receipt", lines: [], billPending: true }, vStaff);
  ok("the requester receives it themselves: booked in ACCOUNTA now as 'รอเอกสาร' for 4,000", (db.prepare("SELECT amount_total t, awaiting_doc a, branch_id b FROM accounta_expenses WHERE id = ?").get(rr.expenseId) as { t: number; a: number; b: number }).t === 4000 && P.getPr(gd2)!.status === "closed");
  ok("a non-material PR cannot be received by its requester", P.requesterMayReceive(vStaff, P.getPr(mkId)!) === false);

  // the real bill arrives later: suggested, then paired (the booked entry is replaced, nothing counted twice)
  const real = Number(db.prepare("INSERT INTO accounta_expenses (branch_id, bill_date, vendor_name, category, amount_total, review_status, invoice_no) VALUES (?,?,?,?,?, 'confirmed', 'INV-9')").run(nama, "2026-12-05", "ร้านลุงสม ", gd, 4000, ).lastInsertRowid);
  const far = Number(db.prepare("INSERT INTO accounta_expenses (branch_id, bill_date, vendor_name, category, amount_total, review_status) VALUES (?,?,?,?,?, 'confirmed')").run(nama, "2026-12-05", "ร้านอื่น", gd, 4000).lastInsertRowid);
  const near = Number(db.prepare("INSERT INTO accounta_expenses (branch_id, bill_date, vendor_name, category, amount_total, review_status) VALUES (?,?,?,?,?, 'confirmed')").run(nama, "2026-12-06", "ร้านลุงสม", gd, 4050).lastInsertRowid);
  const m = P.suggestBillMatches(gd2);
  ok("matches: same vendor (case/space-insensitive), amount equal or within 2%, close in date — a different vendor is not suggested; the exact one comes first", m.length === 2 && m[0].bill.expenseId === real && m[0].exact && m[1].bill.expenseId === near && !m[1].exact && !m.some((x) => x.bill.expenseId === far));
  ok("only a branch admin may pair", code(() => P.pairBill(gd2, rr.expenseId, real, vStaff)) === "forbidden");
  ok("a bill that was not suggested cannot be paired", code(() => P.pairBill(gd2, rr.expenseId, far, vOwner)) === "bill_invalid");
  P.pairBill(gd2, rr.expenseId, real, vOwner);
  ok("pairing links the real bill, removes the booked 'รอเอกสาร' entry (spend counted once) and keeps the purchase closed", P.listLinkedBills(gd2).map((b) => b.expenseId).join() === String(real) && !db.prepare("SELECT 1 FROM accounta_expenses WHERE id = ?").get(rr.expenseId) && P.getPr(gd2)!.status === "closed");
  ok("no suggestion is left once paired", P.suggestBillMatches(gd2).length === 0);

  cleanup();
  if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
  console.log("\nall passed");
})();
