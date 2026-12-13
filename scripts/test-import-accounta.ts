// Goods receipt in two steps: receive first, then import the bill to ACCOUNTA with a payment plan (owner 2026-12-14).
// Run: node --import tsx scripts/test-import-accounta.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-import-accounta.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const P = await import("../src/lib/purchasing");
  const D = await import("../src/lib/purchase-po-doc");
  const db = getDb();
  db.prepare("INSERT OR REPLACE INTO purchasing_settings (key, value) VALUES ('quotes_required', '0')").run();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const code = (fn: () => unknown): string => { try { fn(); return ""; } catch (e) { return e instanceof P.PurchasingError ? e.code : e instanceof Error ? e.message : String(e); } };
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('c')").run().lastInsertRowid);
  const nama = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('nama','NAMA',?)").run(co).lastInsertRowid);
  const mgr = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('mgr','x','ผู้จัดการ','admin','active')").run().lastInsertRowid);
  const emp = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('emp','x','สมชาย','staff','active')").run().lastInsertRowid);
  const v = P.viewerOf({ id: mgr, role: "admin", adminBranchIds: [nama] });
  const gd = (db.prepare("SELECT name FROM accounta_categories WHERE active = 1 AND code = 'GD'").get() as { name: string }).name;
  const other = (db.prepare("SELECT name FROM accounta_categories WHERE active = 1 AND code != 'GD' LIMIT 1").get() as { name: string }).name;
  const bank = Number(db.prepare("INSERT INTO accounta_cash_accounts (name, type) VALUES ('KBank', 'bank')").run().lastInsertRowid);
  const petty = Number(db.prepare("INSERT INTO accounta_cash_accounts (name, type) VALUES ('เงินสดย่อย', 'cash')").run().lastInsertRowid);

  const received = (title: string) => {
    const id = P.createPr({ branchId: nama, category: gd, title, memoSkipReason: "ทดสอบ", overBudgetReason: "ไม่มีงบ", items: [{ description: "ผัก", qty: 10, unit: "กก.", unit_price: 100 }, { description: "ถุงมือ", qty: 5, unit: "กล่อง", unit_price: 200 }] } as never, v);
    db.prepare("UPDATE purchase_requests SET status = 'approved' WHERE id = ?").run(id);
    P.issuePo(id, { vendorName: "ร้านทดสอบ" }, v);
    P.receivePo(id, "ครบ", v);
    return id;   // 10 × 100 = 1000 (GD) + 5 × 200 = 1000
  };
  const base = { billDate: "2026-12-01", hasTaxInvoice: false, lines: [] as Array<{ lineNo: number; unitPrice: number; category?: string | null }> };
  const exps = (id: number) => db.prepare("SELECT e.* FROM purchase_order_bills pb JOIN purchase_orders po ON po.id = pb.po_id JOIN accounta_expenses e ON e.id = pb.expense_id WHERE po.pr_id = ? ORDER BY e.id").all(id) as Array<Record<string, unknown>>;

  // credit
  const a = received("เครดิต");
  ok("receiving books nothing in ACCOUNTA yet", exps(a).length === 0 && P.getPr(a)!.status === "received");
  ok("only a branch admin may import", code(() => P.importToAccounta(a, { ...base, payment: { kind: "credit", dueMode: "on_receipt" } }, P.viewerOf({ id: emp, role: "staff", adminBranchIds: [] }))) === "forbidden");
  ok("a future bill date is refused", code(() => P.importToAccounta(a, { ...base, billDate: "2999-01-01", payment: { kind: "credit", dueMode: "on_receipt" } }, v)) === "invoice_invalid");
  ok("a due date is needed when due_mode is date", code(() => P.importToAccounta(a, { ...base, payment: { kind: "credit", dueMode: "date" } }, v)) === "invoice_invalid");
  const ra = P.importToAccounta(a, { ...base, payment: { kind: "credit", dueMode: "date", dueDate: "2026-12-31" } }, v);
  const ea = exps(a);
  ok("credit: one unpaid expense with the due date; the PR closes", ea.length === 1 && ea[0].payment_status === "unpaid" && ea[0].due_date === "2026-12-31" && ra.total === 2000 && P.getPr(a)!.status === "closed");
  ok("importing twice is refused (the PR is already closed)", code(() => P.importToAccounta(a, { ...base, payment: { kind: "credit", dueMode: "on_receipt" } }, v)) === "bad_status");

  // per-line categories → one expense per category
  const b = received("แยกหมวด");
  P.importToAccounta(b, { ...base, lines: [{ lineNo: 2, unitPrice: 200, category: other }], payment: { kind: "cod", accountId: bank, paidDate: "2026-12-02", method: null } }, v);
  const eb = exps(b);
  ok("a bill of 2 lines with 2 categories → 2 expenses of 1000 each", eb.length === 2 && eb.map((x) => x.category).sort().join() === [gd, other].sort().join() && eb.every((x) => x.amount_total === 1000));
  ok("COD: paid on the date from the chosen account", eb.every((x) => x.payment_status === "paid" && x.paid_date === "2026-12-02" && x.cash_account_id === bank));

  // price change needs a reason
  const c = received("ราคาเปลี่ยน");
  ok("a changed price needs a reason", code(() => P.importToAccounta(c, { ...base, lines: [{ lineNo: 1, unitPrice: 120 }], payment: { kind: "credit", dueMode: "on_receipt" } }, v)) === "receive_diff_reason_required");
  const rc = P.importToAccounta(c, { ...base, diffReason: "ราคาขึ้นตามบิล", lines: [{ lineNo: 1, unitPrice: 120 }], payment: { kind: "credit", dueMode: "on_receipt" } }, v);
  ok("the edited price is used (10×120 + 1000 = 2200)", rc.total === 2200 && rc.difference === 200);

  // prepaid (PO paid in advance)
  const d = received("ล่วงหน้า");
  ok("prepaid is refused while the PO is not marked paid", code(() => P.importToAccounta(d, { ...base, payment: { kind: "prepaid" } }, v)) === "po_not_paid");
  D.setPoPayment(d, { paid: true, paidDate: "2026-11-30", accountId: bank });
  P.importToAccounta(d, { ...base, payment: { kind: "prepaid" } }, v);
  const ed = exps(d);
  ok("prepaid: paid on the PO's date from the PO's account — nothing typed twice", ed.length === 1 && ed[0].payment_status === "paid" && ed[0].paid_date === "2026-11-30" && ed[0].cash_account_id === bank);

  // petty cash must be a cash account
  const f = received("เงินสดย่อย");
  ok("petty cash needs a cash-type account", code(() => P.importToAccounta(f, { ...base, payment: { kind: "petty_cash", accountId: bank, paidDate: "2026-12-02" } }, v)) === "invalid_account");
  P.importToAccounta(f, { ...base, payment: { kind: "petty_cash", accountId: petty, paidDate: "2026-12-02" } }, v);
  ok("petty cash: paid from the cash account", exps(f).every((x) => x.payment_status === "paid" && x.cash_account_id === petty));

  // deposit: part paid, rest owed — the amounts add up to the bill
  const g = received("มัดจำ");
  ok("a deposit must be less than the total", code(() => P.importToAccounta(g, { ...base, payment: { kind: "deposit", amount: 2000, accountId: bank, paidDate: "2026-12-02", dueMode: "on_receipt" } }, v)) === "invalid_item");
  P.importToAccounta(g, { ...base, payment: { kind: "deposit", amount: 500, accountId: bank, paidDate: "2026-12-02", dueMode: "cycle" } }, v);
  const eg = exps(g);
  const paid = eg.filter((x) => x.payment_status === "paid").reduce((s, x) => s + (x.amount_total as number), 0), unpaid = eg.filter((x) => x.payment_status === "unpaid").reduce((s, x) => s + (x.amount_total as number), 0);
  ok("deposit: 500 paid + 1500 owed = 2000; the owed part follows the cycle", Math.abs(paid - 500) < 0.01 && Math.abs(unpaid - 1500) < 0.01 && eg.filter((x) => x.payment_status === "unpaid").every((x) => x.due_mode === "cycle"));

  // an employee paid first
  const h = received("สำรองจ่าย");
  P.importToAccounta(h, { ...base, payment: { kind: "staff_advance", userId: emp } }, v);
  ok("staff advance: unpaid and names the employee to reimburse", exps(h).every((x) => x.payment_status === "unpaid" && String(x.note).includes("สมชาย")));

  // no bill yet
  const i = received("ยังไม่ได้บิล");
  P.importToAccounta(i, { ...base, billPending: true, payment: { kind: "credit", dueMode: "on_receipt" } }, v);
  ok("no bill yet: tagged รอเอกสาร", exps(i).every((x) => x.awaiting_doc === 1));
  cleanup();
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log("all passed");
})();
