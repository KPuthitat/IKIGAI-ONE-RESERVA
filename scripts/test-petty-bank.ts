// Petty cash through KBiz: form → PT code → paid expense tied to the code → statement auto-match; the cash box is switched off. Run: node --import tsx scripts/test-petty-bank.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-petty-bank.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const P = await import("../src/lib/petty-cash");
  const K = await import("../src/lib/petty-bank");
  const S = await import("../src/lib/account-sweep");
  const T = await import("../src/lib/petty-topup");
  const R = await import("../src/lib/bank-recon");
  const X = await import("../src/lib/transfer-refs");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const err = (fn: () => unknown) => { try { fn(); return ""; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
  const b = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('nama','NAMA')").run().lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('h','x','ผู้ถือ','admin','active')").run().lastInsertRowid);
  const kb = Number(db.prepare("INSERT INTO accounta_cash_accounts (name, type) VALUES ('KBank','bank')").run().lastInsertRowid);
  const scb = Number(db.prepare("INSERT INTO accounta_cash_accounts (name, type) VALUES ('SCB','bank')").run().lastInsertRowid);
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  P.saveFund(b, { holderUserId: u, limitAmount: 10000, itemCap: 500, active: true }, u);

  ok("without a collection account the box mode stays", !K.kbizMode() && err(() => K.payViaKbiz(b, { amount: 100, date: today, description: "x", vendorName: null, category: null }, u)) === "no_kbiz");
  S.saveRule({ accountId: kb, role: "collection", floor: 10000, tolerance: 500, targetAccountId: scb }, u);
  ok("KBiz mode is on once the collection account is set", K.kbizMode() && K.kbizAccount()!.name === "KBank");
  ok("the cash box is switched off: spending, top-up and requests are refused", err(() => P.spend(b, { amount: 100, date: today, description: "x", vendorName: null, category: null }, u)) === "use_kbiz"
    && err(() => P.topUp(b, { amount: 100, date: today, note: null }, u)) === "use_kbiz" && err(() => T.requestTopup(b, 100, "", u)) === "use_kbiz");
  ok("over the per-item cap is refused", err(() => K.payViaKbiz(b, { amount: 600, date: today, description: "ของ", vendorName: null, category: null }, u)) === "over_cap");
  ok("a future date is refused", err(() => K.payViaKbiz(b, { amount: 100, date: "2999-01-01", description: "ของ", vendorName: null, category: null }, u)) === "bad_date");

  const code = K.payViaKbiz(b, { amount: 250, date: today, description: "ซื้อกระดาษทิชชู่", vendorName: "ร้านค้า", category: null }, u);
  const ref = X.refByCode(code)!;
  const exp = db.prepare("SELECT payment_status, payment_method, cash_account_id, amount_total FROM accounta_expenses WHERE id = ?").get(ref.expenseId) as { payment_status: string; payment_method: string; cash_account_id: number; amount_total: number };
  ok("a PT code is issued and tied to a paid transfer expense from KBank", /^PT-\d{4}-\d{4}$/.test(code) && ref.status === "booked" && exp.payment_status === "paid" && exp.payment_method === "transfer" && exp.cash_account_id === kb && exp.amount_total === 250);
  ok("it shows in the list as waiting for the statement", K.listKbizPayments(b)[0].code === code && !K.listKbizPayments(b)[0].matched);

  const csv = Buffer.from(["วันที่,รายละเอียด,ถอน,ฝาก,ยอดคงเหลือ", `${today},โอนเงิน ${code},250.00,,"9,750.00"`].join("\n"), "utf8");
  R.importStatement(kb, "k.csv", R.parseStatement(csv, "k.csv"), u);
  const line = db.prepare("SELECT status, match_kind, match_ref FROM bank_lines WHERE account_id = ?").get(kb) as { status: string; match_kind: string; match_ref: number };
  ok("importing the statement matches the line by the code (auto) and clears the code", line.status === "matched" && line.match_kind === "expense" && line.match_ref === ref.expenseId && X.refByCode(code)!.status === "cleared" && K.listKbizPayments(b)[0].matched);
  ok("a matched payment cannot be cancelled", err(() => K.voidKbizPayment(b, K.listKbizPayments(b)[0].id, "ยกเลิกทดสอบ", u)) === "already_matched");

  const code2 = K.payViaKbiz(b, { amount: 100, date: today, description: "ค่าน้ำแข็ง", vendorName: null, category: null }, u);
  const id2 = K.listKbizPayments(b)[0].id;
  ok("a reason of at least 5 characters is needed to cancel", err(() => K.voidKbizPayment(b, id2, "ผิด", u)) === "need_reason");
  K.voidKbizPayment(b, id2, "คีย์ยอดผิด", u);
  ok("cancelling removes the expense and voids the code", X.refByCode(code2)!.status === "void" && K.listKbizPayments(b)[0].voided && (db.prepare("SELECT COUNT(*) n FROM accounta_expenses").get() as { n: number }).n === 1);
  const kpi = R.refKpi(today.slice(0, 7));
  ok("KPI counts the coded line: 1 of 1 = 100%", kpi.total === 1 && kpi.withCode === 1 && kpi.pct === 100 && kpi.meets === true);
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
