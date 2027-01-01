// Petty-cash top-up by request: request → manager approves (PC code) → transfer booked → cash movement → matched to the statement. Run: node --import tsx scripts/test-petty-topup.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-petty-topup.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const P = await import("../src/lib/petty-cash");
  const T = await import("../src/lib/petty-topup");
  const R = await import("../src/lib/bank-recon");
  const X = await import("../src/lib/transfer-refs");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const err = (fn: () => unknown) => { try { fn(); return ""; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
  const b = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('nama','NAMA')").run().lastInsertRowid);
  const holder = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('h','x','ผู้ถือ','admin','active')").run().lastInsertRowid);
  const mgr = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('m','x','ผู้จัดการ','admin','active')").run().lastInsertRowid);
  const bank = Number(db.prepare("INSERT INTO accounta_cash_accounts (name, type) VALUES ('KBank', 'bank')").run().lastInsertRowid);
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  P.saveFund(b, { holderUserId: holder, limitAmount: 3000, itemCap: 500, active: true }, mgr);
  const fund = P.getFund(b)!;

  ok("the limit caps a request (3000 max from empty)", err(() => T.requestTopup(b, 3500, "", holder)) === "over_limit");
  const id = T.requestTopup(b, 2000, "เติมต้นเดือน", holder);
  ok("a request waits for approval and reduces what can still be asked (1000 left)", T.listTopups(fund.id)[0].status === "requested" && T.roomForRequest(fund.id, 3000) === 1000);
  ok("a second request beyond the room is refused", err(() => T.requestTopup(b, 1500, "", holder)) === "over_limit");
  ok("the requester cannot approve their own request", err(() => T.approveTopup(b, id, holder)) === "same_person");
  const code = T.approveTopup(b, id, mgr);
  ok("approval issues a PC code for the amount", /^PC-\d{4}-\d{4}$/.test(code) && X.refByCode(code)!.amount === 2000 && X.refByCode(code)!.status === "issued" && X.refByCode(code)!.prId === null);
  ok("nothing is in the box before the transfer is booked", P.fundBalance(fund.id) === 0);
  ok("booking needs a bank account and a real date", err(() => T.bookTopup(b, id, { transferDate: "2999-01-01", bankAccountId: bank }, holder)) === "bad_date" && err(() => T.bookTopup(b, id, { transferDate: today, bankAccountId: 9999 }, holder)) === "bad_account");

  // the bank statement already has the money-out line carrying the code
  const csv = Buffer.from(["วันที่,รายละเอียด,ถอน,ฝาก,ยอดคงเหลือ", `${today},โอนไป เงินสดย่อย ${code},"2,000.00",,"8,000.00"`, `${today},ยอดยกมา,,"10,000.00","10,000.00"`].join("\n"), "utf8");
  R.importStatement(bank, "k.csv", R.parseStatement(csv, "k.csv"), mgr);
  T.bookTopup(b, id, { transferDate: today, bankAccountId: bank }, holder);
  const t = T.listTopups(fund.id)[0];
  ok("booked: the box holds 2000 and the cash account follows", t.status === "booked" && P.fundBalance(fund.id) === 2000 && (db.prepare("SELECT balance FROM accounta_cash_accounts WHERE id = ?").get(fund.cashAccountId) as { balance: number }).balance === 2000);
  ok("a cash movement bank → petty cash is booked, no income/expense", (db.prepare("SELECT COUNT(*) n FROM cash_movements WHERE kind = 'petty_topup' AND amount = 2000").get() as { n: number }).n === 1 && (db.prepare("SELECT COUNT(*) n FROM accounta_expenses").get() as { n: number }).n === 0);
  ok("the statement line carrying the code is matched at once; the code is cleared", t.bankLineId != null && X.refByCode(code)!.status === "cleared");
  ok("a booked top-up cannot be booked again", err(() => T.bookTopup(b, id, { transferDate: today, bankAccountId: bank }, holder)) === "bad_status");
  R.unmatchLine(t.bankLineId!);
  ok("undoing the statement match frees the top-up again", T.listTopups(fund.id)[0].bankLineId === null && X.refByCode(code)!.status === "booked");
  ok("auto-match finds it again by the code", R.autoMatch(bank, mgr) >= 1 && T.listTopups(fund.id)[0].bankLineId != null);

  // reject / cancel / withdraw
  const id2 = T.requestTopup(b, 500, "", holder);
  ok("a rejection needs a reason", err(() => T.rejectTopup(b, id2, "x", mgr)) === "need_reason" && (T.rejectTopup(b, id2, "ยังไม่จำเป็น", mgr), T.listTopups(fund.id)[0].status === "rejected"));
  const id3 = T.requestTopup(b, 500, "", holder);
  ok("only the requester can cancel", err(() => T.cancelTopup(b, id3, mgr)) === "forbidden" && (T.cancelTopup(b, id3, holder), T.listTopups(fund.id)[0].status === "cancelled"));
  const id4 = T.requestTopup(b, 500, "", holder); const code4 = T.approveTopup(b, id4, mgr);
  T.withdrawApproval(b, id4, "ขอผิดยอด", mgr);
  ok("withdrawing an approval voids its code and reopens the request", X.refByCode(code4)!.status === "void" && T.listTopups(fund.id)[0].status === "requested");

  // the switch: direct typing of a top-up is blocked
  ok("without the switch a direct top-up still works", (P.topUp(b, { amount: 100, date: today, note: null }, holder), P.fundBalance(fund.id) === 2100));
  X.setRefRequired(true);
  ok("with transfer codes required, a direct top-up is refused", err(() => P.topUp(b, { amount: 100, date: today, note: null }, holder)) === "use_request" && T.directTopupBlocked());
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
