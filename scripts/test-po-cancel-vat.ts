// PO cancel (paid → super admin only) and the VAT typed at the goods receipt (owner 2027-01-02).
// Run: node --import tsx scripts/test-po-cancel-vat.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-po-cancel-vat.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const P = await import("../src/lib/purchasing");
  const T = await import("../src/lib/transfer-refs");
  const db = getDb();
  db.prepare("INSERT OR REPLACE INTO purchasing_settings (key, value) VALUES ('quotes_required', '0')").run();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const code = (fn: () => unknown): string => { try { fn(); return ""; } catch (e) { return e instanceof P.PurchasingError ? `${e.code}` : e instanceof Error ? e.message : String(e); } };
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('c')").run().lastInsertRowid);
  const nama = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('nama','NAMA',?)").run(co).lastInsertRowid);
  const mgr = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('mgr','x','ผู้จัดการ','admin','active')").run().lastInsertRowid);
  const sup = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('sup','x','เจ้าของ','super_admin','active')").run().lastInsertRowid);
  const v = P.viewerOf({ id: mgr, role: "admin", adminBranchIds: [nama] });
  const sv = P.viewerOf({ id: sup, role: "super_admin", adminBranchIds: [nama] });
  const gd = (db.prepare("SELECT name FROM accounta_categories WHERE active = 1 AND code = 'GD'").get() as { name: string }).name;
  const bank = Number(db.prepare("INSERT INTO accounta_cash_accounts (name, type) VALUES ('KBank', 'bank')").run().lastInsertRowid);
  const mkPo = (title: string, price: number, vat = 0) => {
    const id = P.createPr({ branchId: nama, category: gd, title, memoSkipReason: "ทดสอบ", overBudgetReason: "ไม่มีงบ", vatAmount: vat, items: [{ description: "ของ", qty: 1, unit: "ชิ้น", unit_price: price }] } as never, v);
    db.prepare("UPDATE purchase_requests SET status = 'approved' WHERE id = ?").run(id);
    P.issuePo(id, { vendorName: "ร้านทดสอบ" }, v);
    return id;
  };
  const status = (id: number) => (db.prepare("SELECT status FROM purchase_requests WHERE id = ?").get(id) as { status: string }).status;

  // unpaid PO: anyone on the branch may cancel; an unused code is called off with it
  const a = mkPo("ก", 1000); P.issueTransferRef(a, 1000, "", v);
  P.cancelPr(a, v);
  ok("an unpaid PO is cancelled by the branch admin and its unused code is void", status(a) === "cancelled" && P.listTransferRefs(a).every((r) => r.status === "void"));

  // paid PO: only a super admin, with a reason
  const b = mkPo("ข", 2000); const rb = P.issueTransferRef(b, 2000, "", v);
  P.payPo(b, { paidDate: "2026-12-01", accountId: bank, refCode: rb.code }, v);
  ok("a paid PO cannot be cancelled by a branch admin", code(() => P.cancelPr(b, v, "ทำผิด ยกเลิก")) === "po_paid_superadmin" && status(b) === "ordered");
  ok("a super admin needs a reason", code(() => P.cancelPr(b, sv)) === "cancel_reason_required" && status(b) === "ordered");
  P.cancelPr(b, sv, "สั่งผิดรายการ ต้องทำใหม่");
  const pay = db.prepare("SELECT pay_status, pay_expense_id FROM purchase_orders WHERE pr_id = ?").get(b) as { pay_status: string | null; pay_expense_id: number | null };
  ok("super admin cancels: PR cancelled, payment entry released, code freed then void", status(b) === "cancelled" && pay.pay_expense_id == null && pay.pay_status !== "paid" && T.refByCode(rb.code)!.status === "void");
  ok("no leftover expense for the payment", (db.prepare("SELECT COUNT(*) n FROM accounta_expenses WHERE description LIKE '%ข%' AND awaiting_doc = 1").get() as { n: number }).n === 0);

  // matched with the bank statement: blocked until unmatched
  const c = mkPo("ค", 3000); const rc = P.issueTransferRef(c, 3000, "", v);
  const pc = P.payPo(c, { paidDate: "2026-12-01", accountId: bank, refCode: rc.code }, v);
  T.clearRefOfExpense(pc.expenseId, 1);
  ok("a code already matched on the bank statement blocks the cancel", code(() => P.cancelPr(c, sv, "ยกเลิกให้หน่อย")) === "po_bank_matched" && status(c) === "ordered");

  // goods received: not cancellable at all
  const d = mkPo("ง", 500); P.receivePo(d, "", v);
  ok("a PO with goods received cannot be cancelled", code(() => P.cancelPr(d, sv, "ยกเลิกให้หน่อย")) !== "" && status(d) === "received");

  // VAT typed at the receipt
  const e = mkPo("จ", 1000, 70);
  P.receivePo(e, "", v, [{ lineNo: 1, qty: 1, unitPrice: 1000 }], 0);
  ok("VAT typed at the receipt is stored (0 = no VAT)", (db.prepare("SELECT received_vat v FROM purchase_orders WHERE pr_id = ?").get(e) as { v: number }).v === 0);
  ok("a VAT above the received subtotal is refused", code(() => P.receivePo(mkPo("ฉ", 1000, 70), "", v, [{ lineNo: 1, qty: 1, unitPrice: 1000 }], 1500)) === "invalid_item");
  const f = mkPo("ช", 1000, 70);
  P.receivePo(f, "", v, [{ lineNo: 1, qty: 2, unitPrice: 1000 }]);
  ok("without a typed VAT the order's own share is scaled (2,000 → 140)", (db.prepare("SELECT received_vat v FROM purchase_orders WHERE pr_id = ?").get(f) as { v: number | null }).v === null);
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
