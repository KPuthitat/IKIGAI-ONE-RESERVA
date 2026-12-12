// Live sales while the shift is open (owner 2026-12-12). Run: node --import tsx scripts/test-live-sales.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-live-sales.db");
for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } }
fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const L = await import("../src/lib/live-sales");
  const A = await import("../src/lib/accounta-db");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('c')").run().lastInsertRowid);
  const br = Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('nama','NAMA',?)").run(co).lastInsertRowid);
  const uid = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('a','x','A','admin','active')").run().lastInsertRowid);
  for (const n of ["เงินสด", "Grab delivery", "Lineman delivery", "บัตรเครดิต MasterCard", "QR / พร้อมเพย์", "บัตรเครดิต VISA"]) A.createIncomeChannel({ name: n, branchId: br, showOnClose: true });
  const today = L.bkkToday();
  const feedme = [{ channel: "cash", amount: 1891 }, { channel: "GRAB FOOD", amount: 1810 }, { channel: "LINEMAN", amount: 570 }, { channel: "MasterCard Credit card", amount: 1056 }, { channel: "PromptPay", amount: 11262 }, { channel: "VISA Credit card", amount: 9075 }];
  const r = L.saveLiveSales(br, uid, { date: today, channels: feedme, draftNett: 500, billCount: 23 });
  ok("the FeedMe summary is saved: bill nett 25,664 + draft 500 = 26,164", r.ok && r.billNett === 25664 && r.total === 26164 && r.rows === 7);
  ok("FeedMe's payment names are mapped to the ledger's channels", r.ok && r.renamed.length === 6 && (db.prepare("SELECT COUNT(*) n FROM accounta_income WHERE branch_id = ? AND source = 'live_sales' AND channel IN ('เงินสด','Grab delivery','Lineman delivery','บัตรเครดิต MasterCard','QR / พร้อมเพย์','บัตรเครดิต VISA')").get(br) as { n: number }).n === 6);
  ok("the live rows count as the day's sales (forecasts / quota / 100% rule see them)", A.salesRevenueInRange({ branchId: br, start: today, end: today }) === 26164);
  ok("the draft bills are sales but not a receivable", (db.prepare("SELECT COALESCE(SUM(is_outstanding),0) s FROM accounta_income WHERE branch_id = ? AND source = 'live_sales'").get(br) as { s: number }).s === 0 && L.liveSalesOf(br, today)?.draftNett === 500 && L.liveSalesOf(br, today)?.billCount === 23);
  const r2 = L.saveLiveSales(br, uid, { date: today, channels: [{ channel: "cash", amount: 2000 }, { channel: "PromptPay", amount: 12000 }] });
  ok("the next hourly push REPLACES the previous one (no double count)", r2.ok && A.salesRevenueInRange({ branchId: br, start: today, end: today }) === 14000 && (db.prepare("SELECT COUNT(*) n FROM accounta_income WHERE branch_id = ? AND source = 'live_sales'").get(br) as { n: number }).n === 2);
  ok("tomorrow, a bad date, too old, nothing to save are refused", (() => { const t = new Date(Date.now() + 7 * 3600_000 + 86400_000).toISOString().slice(0, 10); return (L.saveLiveSales(br, uid, { date: t, channels: feedme }) as { error?: string }).error === "future" && (L.saveLiveSales(br, uid, { date: "2026-02-30", channels: feedme }) as { error?: string }).error === "bad_date" && (L.saveLiveSales(br, uid, { date: "2020-01-01", channels: feedme }) as { error?: string }).error === "too_old" && (L.saveLiveSales(br, uid, { date: today, channels: [] }) as { error?: string }).error === "nothing"; })());
  ok("a negative amount is refused", (L.saveLiveSales(br, uid, { date: today, channels: [{ channel: "cash", amount: -5 }] }) as { error?: string }).error === "bad_amount");
  A.replaceShiftCloseIncome(br, today, uid, [{ channel: "เงินสด", amount: 3000 }, { channel: "QR / พร้อมเพย์", amount: 13000 }]);
  ok("the staff's shift close REPLACES the live figures of the day", (db.prepare("SELECT COUNT(*) n FROM accounta_income WHERE branch_id = ? AND source = 'live_sales'").get(br) as { n: number }).n === 0 && L.liveSalesOf(br, today) === null && A.salesRevenueInRange({ branchId: br, start: today, end: today }) === 16000);
  ok("after the close, live pushes are refused (the close is final)", (L.saveLiveSales(br, uid, { date: today, channels: feedme }) as { error?: string }).error === "closed");
  const y = new Date(Date.now() + 7 * 3600_000 - 86400_000).toISOString().slice(0, 10);
  L.saveLiveSales(br, uid, { date: y, channels: [{ channel: "cash", amount: 100 }] });
  L.clearLiveSales(br, y);
  ok("clearing removes a day's live rows", (db.prepare("SELECT COUNT(*) n FROM accounta_income WHERE branch_id = ? AND income_date = ?").get(br, y) as { n: number }).n === 0);
  for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } }
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log("all passed");
})();
