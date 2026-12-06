// The paid date ("วันที่เงินออกจริง") follows the bill date until the person sets it apart (owner 2026-12-06).
// Run:  node --import tsx scripts/test-paid-date-follow.ts
import { paidDateAfterBillDateChange as f } from "../src/lib/accounta";

let passed = 0, failed = 0;
const ok = (n: string, c: boolean) => { if (c) { passed++; console.log(`  ✓ ${n}`); } else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

ok("paid date equal to the old bill date moves with the new bill date", f("2026-12-06", "2026-12-06", "2026-12-04") === "2026-12-04");
ok("an empty paid date takes the new bill date", f("2026-12-06", "", "2026-12-04") === "2026-12-04" && f("2026-12-06", null, "2026-12-04") === "2026-12-04" && f("2026-12-06", undefined, "2026-12-04") === "2026-12-04");
ok("a paid date set apart (e.g. a card cycle) is left alone", f("2026-12-06", "2026-12-25", "2026-12-04") === "2026-12-25");
ok("…even when it is earlier than the bill date", f("2026-12-06", "2026-12-01", "2026-12-10") === "2026-12-01");
ok("changing the bill date several times keeps following (each step compares with the OLD bill date)", (() => {
  let bill = "2026-12-06", paid = "2026-12-06";
  for (const next of ["2026-12-05", "2026-12-04", "2026-12-03"]) { paid = f(bill, paid, next); bill = next; }
  return paid === "2026-12-03";
})());
ok("once the person edits the paid date, later bill-date changes no longer move it", (() => {
  let bill = "2026-12-06", paid = "2026-12-06";
  paid = "2026-12-20";                                   // set apart by hand
  paid = f(bill, paid, "2026-12-04"); bill = "2026-12-04";
  return paid === "2026-12-20";
})());
ok("setting the bill date back to the paid date re-attaches them", f("2026-12-04", "2026-12-20", "2026-12-20") === "2026-12-20" && f("2026-12-20", "2026-12-20", "2026-12-05") === "2026-12-05");

console.log(`\n${failed === 0 ? "all paid-date checks passed" : `${failed} FAILED`} (${passed} passed)`);
process.exit(failed === 0 ? 0 : 1);
