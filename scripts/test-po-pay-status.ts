// A PO goes to the vendor as "รอชำระ"; marking it paid records when and how (owner 2026-12-13). Run: node --import tsx scripts/test-po-pay-status.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-po-pay.db");
for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } }
fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const T = await import("../src/lib/pay-terms");
  const D = await import("../src/lib/purchase-po-doc");
  const N = await import("../src/lib/purchase-notify");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  ok("advance terms no longer claim 'paid'", T.payTermsLabel("advance") === "ชำระล่วงหน้า");
  ok("a new PO says รอชำระ", T.poPayLine({ terms: "advance", status: "pending" }) === "เงื่อนไขชำระเงิน: ชำระล่วงหน้า · สถานะ: รอชำระ");
  ok("paid says when and how", T.poPayLine({ terms: "advance", status: "paid", paidDate: "2026-12-13", payNote: "โอนกสิกร" }) === "เงื่อนไขชำระเงิน: ชำระล่วงหน้า · สถานะ: ชำระแล้ว เมื่อ 2026-12-13 (โอนกสิกร)");
  ok("no terms still shows the status", T.poPayLine({ terms: null, status: undefined }) === "สถานะ: รอชำระ");
  ok("English line: awaiting payment", T.poPayLineEn({ terms: "advance", status: "pending" }) === "Payment terms: Advance payment · Status: Awaiting payment");
  ok("English line: paid with date and note", T.poPayLineEn({ terms: "credit", days: 30, status: "paid", paidDate: "2026-12-13", payNote: "KBank transfer" }) === "Payment terms: Credit 30 days · Status: Paid on 2026-12-13 (KBank transfer)");
  const card = JSON.stringify(N.supplierPoFlex({ poNo: "PO-1", branchName: "NAMA", vendorName: "v", items: [], expectedDate: null, note: "", payLine: "Status: Awaiting payment" }));
  ok("the vendor card carries the payment line", card.includes("Status: Awaiting payment") && card.includes("New purchase order"));
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('c')").run().lastInsertRowid);
  const b = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('n','N',?)").run(co).lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('m','x','M','admin','active')").run().lastInsertRowid);
  const pr = Number(db.prepare("INSERT INTO purchase_requests (pr_no, branch_id, kind, category, title, reason, status, requested_by, vendor_name) VALUES ('PR-1', ?, 'opex', 'x', 't', 'r', 'ordered', ?, 'v')").run(b, u).lastInsertRowid);
  db.prepare("INSERT INTO purchase_orders (po_no, pr_id, vendor_name, total) VALUES ('PO-1', ?, 'v', 100)").run(pr);
  const st = () => db.prepare("SELECT pay_status s, paid_date d, pay_note n FROM purchase_orders WHERE pr_id = ?").get(pr) as { s: string; d: string | null; n: string | null };
  ok("a PO starts pending", st().s === "pending");
  D.setPoPayment(pr, { paid: true, paidDate: "2026-12-14", payNote: " โอน " });
  ok("paid keeps date and note", st().s === "paid" && st().d === "2026-12-14" && st().n === "โอน");
  const acct = Number(db.prepare("INSERT INTO accounta_cash_accounts (name, type) VALUES ('KBank', 'bank')").run().lastInsertRowid);
  D.setPoPayment(pr, { paid: true, paidDate: "2026-12-14", accountId: acct });
  ok("the paying account is kept with the payment", (db.prepare("SELECT pay_account_id a FROM purchase_orders WHERE pr_id = ?").get(pr) as { a: number }).a === acct);
  D.setPoPayment(pr, { paid: false });
  ok("back to pending clears them", st().s === "pending" && st().d === null && st().n === null && (db.prepare("SELECT pay_account_id a FROM purchase_orders WHERE pr_id = ?").get(pr) as { a: number | null }).a === null);
  if (failed) process.exit(1); console.log("all passed");
})();
