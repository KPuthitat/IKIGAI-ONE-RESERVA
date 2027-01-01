// Transfer reference codes: issue → book with the payment → matched on the bank statement by the code (owner 2026-12-31).
// Run: node --import tsx scripts/test-transfer-refs.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-transfer-refs.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const P = await import("../src/lib/purchasing");
  const T = await import("../src/lib/transfer-refs");
  const R = await import("../src/lib/bank-recon");
  const db = getDb();
  db.prepare("INSERT OR REPLACE INTO purchasing_settings (key, value) VALUES ('quotes_required', '0')").run();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const code = (fn: () => unknown): string => { try { fn(); return ""; } catch (e) { return e instanceof P.PurchasingError ? `${e.code}:${e.detail ?? ""}` : e instanceof Error ? e.message : String(e); } };
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('c')").run().lastInsertRowid);
  const nama = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('nama','NAMA',?)").run(co).lastInsertRowid);
  const mgr = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('mgr','x','ผู้จัดการ','admin','active')").run().lastInsertRowid);
  const v = P.viewerOf({ id: mgr, role: "admin", adminBranchIds: [nama] });
  const gd = (db.prepare("SELECT name FROM accounta_categories WHERE active = 1 AND code = 'GD'").get() as { name: string }).name;
  const bank = Number(db.prepare("INSERT INTO accounta_cash_accounts (name, type) VALUES ('KBank', 'bank')").run().lastInsertRowid);
  const mkPo = (title: string, price: number) => {
    const id = P.createPr({ branchId: nama, category: gd, title, memoSkipReason: "ทดสอบ", overBudgetReason: "ไม่มีงบ", items: [{ description: "ของ", qty: 1, unit: "ชิ้น", unit_price: price }], vendorName: "ร้านทดสอบ" }, v);
    db.prepare("UPDATE purchase_requests SET status = 'approved' WHERE id = ?").run(id);
    P.issuePo(id, { vendorName: "ร้านทดสอบ" }, v);
    return id;
  };

  ok("a code is found inside a bank memo, lower-case too", T.extractRefCode("โอนค่าของ po27010042 ขอบคุณ") === "PO27010042" && T.extractRefCode("po-2701-0042") === "PO-2701-0042" && T.extractRefCode("ไม่มีรหัส") === null);
  const a = mkPo("ก", 1000);
  ok("the rule is off by default", T.refRequired() === false);
  const r1 = P.issueTransferRef(a, 600, "งวดแรก", v);
  ok("a code looks like PO27010001: letters and digits only, at most 20 characters", /^PO\d{4}0001$/.test(r1.code) && r1.code.length <= 20 && r1.amount === 600 && r1.status === "issued");
  ok("the second code of the month runs on", P.issueTransferRef(a, 400, "", v).code.endsWith("0002"));
  ok("codes together may not pass the PO total", code(() => P.issueTransferRef(a, 1, "", v)).startsWith("transfer_ref"));
  const emp = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('emp','x','พนักงาน','staff','active')").run().lastInsertRowid);
  ok("only a branch admin issues a code", code(() => P.issueTransferRef(a, 1, "", P.viewerOf({ id: emp, role: "staff", adminBranchIds: [] }))) === "forbidden:");
  const [c1, c2] = P.listTransferRefs(a);
  P.voidTransferRef(c2.id, "ออกผิดยอด", v);
  ok("an unused code can be cancelled with a reason; its amount is free again", P.listTransferRefs(a)[1].status === "void" && P.issueTransferRef(a, 400, "", v).code.endsWith("0003"));
  ok("cancelling needs a reason", code(() => P.voidTransferRef(P.listTransferRefs(a)[2].id, "x", v)).startsWith("transfer_ref"));

  // pay in advance: the rule on → a code is needed, for exactly the PO total
  T.setRefRequired(true);
  db.prepare("UPDATE pr_authority_settings SET value = '2026-12-01' WHERE key = 'transfer_ref_since'").run();
  const b = mkPo("ข", 2000);
  ok("with the rule on, an advance payment without a code is refused", code(() => P.payPo(b, { paidDate: "2026-12-01", accountId: bank }, v)).includes("รหัสอ้างอิงโอน"));
  const rb = P.issueTransferRef(b, 1500, "", v);
  ok("a code for another amount is refused", code(() => P.payPo(b, { paidDate: "2026-12-01", accountId: bank, refCode: rb.code }, v)).includes("ยอด"));
  const rb2 = P.issueTransferRef(b, 500, "", v);
  ok("a code of another PO is refused", code(() => P.payPo(b, { paidDate: "2026-12-01", accountId: bank, refCode: r1.code }, v)).startsWith("transfer_ref"));
  const full = mkPo("ค", 3000);
  const rf = P.issueTransferRef(full, 3000, "", v);
  const pr = P.payPo(full, { paidDate: "2026-12-01", accountId: bank, refCode: rf.code }, v);
  ok("the payment books the code: status booked, tied to the ACCOUNTA entry which carries the code in its note", T.refByCode(rf.code)!.status === "booked" && T.refByCode(rf.code)!.expenseId === pr.expenseId
    && (db.prepare("SELECT note FROM accounta_expenses WHERE id = ?").get(pr.expenseId) as { note: string }).note.includes(rf.code));
  ok("a booked code cannot be used twice or cancelled", T.refByCode(rf.code)!.status === "booked" && code(() => P.voidTransferRef(T.refByCode(rf.code)!.id, "ลองยกเลิก", v)).startsWith("transfer_ref"));

  // bank statement: the code in the memo matches the payment (amount equal), even when the amount-only rule would be ambiguous
  const csv = Buffer.from(["วันที่,รายละเอียด,ถอน,ฝาก,ยอดคงเหลือ", `05/12/2026,โอนให้ร้านทดสอบ ${rf.code},"3,000.00",,"7,000.00"`, "06/12/2026,โอนให้ร้านทดสอบ,\"900.00\",,\"6,100.00\"", "01/12/2026,ยอดยกมา,,\"10,000.00\",\"10,000.00\""].join("\n"), "utf8");
  const parsed = R.parseStatement(csv, "k.csv");
  const imp = R.importStatement(bank, "k.csv", parsed, mgr);
  const m = R.monthSummary(bank, "2026-12");
  const l1 = m.lines.find((l) => l.description.includes(rf.code))!, l2 = m.lines.find((l) => l.debit === 900)!;
  ok("the line with the code is matched automatically to the payment; the ref becomes cleared", imp.matched >= 1 && l1.status === "matched" && l1.kind === "expense" && l1.ref === pr.expenseId && l1.refState === "ok" && T.refByCode(rf.code)!.status === "cleared");
  ok("a line without a code is flagged and counted (rule on)", l2.refState === "none" && m.refRequired === true && m.noRefCount >= 1);
  const eNo = Number(db.prepare("INSERT INTO accounta_expenses (bill_date, vendor_name, description, amount_total, payment_status, payment_method, paid_date) VALUES ('2026-12-06','ร้านทดสอบ','ของ',900,'paid','transfer','2026-12-06')").run().lastInsertRowid);
  R.matchLine(l2.id, "expense", eNo, mgr);
  R.explainLine(m.lines.find((l) => l.credit === 10000)!.id, "ยอดยกมา", mgr);
  const closeErr = (note: string) => { try { R.closePeriod(bank, "2026-12", note, mgr); return ""; } catch (x) { return x instanceof R.ReconError ? x.code : String(x); } };
  ok("a month with a matched but code-less transfer cannot be closed without a note", closeErr("") === "ref_missing" && R.monthSummary(bank, "2026-12").closed === false);
  ok("with a note saying why, the month closes", closeErr("โอนเก่าก่อนใช้รหัส") === "" && R.monthSummary(bank, "2026-12").closed === true);
  R.reopenPeriod(bank, "2026-12");
  R.unmatchLine(l1.id);
  ok("undoing the match puts the code back to booked", T.refByCode(rf.code)!.status === "booked");
  ok("undoing the payment frees the code again", (() => { P.unpayPo(full, v); return T.refByCode(rf.code)!.status === "issued" && T.refByCode(rf.code)!.expenseId === null; })());

  // receiving and paying by transfer on receipt
  const c = mkPo("ง", 1000);
  P.receivePo(c, "ครบ", v);
  const base = { billDate: "2026-12-02", hasTaxInvoice: false, lines: [] as Array<{ lineNo: number; unitPrice: number; category?: string | null }> };
  ok("on receipt, paying by transfer without a code is refused", code(() => P.importToAccounta(c, { ...base, payment: { kind: "cod", accountId: bank, paidDate: "2026-12-02", method: "โอน" } }, v)).includes("รหัสอ้างอิงโอน"));
  const rc = P.issueTransferRef(c, 1000, "", v);
  const ic = P.importToAccounta(c, { ...base, payment: { kind: "cod", accountId: bank, paidDate: "2026-12-02", method: "โอน", refCode: rc.code } }, v);
  ok("with its code the bill is booked as paid and the code is booked", ic.expenseIds.length === 1 && T.refByCode(rc.code)!.status === "booked");
  const d2 = mkPo("จ", 500); P.receivePo(d2, "ครบ", v);
  ok("cash payment needs no code", code(() => P.importToAccounta(d2, { ...base, payment: { kind: "cod", accountId: null, paidDate: "2026-12-02", method: "เงินสด" } }, v)) === "");
  const e = mkPo("ฉ", 500); P.receivePo(e, "ครบ", v);
  ok("credit needs no code", code(() => P.importToAccounta(e, { ...base, payment: { kind: "credit", dueMode: "on_receipt" } }, v)) === "");
  void rb2;

  // rule off → nothing is required
  T.setRefRequired(false);
  const f = mkPo("ช", 700);
  ok("with the rule off, a payment without a code still works", code(() => P.payPo(f, { paidDate: "2026-12-01", accountId: bank }, v)) === "");
  void c1;

  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
