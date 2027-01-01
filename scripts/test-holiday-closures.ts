// Branch closure days that use up the traditional-holiday quota. Run: node --import tsx scripts/test-holiday-closures.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-holiday-closures.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const C = await import("../src/lib/holiday-closures");
  const L = await import("../src/lib/leave");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const mk = (slug: string, name: string) => Number(db.prepare("INSERT INTO branches (slug, name) VALUES (?, ?)").run(slug, name).lastInsertRowid);
  const nama = mk("nama", "NAMA PASTA SRIRACHA"), hypo = mk("hypo", "HYPOPLARAEMIA");
  const user = (u: string, br: number, hire: string | null) => { const id = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,hire_date) VALUES (?, 'x', ?, 'staff', 'active', ?)").run(u, u, hire).lastInsertRowid); db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?, ?)").run(id, br); return id; };
  const a = user("a", nama, "2024-01-01"), b = user("b", hypo, "2024-01-01"), c = user("c", hypo, "2027-01-02"), d = user("d", hypo, null);
  C.addClosure(nama, "2027-01-01", "ปีใหม่", a);
  for (const day of ["2027-01-01", "2027-01-02", "2027-01-03"]) C.addClosure(hypo, day, "ปีใหม่", a);
  ok("1 Jan 2027 is a public holiday (non-workday) in the seed", !!db.prepare("SELECT 1 FROM public_holidays WHERE date = '2027-01-01' AND is_workday = 0").get());
  ok("NAMA staff: the closed public holiday uses 1 day", C.closureHolidayDaysUsed(a, "2027") === 1);
  ok("HYPO staff: 1 Jan counts, the weekend days 2–3 Jan do not", C.closureHolidayDaysUsed(b, "2027") === 1 && C.closureHolidayDaysUsed(d, "2027") === 1);
  ok("someone hired after the day is not charged for it", C.closureHolidayDaysUsed(c, "2027") === 0);
  ok("another year is untouched", C.closureHolidayDaysUsed(a, "2028") === 0);
  ok("the quota usage in the leave system includes it (8 hours)", L.getLeaveHoursUsedThisYear(a, "holiday", "2027") === 8 && L.getLeaveHoursUsedThisYear(a, "annual", "2027") === 0);
  db.prepare("UPDATE public_holidays SET is_workday = 1 WHERE date = '2027-01-01'").run();
  ok("when the holiday is a workday the closure no longer uses the quota", C.closureHolidayDaysUsed(a, "2027") === 0);
  ok("the list shows which closures deduct", C.listClosures("2027").length === 4 && C.listClosures("2027").every((x) => !x.deductsHoliday));
  C.removeClosure(hypo, "2027-01-03");
  ok("a closure can be removed", C.listClosures("2027").length === 3);
  let code = ""; try { C.addClosure(hypo, "2027-02-30", "", a); } catch (e) { code = (e as { code?: string }).code ?? ""; }
  ok("an impossible date is refused", code === "bad_date");
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
