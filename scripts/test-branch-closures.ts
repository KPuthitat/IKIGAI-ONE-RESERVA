// Branch closures (owner 2026-12-09). Run: node --import tsx scripts/test-branch-closures.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-branch-closures.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const C = await import("../src/lib/branch-closures");
  const Q = await import("../src/lib/purchase-quota");
  const F = await import("../src/lib/forecast");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  const b = Number(db.prepare("INSERT INTO branches (slug, name, closed_weekdays) VALUES ('b','NAMA','[1]')").run().lastInsertRowid);   // closed every Monday
  const b2 = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('c','HYPO')").run().lastInsertRowid);
  db.prepare("INSERT OR REPLACE INTO public_holidays (date, name_th, name_en) VALUES ('2026-12-10','วันรัฐธรรมนูญ','Constitution Day')").run();

  Q.setClosedDates(b, "2026-12", ["2026-12-25", "2026-12-31"], null);
  ok("a weekly closed day is a closure (2026-12-14 is a Monday)", C.closureOn(b, "2026-12-14") === "weekly");
  ok("a ticked date is a closure", C.closureOn(b, "2026-12-25") === "date");
  ok("an ordinary day is open", C.closureOn(b, "2026-12-15") === null);
  ok("a public holiday is NOT a closure (service business sells on it)", C.closureOn(b, "2026-12-10") === null);
  ok("closures are per branch", C.closureOn(b2, "2026-12-25") === null && C.closureOn(b2, "2026-12-14") === null);
  ok("closed dates from a day on", C.closedDatesFrom(b, "2026-12-26").join() === "2026-12-31" && C.closedDatesFrom(b, "2026-12-01").length === 2);
  ok("junk dates are never closures", C.closureOn(b, "nope") === null);

  const book = (date: string, status: string) => db.prepare("INSERT INTO bookings (branch_id, customer_name, customer_phone, party_size, booking_date, booking_time, duration_minutes, status, booking_channel) VALUES (?,?,?,?,?,?,?,?, 'online')").run(b, "x", "0800000000", 2, date, "12:00", 90, status);
  book("2026-12-25", "confirmed"); book("2026-12-25", "pending_review"); book("2026-12-25", "cancelled"); book("2026-12-31", "completed");
  const live = C.liveBookingsByDate(b, "2026-12");
  ok("live bookings per date count only those still alive", live["2026-12-25"] === 2 && live["2026-12-31"] === undefined);

  const f = F.branchForecast(b, "2026-12-24", 3, [1]);
  const day = (d: string) => f.rows.find((x) => x.date === d);
  ok("the sales forecast treats a ticked closed date as closed", day("2026-12-25")?.predictedNett === 0 && day("2026-12-24")?.predictedNett !== 0);

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall branch closure checks passed");
})();
