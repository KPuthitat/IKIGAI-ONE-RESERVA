// Drawer cash deposits: declare → confirm (second person) → cash movement → matched to the bank statement. Run: node --import tsx scripts/test-cash-deposits.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-cash-deposits.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const C = await import("../src/lib/cash-deposits");
  const R = await import("../src/lib/bank-recon");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const err = (fn: () => unknown) => { try { fn(); return ""; } catch (e) { return e instanceof C.DepositError ? e.code : String(e); } };
  const b = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('nama','NAMA')").run().lastInsertRowid);
  const staff = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('staff','x','พนักงาน','staff','active')").run().lastInsertRowid);
  const mgr = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('mgr','x','ผู้จัดการ','admin','active')").run().lastInsertRowid);
  const bank = Number(db.prepare("INSERT INTO accounta_cash_accounts (name, type) VALUES ('KBank', 'bank')").run().lastInsertRowid);
  db.prepare("DELETE FROM accounta_income_channels WHERE branch_id = ?").run(b);
  db.prepare("INSERT INTO accounta_income_channels (branch_id, name, sort_order, active, show_on_close, is_credit) VALUES (?, 'เงินสด', 1, 1, 1, 0)").run(b);
  db.prepare("INSERT INTO accounta_income_channels (branch_id, name, sort_order, active, show_on_close, is_credit) VALUES (?, 'QR / พร้อมเพย์', 2, 1, 1, 0)").run(b);
  const day = (n: number) => new Date(Date.now() + 7 * 3600_000 - n * 86400_000).toISOString().slice(0, 10);
  const inc = (d: string, ch: string, amt: number) => db.prepare("INSERT INTO accounta_income (branch_id, income_date, channel, amount) VALUES (?,?,?,?)").run(b, d, ch, amt);

  ok("a branch is off until the owner enables it", err(() => C.declareDeposit(b, { coversThrough: day(0), amount: 100, slipRef: "A123" }, staff)) === "not_enabled" && C.position(b).undeposited === 0);
  inc(day(6), "เงินสด", 9999);   // before tracking starts: never counted
  C.saveSettings(b, { enabled: true, maxAmount: 5000, maxDays: 2, bankAccountId: bank, trackingStart: day(4) }, mgr);
  inc(day(3), "เงินสด", 2000); inc(day(3), "QR / พร้อมเพย์", 7777); inc(day(2), "เงินสด", 1500); inc(day(1), "เงินสด", 2500);
  let p = C.position(b);
  ok("only cash-channel sales since the tracking start count (QR and older days are not)", p.undeposited === 6000 && p.oldestDay === day(3) && p.daysHeld === 3);
  ok("over the limit and over the days → two warnings", p.warnings.length === 2);

  ok("the slip reference is required", err(() => C.declareDeposit(b, { coversThrough: day(2), amount: 3500, slipRef: "" }, staff)) === "slip_required");
  ok("a different amount needs a reason", err(() => C.declareDeposit(b, { coversThrough: day(2), amount: 3000, slipRef: "A123" }, staff)) === "diff_reason_required");
  ok("a day before the tracking start is refused", err(() => C.declareDeposit(b, { coversThrough: day(5), amount: 100, slipRef: "A123" }, staff)) === "bad_date");
  const id1 = C.declareDeposit(b, { coversThrough: day(2), amount: 3500, slipRef: "A123" }, staff);
  const d1 = C.getDeposit(id1)!;
  ok("declared: expected = the cash sales it covers (2000 + 1500), status declared", d1.status === "declared" && d1.expected === 3500);
  p = C.position(b);
  ok("the covered days leave the drawer position; the rest stays", p.undeposited === 2500 && p.oldestDay === day(1) && p.inFlight === 3500);
  ok("the same days cannot be declared twice", err(() => C.declareDeposit(b, { coversThrough: day(2), amount: 100, slipRef: "A124" }, staff)) === "bad_date");

  ok("the declarer cannot confirm their own deposit", err(() => C.confirmDeposit(id1, { depositDate: day(1) }, staff)) === "same_person");
  ok("the deposit date cannot be before the covered day or in the future", err(() => C.confirmDeposit(id1, { depositDate: day(3) }, mgr)) === "bad_date" && err(() => C.confirmDeposit(id1, { depositDate: "2999-01-01" }, mgr)) === "bad_date");
  ok("a slip amount different from the declared one needs a reason", err(() => C.confirmDeposit(id1, { depositDate: day(1), amount: 3400 }, mgr)) === "reason_required");

  // the statement already has the money-in line
  const csv = Buffer.from(["วันที่,รายละเอียด,ถอน,ฝาก,ยอดคงเหลือ", `${day(1)},ฝากเงินสด,,"3,500.00","13,500.00"`, `${day(5)},ยอดยกมา,,"10,000.00","10,000.00"`].join("\n"), "utf8");
  R.importStatement(bank, "k.csv", R.parseStatement(csv, "k.csv"), mgr);
  const conf = C.confirmDeposit(id1, { depositDate: day(1) }, mgr);
  ok("confirming books a cash movement drawer → bank (no income/expense is created)", conf.movementId > 0 && C.listMovements(b).length === 1 && C.listMovements(b)[0].amount === 3500
    && (db.prepare("SELECT COUNT(*) n FROM accounta_expenses").get() as { n: number }).n === 0 && (db.prepare("SELECT COUNT(*) n FROM accounta_income WHERE branch_id = ?").get(b) as { n: number }).n === 5);
  ok("…and the money-in line of the statement is matched to the deposit at once", conf.matchedLineId != null && C.getDeposit(id1)!.bankLineId === conf.matchedLineId && (db.prepare("SELECT reason FROM bank_lines WHERE id = ?").get(conf.matchedLineId) as { reason: string }).reason.includes(`#${id1}`));
  R.unmatchLine(conf.matchedLineId!);
  ok("undoing the statement match frees the deposit", C.getDeposit(id1)!.bankLineId === null);
  ok("the statement's auto-match finds it again (same amount, within 3 days)", R.autoMatch(bank, mgr) >= 1 && C.getDeposit(id1)!.bankLineId != null);

  // a later deposit: declared, rejected with a reason, cancelled by its declarer
  const id2 = C.declareDeposit(b, { coversThrough: day(1), amount: 2000, slipRef: "B-01", diffReason: "เก็บไว้ทอนเป็นเงินตั้งต้น" }, staff);
  ok("a rejected deposit needs a reason, and then leaves the days free again", err(() => C.rejectDeposit(id2, "x", mgr)) === "reason_required" && (C.rejectDeposit(id2, "สลิปไม่ชัด ถ่ายใหม่", mgr), C.getDeposit(id2)!.status === "rejected") && C.position(b).undeposited === 2500);
  const id3 = C.declareDeposit(b, { coversThrough: day(1), amount: 2500, slipRef: "B-02" }, staff);
  ok("only the declarer can cancel", err(() => C.cancelDeposit(id3, mgr)) === "forbidden" && (C.cancelDeposit(id3, staff), C.getDeposit(id3)!.status === "cancelled"));
  ok("a deposit that is not declared any more cannot be confirmed", err(() => C.confirmDeposit(id3, { depositDate: day(0) }, mgr)) === "bad_status");
  ok("the system owner may confirm their own declaration", (() => { const id4 = C.declareDeposit(b, { coversThrough: day(0), amount: 2500, slipRef: "B-03", diffReason: "ยังไม่มียอดขายวันนี้" }, mgr); return C.confirmDeposit(id4, { depositDate: day(0) }, mgr, true).movementId > 0; })());

  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
