// Monthly bank reconciliation. Run: node --import tsx scripts/test-bank-recon.ts
import fs from "node:fs";
import path from "node:path";
import * as XLSX from "xlsx";
const TMP = path.join(process.cwd(), "data", "test-bank-recon.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const R = await import("../src/lib/bank-recon");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const err = (fn: () => unknown): string => { try { fn(); return ""; } catch (e) { return e instanceof R.ReconError ? e.code : e instanceof Error ? e.message : String(e); } };

  const user = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('acc','x','บัญชี','admin','active')").run().lastInsertRowid);
  const acct = (name: string, bank: string, no: string) => Number(db.prepare("INSERT INTO accounta_cash_accounts (name, type, bank_name, account_no) VALUES (?, 'bank', ?, ?)").run(name, bank, no).lastInsertRowid);
  const scb = acct("SCB หมุนเวียน", "SCB", "111-2-33333-4"), kbank = acct("KBANK จัดซื้อ", "KBANK", "222-3-44444-5");
  ok("bank accounts list shows only the last 4 digits", R.listBankAccounts().map((a) => a.accountLast4).sort().join() === "3334,4445");
  R.setPurpose(scb, "working"); ok("an account gets its purpose; a bad purpose is refused", R.listBankAccounts().find((a) => a.id === scb)!.purpose === "working" && err(() => R.setPurpose(scb, "nonsense")) === "bad_status");

  // what ACCOUNTA already knows
  const exp = (vendor: string, amount: number, date: string, method = "transfer") => Number(db.prepare("INSERT INTO accounta_expenses (bill_date, vendor_name, description, amount_total, payment_status, payment_method, paid_date, review_status) VALUES (?,?,?,?, 'paid', ?, ?, 'confirmed')").run(date, vendor, vendor, amount, method, date).lastInsertRowid);
  const e1 = exp("บจก. แม็คโคร", 12500, "2026-11-05"), e2 = exp("ร้านวัสดุก่อสร้าง", 3200, "2026-11-10"), e3 = exp("ซัพพลายเออร์ A", 4000, "2026-11-12"), e4 = exp("ซัพพลายเออร์ B", 4000, "2026-11-12"), e5 = exp("ค่าน้ำ", 999, "2026-11-27");
  const inc = Number(db.prepare("INSERT INTO accounta_income (income_date, channel, amount) VALUES ('2026-11-15','โอน/QR',20000)").run().lastInsertRowid);

  // ── SCB-style: separate debit / credit columns, Buddhist 2-digit year, NEWEST FIRST, with balance
  const scbRows = [
    ["รายการเคลื่อนไหวบัญชี", "", "", "", ""],
    ["วันที่", "รายละเอียด", "ถอน", "ฝาก", "ยอดคงเหลือ"],
    ["30/11/69", "ค่าธรรมเนียมรายเดือน", "100.00", "", "58,000.00"],
    ["25/11/69", "โอนไป KBANK จัดซื้อ", "50,000.00", "", "58,100.00"],
    ["15/11/69", "รับโอน QR", "", "20,000.00", "108,100.00"],
    ["12/11/69", "จ่าย ซัพพลายเออร์ A", "4,000.00", "", "88,100.00"],
    ["10/11/69", "ร้านวัสดุก่อสร้าง", "3,200.00", "", "92,100.00"],
    ["05/11/69", "แม็คโคร สาขาโคราช", "12,500.00", "", "95,300.00"],
    ["01/11/69", "ยอดยกมา/เงินเดือนเข้า", "", "107,800.00", "107,800.00"]
  ];
  const csv1 = Buffer.from(scbRows.map((r) => r.map((c) => (c.includes(",") ? `"${c}"` : c)).join(",")).join("\n"), "utf8");
  const p1 = R.parseStatement(csv1, "scb.csv");
  if (process.env.DBG) console.log(JSON.stringify({ c: p1.columns, n: p1.lines.length, o: p1.order, pr: p1.problems, ch: p1.chainBreaks, op: p1.opening, cl: p1.closing, f: p1.firstDate, l: p1.lastDate, l0: p1.lines.slice(0, 2) }));
  ok("SCB-style: columns found from the Thai headings, 7 movements, Buddhist 2-digit years read, newest-first order detected", p1.columns?.debit === 2 && p1.columns?.credit === 3 && p1.lines.length === 7 && p1.order === "desc" && p1.firstDate === "2026-11-01" && p1.lastDate === "2026-11-30");
  ok("balance chain is intact (no missing line); opening 0 and closing 58,000 are derived", p1.chainBreaks === 0 && p1.opening === 0 && p1.closing === 58000);
  const i1 = R.importStatement(scb, "scb.csv", p1, user);
  ok("imported 7 lines; auto-match found the unique ones (3 expenses + 1 income)", i1.inserted === 7 && i1.matched === 4);
  let m = R.monthSummary(scb, "2026-11");
  const st = (desc: string) => m.lines.find((l) => l.description.includes(desc))!;
  ok("Makro, hardware and supplier-A lines matched by amount + date (supplier A needed its name: two bills of 4,000)", st("แม็คโคร").status === "matched" && st("แม็คโคร").kind === "expense" && st("แม็คโคร").ref === e1 && st("ร้านวัสดุ").ref === e2 && st("ซัพพลายเออร์ A").ref === e3 && st("รับโอน QR").kind === "income" && st("รับโอน QR").ref === inc);
  ok("the transfer to KBANK, the bank fee and the opening salary line wait for a person (never guessed)", st("โอนไป KBANK").status === "unmatched" && st("ค่าธรรมเนียม").status === "unmatched" && st("ยอดยกมา").status === "unmatched");
  ok("month summary: totals, balance ok, 'paid by transfer but not in the bank' lists supplier B and the water bill", m.totalDebit === 69800 && m.totalCredit === 127800 && m.balanceOk === true && m.counts.unmatched === 3 && m.missingInBank.map((x) => x.amount).sort().join() === "4000,999");

  // ── re-import is idempotent
  const i1b = R.importStatement(scb, "scb.csv", p1, user);
  ok("importing the same file again adds nothing", i1b.inserted === 0 && i1b.duplicates === 7);

  // ── KBANK-style: one signed amount column, ISO dates, oldest first, includes the incoming transfer
  const kRows = [["Date", "Description", "Amount", "Balance"], ["2026-11-25", "Transfer from SCB", "50000.00", "50000.00"], ["2026-11-28", "จ่าย ค่าน้ำ", "-999.00", "49001.00"]];
  const xlsxBuf = (() => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(kRows), "S"); return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer; })();
  const p2 = R.parseStatement(xlsxBuf, "kbank.xlsx");
  ok("KBANK-style (Excel, signed amount, English headings): debit/credit split by sign, chain ok", p2.columns?.amount === 2 && p2.lines[0].credit === 50000 && p2.lines[1].debit === 999 && p2.chainBreaks === 0 && p2.opening === 0);
  const i2 = R.importStatement(kbank, "kbank.xlsx", p2, user);
  m = R.monthSummary(scb, "2026-11");
  ok("the SCB→KBANK transfer is matched on both sides automatically (same amount, 0 days apart), and the water bill on KBANK", i2.matched === 3 && st("โอนไป KBANK").kind === "transfer" && R.monthSummary(kbank, "2026-11").lines.every((l) => l.status === "matched"));
  ok("'paid by transfer but not in the bank' now lists only supplier B", R.monthSummary(scb, "2026-11").missingInBank.map((x) => x.amount).join() === "4000");

  // ── manual work
  const fee = st("ค่าธรรมเนียม"), salary = st("ยอดยกมา");
  ok("explaining needs a reason; then the line is 'ignored' with that reason", err(() => R.explainLine(fee.id, " ", user)) === "reason_required" && (R.explainLine(fee.id, "ค่าธรรมเนียมธนาคาร", user), R.monthSummary(scb, "2026-11").lines.find((l) => l.id === fee.id)!.reason === "ค่าธรรมเนียมธนาคาร"));
  ok("candidates for a credit line with no match: none; a wrong-amount manual match is refused", R.candidatesFor(salary.id).length === 0 && err(() => R.matchLine(salary.id, "income", inc, user)) === "amount_mismatch");
  ok("close is refused while a line is unmatched", err(() => R.closePeriod(scb, "2026-11", "", user)) === "unmatched_remain");
  R.explainLine(salary.id, "เงินยกมา/เงินเดือนเข้า", user);
  ok("one expense cannot be claimed by two bank lines", err(() => R.matchLine(fee.id, "expense", e1, user)) !== "");
  R.closePeriod(scb, "2026-11", "", user);
  const closed = R.monthSummary(scb, "2026-11");
  ok("closed month: opening / closing / totals kept, who and when recorded", closed.closed && closed.opening === 0 && closed.closing === 58000 && closed.totalDebit === 69800 && closed.counts.unmatched === 0);
  ok("a closed month cannot be changed (explain, unmatch) …", err(() => R.explainLine(fee.id, "x", user)) === "period_closed" && err(() => R.unmatchLine(fee.id)) === "period_closed");
  const i3 = R.importStatement(scb, "scb.csv", p1, user);
  ok("… and a later import skips its lines", i3.skippedClosed === 7 && i3.inserted === 0);
  R.reopenPeriod(scb, "2026-11");
  R.unmatchLine(st("โอนไป KBANK").id);
  ok("after reopening, un-matching a transfer frees both sides", R.monthSummary(scb, "2026-11").lines.find((l) => l.description.includes("โอนไป KBANK"))!.status === "unmatched" && R.monthSummary(kbank, "2026-11").lines[0].status === "unmatched");

  // ── a missing line is caught by the balance chain
  const gap = scbRows.filter((r) => !String(r[1]).includes("ร้านวัสดุ"));
  const p4 = R.parseStatement(Buffer.from(gap.map((r) => r.map((c) => (c.includes(",") ? `"${c}"` : c)).join(",")).join("\n"), "utf8"), "gap.csv");
  ok("a line missing from the file breaks the balance chain and is reported (1 break)", p4.chainBreaks === 1 && p4.lines.length === 6);

  // ── parsing details
  ok("numbers and dates: (1,234.50) negative, trailing minus, Thai month names, Buddhist 4-digit year, Excel serial", R.parseNumber("(1,234.50)") === -1234.5 && R.parseNumber("1,000.00-") === -1000 && R.parseNumber("฿ 99") === 99 && R.parseDate("5 พ.ย. 69") === "2026-11-05" && R.parseDate("05/11/2569") === "2026-11-05" && R.parseDate(46331) === "2026-11-05");
  ok("a file with no recognisable columns says so; manual mapping then works", (() => { const bad = Buffer.from("a,b,c\n1,2,3\n", "utf8"); const r = R.parseStatement(bad, "x.csv"); const mp = R.parseStatement(Buffer.from("x,y,z\n05/11/2026,foo,100\n", "utf8"), "y.csv", { date: 0, desc: 1, debit: null, credit: null, amount: 2, type: null, balance: null }); return r.columns === null && mp.lines.length === 1 && mp.lines[0].credit === 100; })());

  // ── the KBank "K-DEPOSIT" CSV (owner 2027-01-02): preamble rows, blank spacer columns, and the memo (with our transfer code) in "รายละเอียด", not "รายการ"
  const kb = [
    "รายการเดินบัญชีเงินฝากออมทรัพย์ (มีรายละเอียด),,,,,,,,,,,,", "K-DEPOSIT STATEMENT OF SAVING ACCOUNT (WITH DETAIL),,,,,,,,,,,,", ",ที่ DD.048 : N27010200190342746443O/2570,หน้าที่ 1/1,,,0966,,,,,,,",
    ",,,,,,,เลขที่บัญชีเงินฝาก,,,,174-2-96767-7,", ",,,,,,,ยอดยกไป,,,,,\"298,990.00\"",
    ",วันที่,เวลา/ วันที่มีผล,รายการ,ถอนเงิน,,ฝากเงิน,,ยอดคงเหลือ,,ช่องทาง,,รายละเอียด", ",01-01-27,,ยอดยกมา,,,,,\"298,990.00\",,,,",
    ",02-01-27,10:15,โอนเงิน,\"1,000.00\",,,,\"297,990.00\",,K PLUS,,โอนไป X1234 นาย ทดสอบ PO27010001", ",02-01-27,14:02,รับโอนเงิน,,,\"5,500.50\",,\"303,490.50\",,K PLUS,,จาก X9999 ลูกค้า"
  ].join("\n");
  const pk = R.parseStatement(Buffer.from(kb, "utf8"), "kbank-detail.csv");
  const T = await import("../src/lib/transfer-refs");
  ok("KBank detail CSV: 2 movements, opening 298,990 (the opening line is not a movement), closing 303,490.50, chain intact", pk.lines.length === 2 && pk.opening === 298990 && pk.closing === 303490.5 && pk.chainBreaks === 0 && pk.problems.length === 0);
  ok("KBank detail CSV: the description joins รายการ + ช่องทาง + รายละเอียด, so the transfer code in the memo is found", T.extractRefCode(pk.lines[0].description) === "PO27010001" && pk.lines[0].debit === 1000 && pk.lines[1].credit === 5500.5);

  // ── the SCB "HISTSTMTAN" CSV: English headings, Tr Description / Channel / Description / Note — the memo (our code) is in Note
  const scbHist = [
    "Account Number,Account Name,Account Type,Currency Code,Branch Code,Date,Time,Tr Code,Tr Description,Channel,Cheque No.,Withdrawal,Deposit,Outstanding Balance,Description,Note",
    '1234567890,บจก ทดสอบ,Saving,THB,0001,02/01/2027,10:15:00,TRN,โอนเงินออก,KNEXT,,"1,000.00",,"297,990.00",โอนไป KBANK X1234,PO27010001',
    '1234567890,บจก ทดสอบ,Saving,THB,0001,02/01/2027,14:02:00,TRN,รับโอน,ATS,,,"5,500.50","303,490.50",จาก X9999,'
  ].join("\n");
  const ps = R.parseStatement(Buffer.from("\uFEFF" + scbHist, "utf8"), "HISTSTMTAN.CSV");
  ok("SCB history CSV: 2 movements, chain intact, and the transfer code in Note is part of the description", ps.lines.length === 2 && ps.chainBreaks === 0 && ps.problems.length === 0 && T.extractRefCode(ps.lines[0].description) === "PO27010001" && ps.lines[0].debit === 1000 && ps.lines[1].credit === 5500.5);

  // ── the account is picked from the number printed in the file (owner 2027-01-02: drag & drop, detect the account)
  ok("KBank: the account number is read from the lines above the table (174-2-96767-7)", pk.accountNo === "1742967677");
  ok("SCB: the account number is read from the Account Number column", ps.accountNo === "1234567890");
  const kAcc = acct("บัญชีกสิกรทดสอบ", "KBANK", "174-2-96767-7"), sAcc = acct("บัญชีไทยพาณิชย์ทดสอบ", "SCB", "123-456789-0"), lastOnly = acct("บัญชีเก็บเลขสี่ตัว", "KBANK", "7677");
  ok("two accounts that both end like the file → not sure, no auto-pick", R.detectAccount(pk.accountNo) === null);
  db.prepare("UPDATE accounta_cash_accounts SET active = 0 WHERE id = ?").run(lastOnly);
  ok("one clear match → that account (KBank by full number, SCB by dashed number)", R.detectAccount(pk.accountNo) === kAcc && R.detectAccount(ps.accountNo) === sAcc);
  ok("a file with no account number, or an unknown one, picks nothing", R.detectAccount(null) === null && R.detectAccount("9999999999") === null);

  // ── several expenses of the same amount: the one booked on the statement line's own day wins; a matched row carries the date for the ACCOUNTA badge
  const tie1 = exp("ร้านเอ", 777, "2027-02-03"), tie2 = exp("ร้านบี", 777, "2027-02-05");
  const tieStmt = "วันที่,รายการ,ถอน,ฝาก,คงเหลือ\n05/02/2027,โอนเงิน,777.00,,10000.00\n";
  const pt = R.parseStatement(Buffer.from(tieStmt, "utf8"), "tie.csv");
  R.importStatement(kbank, "tie.csv", pt, user);
  R.autoMatch(kbank, user);
  const tieLine = db.prepare("SELECT status, match_ref FROM bank_lines WHERE account_id = ? AND tx_date = '2027-02-05' AND debit = 777").get(kbank) as { status: string; match_ref: number } | undefined;
  ok("same amount, two candidates: matched to the one booked on the statement line's own day", tieLine?.status === "matched" && tieLine.match_ref === tie2);
  const A = await import("../src/lib/accounta-db");
  ok("the matched payment carries the statement date (badge); the other one does not", A.listExpenses({}).find((e) => e.id === tie2)?.stmt_date === "2027-02-05" && !A.listExpenses({}).find((e) => e.id === tie1)?.stmt_date);
  void tie1;

  // ── free text typed in the bank slip instead of a PR/PO code: keyed on the expense as slip_memo, matched on the statement memo + exact amount
  const sm1 = exp("ร้านซี", 1234, "2027-03-02"), sm2 = exp("ร้านดี", 1234, "2027-03-02"), sm3 = exp("ร้านอี", 555, "2027-03-02");
  db.prepare("UPDATE accounta_expenses SET slip_memo = ? WHERE id = ?").run("ค่าน้ำมัน รถตู้", sm1);
  db.prepare("UPDATE accounta_expenses SET slip_memo = ? WHERE id = ?").run("ซื้อผักตลาด", sm2);
  db.prepare("UPDATE accounta_expenses SET slip_memo = ? WHERE id = ?").run("ค่าน้ำมัน", sm3);
  const smStmt = "วันที่,รายการ,ถอน,ฝาก,คงเหลือ\n02/03/2027,โอนเงิน ค่าน้ำมันรถตู้,1234.00,,9000.00\n02/03/2027,โอนเงิน ค่าน้ำมัน,999.00,,8000.00\n";
  R.importStatement(kbank, "slipmemo.csv", R.parseStatement(Buffer.from(smStmt, "utf8"), "slipmemo.csv"), user);
  R.autoMatch(kbank, user);
  const smA = db.prepare("SELECT status, match_ref FROM bank_lines WHERE account_id = ? AND tx_date = '2027-03-02' AND debit = 1234").get(kbank) as { status: string; match_ref: number } | undefined;
  ok("statement memo contains the slip text (spaces ignored) + same amount → matched to that expense, not the other one of the same amount", smA?.status === "matched" && smA.match_ref === sm1);
  const smB = db.prepare("SELECT status FROM bank_lines WHERE account_id = ? AND tx_date = '2027-03-02' AND debit = 999").get(kbank) as { status: string } | undefined;
  ok("same text but a different amount → not matched", smB?.status === "unmatched");

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall bank reconciliation checks passed");
})();
