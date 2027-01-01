// Daily sweep of the collection account (floor + tolerance). Run: node --import tsx scripts/test-account-sweep.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-account-sweep.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const S = await import("../src/lib/account-sweep");
  const R = await import("../src/lib/bank-recon");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const err = (fn: () => unknown) => { try { fn(); return ""; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('a','x','แอดมิน','admin','active')").run().lastInsertRowid);
  const acc = (n: string) => Number(db.prepare("INSERT INTO accounta_cash_accounts (name, type) VALUES (?, 'bank')").run(n).lastInsertRowid);
  const kbank = acc("KBank"), scb = acc("SCB"), sme = acc("SME D Bank");
  const csv = (rows: string[]) => Buffer.from(["วันที่,รายละเอียด,ถอน,ฝาก,ยอดคงเหลือ", ...rows].join("\n"), "utf8");
  const load = (id: number, rows: string[]) => R.importStatement(id, "s.csv", R.parseStatement(csv(rows), "s.csv"), u);
  const today = "2027-01-10";

  ok("no rule → no position", S.position(kbank, today) === null);
  ok("the target must differ from the account", err(() => S.saveRule({ accountId: kbank, role: "collection", floor: 10000, tolerance: 500, targetAccountId: kbank }, u)) === "same_account");
  ok("a missing target is refused", err(() => S.saveRule({ accountId: kbank, role: "collection", floor: 10000, tolerance: 500, targetAccountId: null }, u)) === "bad_account");
  S.saveRule({ accountId: kbank, role: "collection", floor: 10000, tolerance: 500, targetAccountId: scb }, u);
  S.saveRule({ accountId: sme, role: "loan", floor: 0, tolerance: 0, targetAccountId: null }, u);
  ok("no statement yet → no_data warning", S.position(kbank, today)!.action === "no_data");

  load(kbank, ["2027-01-08,ขายรายวัน,,\"9,000.00\",\"19,000.00\"", "2027-01-09,ขายรายวัน,,\"3,000.00\",\"22,000.00\""]);
  let p = S.position(kbank, today)!;
  ok("balance 22,000 → sweep 12,000 to SCB", p.action === "sweep" && p.amount === 12000 && p.targetName === "SCB" && p.balance === 22000);
  ok("two days above the band → warning; statement 1 day old → no stale warning", p.daysOver === 2 && p.warnings.some((w) => w.includes("2 วันติดต่อกัน")) && !p.warnings.some((w) => w.includes("สเตทเมนต์ล่าสุด")));

  // the sweep itself is seen on both statements and paired automatically
  const code = S.issueSweepCode(kbank, "sweep", 12000, 1, u);
  ok("a SW transfer code is issued for the sweep", /^SW-\d{4}-\d{4}$/.test(code) && S.listSweepTransfers()[0].status === "issued");
  load(kbank, [`2027-01-10,โอนไป SCB ${code},"12,000.00",,"10,000.00"`]);
  load(scb, ["2027-01-10,รับโอนจาก KBank,,\"12,000.00\",\"52,000.00\""]);
  R.autoMatch(null, u);
  const l1 = db.prepare("SELECT status, match_kind FROM bank_lines WHERE account_id = ? AND debit = 12000").get(kbank) as { status: string; match_kind: string };
  const l2 = db.prepare("SELECT status, match_kind FROM bank_lines WHERE account_id = ? AND credit = 12000").get(scb) as { status: string; match_kind: string };
  const t0 = S.listSweepTransfers()[0];
  ok("the code matches the money-out line and the SCB receiving line; the transfer is done", l1.status === "ignored" && l1.match_kind === "explained" && l2.status === "ignored" && t0.status === "done" && t0.matchedOut && t0.matchedIn);
  p = S.position(kbank, today)!;
  ok("balance back to 10,000 → ok, no unexplained lines", p.action === "ok" && p.amount === 0 && p.unexplained.length === 0 && p.daysOver === 0);

  const badCode = S.issueSweepCode(kbank, "sweep", 500, 1, u);
  ok("a code for a different amount does not match a line", (() => { load(kbank, [`2027-01-10,โอน ${badCode},"999.00",,"9,000.00"`]); R.autoMatch(kbank, u); return S.listSweepTransfers()[0].status === "issued"; })());
  S.voidSweepCode(S.listSweepTransfers()[0].id, u);
  ok("an unused code can be cancelled", S.listSweepTransfers()[0].status === "void");
  db.prepare("DELETE FROM bank_lines WHERE debit = 999").run();
  load(kbank, ["2027-01-10,ถอน ATM,\"9,200.00\",,\"800.00\""]);
  p = S.position(kbank, today)!;
  ok("balance 800 → refill 9,200 from SCB (petty cash short)", p.action === "refill" && p.amount === 9200);
  ok("an unmatched money-out line is shown as unexplained", p.unexplained.length === 1 && p.unexplained[0].amount === 9200 && p.warnings.some((w) => w.includes("ยังไม่มีคำอธิบาย")));

  load(kbank, ["2027-01-11,ขายรายวัน,,\"9,500.00\",\"10,300.00\""]);
  p = S.position(kbank, "2027-01-11")!;
  ok("300 over the floor is inside the ±500 band → nothing to move", p.action === "ok");
  ok("a stale statement (3 days) is flagged", S.position(kbank, "2027-01-14")!.warnings.some((w) => w.includes("3 วันก่อน")));
  ok("the loan account is not a sweep position", S.allPositions(today).length === 1);
  const k = R.refKpi("2027-01");
  ok("KPI: 1 of 2 money-out lines carries a known code → 50%, below the 95% target", k.total === 2 && k.withCode === 1 && k.pct === 50 && k.target === 95 && k.meets === false);
  ok("an unknown code does not count", (() => { load(kbank, ["2027-01-12,โอน ZZ-2701-9999,\"100.00\",,\"10,200.00\""]); const x = R.refKpi("2027-01"); return x.total === 3 && x.withCode === 1; })());
  S.saveRule({ accountId: kbank, role: "collection", floor: 0, tolerance: 0, targetAccountId: null, clear: true }, u);
  ok("clearing removes the rule", S.listRules().every((r) => r.accountId !== kbank));
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
