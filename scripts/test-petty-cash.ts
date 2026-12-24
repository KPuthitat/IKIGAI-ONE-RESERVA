// เงินสดย่อย (owner 2026-12-24): fund limits, spend/top-up rules, ledger posting, void.
// Run: node --import tsx scripts/test-petty-cash.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-petty-cash.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const P = await import("../src/lib/petty-cash");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const throwsCode = (f: () => unknown) => { try { f(); return ""; } catch (e) { return e instanceof P.PettyError ? e.code : "other"; } };

  const b = Number(db.prepare("INSERT INTO branches (slug,name) VALUES ('nama','NAMA')").run().lastInsertRowid);
  const mk = (u: string) => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES (?,?,?,'staff','active')").run(u, "x", u).lastInsertRowid);
  const holder = mk("holder"), admin = mk("adm");

  ok("no fund yet → spend refused", throwsCode(() => P.spend(b, { amount: 10, date: "2026-12-24", description: "x", vendorName: null, category: null }, admin)) === "no_fund");
  ok("cap over limit refused", throwsCode(() => P.saveFund(b, { holderUserId: holder, limitAmount: 1000, itemCap: 2000, active: true }, admin)) === "cap_over_limit");
  const f = P.saveFund(b, { holderUserId: holder, limitAmount: 5000, itemCap: 1000, active: true }, admin);
  ok("fund saved with a cash account", f.cashAccountId != null && f.limitAmount === 5000);
  ok("empty box: spend refused", throwsCode(() => P.spend(b, { amount: 100, date: "2026-12-24", description: "x", vendorName: null, category: null }, holder)) === "over_balance");

  P.topUp(b, { amount: 5000, date: "2026-12-24", note: null }, admin);
  ok("top-up to the limit → balance 5000", P.fundBalance(f.id) === 5000);
  ok("top-up above the limit refused", throwsCode(() => P.topUp(b, { amount: 1, date: "2026-12-24", note: null }, admin)) === "over_limit");
  ok("spend above item cap refused", throwsCode(() => P.spend(b, { amount: 1500, date: "2026-12-24", description: "x", vendorName: null, category: null }, holder)) === "over_cap");

  const e1 = P.spend(b, { amount: 350, date: "2026-12-24", description: "ค่าน้ำแข็ง", vendorName: "ร้านน้ำแข็ง", category: "วัตถุดิบ" }, holder);
  ok("balance 4650 after spend", P.fundBalance(f.id) === 4650);
  const ex = db.prepare("SELECT * FROM accounta_expenses WHERE description = 'ค่าน้ำแข็ง'").get() as { amount_total: number; payment_status: string; payment_method: string; branch_id: number } | undefined;
  ok("a paid expense was posted to ACCOUNTA with the fund's cash account", !!ex && ex.amount_total === 350 && ex.payment_status === "paid" && ex.payment_method === "เงินสดย่อย" && ex.branch_id === b);
  const acc = db.prepare("SELECT balance FROM accounta_cash_accounts WHERE id = ?").get(f.cashAccountId) as { balance: number };
  ok("cash account balance follows the box", acc.balance === 4650);
  const list = P.listEntries(f.id);
  ok("entry carries the จ่ายแล้ว stamp (who paid)", list.some((x) => x.id === e1 && x.paidByName === "holder" && !x.voided));

  ok("void needs a reason", throwsCode(() => P.voidEntry(b, e1, "a", admin)) === "need_reason");
  P.voidEntry(b, e1, "คีย์ผิด", admin);
  ok("void returns the money to the box", P.fundBalance(f.id) === 5000);
  ok("void removes the posted expense", !db.prepare("SELECT 1 FROM accounta_expenses WHERE description = 'ค่าน้ำแข็ง'").get());
  ok("void twice refused", throwsCode(() => P.voidEntry(b, e1, "อีกครั้ง", admin)) === "already_void");

  const e2 = P.spend(b, { amount: 900, date: "2026-12-24", description: "ของใช้", vendorName: null, category: null }, holder);
  const topId = P.listEntries(f.id).find((x) => x.kind === "topup")!.id;
  ok("voiding a top-up that would leave the box negative is refused", throwsCode(() => P.voidEntry(b, topId, "ผิด", admin)) === "would_negative" && P.fundBalance(f.id) === 4100);
  void e2;

  P.saveFund(b, { holderUserId: holder, limitAmount: 5000, itemCap: 1000, active: false }, admin);
  ok("inactive fund refuses spending", throwsCode(() => P.spend(b, { amount: 10, date: "2026-12-24", description: "x", vendorName: null, category: null }, holder)) === "no_fund");

  cleanup();
  if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
  console.log("\nall passed");
})();
