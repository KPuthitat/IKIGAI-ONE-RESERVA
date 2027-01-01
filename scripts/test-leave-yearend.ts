// Year-end choice for unused leave: carry over or take as money, manager approves. Run: node --import tsx scripts/test-leave-yearend.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-leave-yearend.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const Y = await import("../src/lib/leave-yearend");
  const L = await import("../src/lib/leave");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const err = (fn: () => unknown) => { try { fn(); return ""; } catch (e) { return e instanceof Y.YearEndError ? e.code : String(e); } };
  const mk = (u: string, type: string, role = "staff", salary: number | null = 15000, hourly: number | null = null) => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,hire_date,employment_type,monthly_salary,hourly_rate) VALUES (?,'x',?,?, 'active','2020-01-01',?,?,?)").run(u, u, role, type, salary, hourly).lastInsertRowid);
  const a = mk("a", "ft"), pt = mk("pt", "pt", "staff", null, 60), mgr = mk("mgr", "ft", "admin");
  const T = "2027-01-10";
  const lr = db.prepare("INSERT INTO leave_requests (user_id, type, date_from, date_to, days, status, ref_no) VALUES (?, 'annual', ?, ?, ?, 'approved', ?)");
  lr.run(a, "2026-06-01", "2026-06-03", 3, "Y1");   // 3 of 6 annual days used in 2026 → 3 left

  ok("nothing is open until the owner opens a type", Y.myOffers(a, T).length === 0 && err(() => Y.requestChoice(a, "annual", 1, 0, T)) === "not_open");
  Y.saveRule({ leaveType: "annual", carryEnabled: true, maxCarryDays: 2, cashEnabled: true, maxCashDays: 0, deadline: "2027-01-31" }, mgr);
  const o = Y.myOffers(a, T)[0];
  ok("the offer shows last year's 3 unused days", o.leaveType === "annual" && o.fromYear === 2026 && o.daysLeft === 3 && o.open);
  ok("carry over the ceiling is refused", err(() => Y.requestChoice(a, "annual", 3, 0, T)) === "over_limit");
  ok("more than the days left is refused", err(() => Y.requestChoice(a, "annual", 2, 2, T)) === "over_limit");
  ok("a quarter day is refused", err(() => Y.requestChoice(a, "annual", 0.25, 0, T)) === "bad_days");
  ok("after the deadline it is refused", err(() => Y.requestChoice(a, "annual", 1, 0, "2027-02-01")) === "deadline");
  const id = Y.requestChoice(a, "annual", 2, 1, T);
  ok("2 carried + 1 as money is accepted (pending)", Y.listMine(a)[0].status === "pending" && Y.listMine(a)[0].carryDays === 2 && Y.listMine(a)[0].cashDays === 1);
  ok("a second choice for the same type and year is refused", err(() => Y.requestChoice(a, "annual", 1, 0, T)) === "duplicate");
  ok("while pending, 2026's balance is already spent (0 left) but 2027 has nothing carried yet", L.leaveBalanceForYear(a, "annual", "2026")!.remaining === 0 && L.leaveBalanceForYear(a, "annual", "2027")!.quota === 6);
  ok("the person cannot approve their own request", err(() => Y.decide(id, true, "", a)) === "forbidden");
  Y.decide(id, true, "", mgr);
  const c = Y.listMine(a)[0];
  ok("approved: the money is salary/30 x 1 day = 500", c.status === "approved" && c.rate === 500 && c.cashAmount === 500);
  ok("2 carried days join 2027's quota (6 + 2 = 8)", L.leaveBalanceForYear(a, "annual", "2027")!.quota === 8 && L.leaveBalanceForYear(a, "annual", "2027")!.remaining === 8);
  ok("the 2026 balance stays at 0", L.leaveBalanceForYear(a, "annual", "2026")!.remaining === 0);
  ok("paying it is recorded once it is approved", (Y.markPaid(id, mgr), !!Y.listAll(2026)[0].paidAt));

  const id2 = Y.requestChoice(pt, "annual", 0, 3, T);
  Y.decide(id2, true, "", mgr);
  ok("part-time is paid hourly x 8 per day (60 x 8 x 3 = 1440)", Y.listMine(pt)[0].cashAmount === 1440);

  const b = mk("b", "ft"); const id3 = Y.requestChoice(b, "annual", 1, 0, T);
  ok("a rejection needs a reason, and frees the days", err(() => Y.decide(id3, false, "", mgr)) === "bad_days" && (Y.decide(id3, false, "ไม่เหมาะสม", mgr), Y.listMine(b)[0].status === "rejected") && Y.myOffers(b, T)[0].open);
  const id4 = Y.requestChoice(b, "annual", 1, 0, T);
  ok("only the owner of a request can cancel it", err(() => Y.cancelChoice(id4, a)) === "forbidden" && (Y.cancelChoice(id4, b), Y.listMine(b)[0].status === "cancelled"));
  const nosal = mk("n", "ft", "staff", null, null); const id5 = Y.requestChoice(nosal, "annual", 0, 1, T);
  ok("no salary on file: money cannot be approved", err(() => Y.decide(id5, true, "", mgr)) === "no_rate");

  Y.saveRule({ leaveType: "holiday", carryEnabled: true, maxCarryDays: 0, cashEnabled: false, maxCashDays: 0, deadline: null }, mgr);
  const h = Y.myOffers(a, T).find((x) => x.leaveType === "holiday")!;
  ok("holiday type: last year fully accrued (13 days), carry only, no money", h.daysLeft === 13 && err(() => Y.requestChoice(a, "holiday", 0, 1, T)) === "not_open");
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
