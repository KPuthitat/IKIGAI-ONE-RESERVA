// Staff accident statistics on the home page (owner 2026-12-05): two counters since 1 Dec 2026,
// reset every 1 Jan, days without an accident, per branch; insurance claims never reach staff.
// Run:  node --import tsx scripts/test-safety-stats.ts

import fs from "node:fs";
import path from "node:path";

const TMP = path.join(process.cwd(), "data", "test-safety-stats.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup();
fs.mkdirSync(path.dirname(TMP), { recursive: true });
process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const { computeSafetyStats, safetyWindowStart, getSafetyStats, getSafetyClaims, safetyTipFor, SAFETY_TIPS, getSafetyStartDate, setSafetyStartDate, SAFETY_START_DEFAULT, computeSafetyBoard, getSafetyTargetDays, setSafetyTargetDays, SAFETY_TARGET_DEFAULT } = await import("../src/lib/safety-stats");
  const { redactInsurance, updateReport, IR_CATEGORY_KEYS } = await import("../src/lib/ir-db");
  const db = getDb();
  let passed = 0, failed = 0;
  const ok = (n: string, c: boolean) => { if (c) { passed++; console.log(`  ✓ ${n}`); } else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  const W = "safety.work_accident", O = "safety.offwork_accident";
  console.log("\nwindow:");
  const S = "2026-12-01";
  ok("2026 window starts at the configured date (not 1 Jan)", safetyWindowStart("2026-12-05", S) === "2026-12-01");
  ok("2027 window resets to 1 Jan 2027", safetyWindowStart("2027-01-01", S) === "2027-01-01" && safetyWindowStart("2027-06-30", S) === "2027-01-01");
  ok("a policy that started mid-year counts from that date in its own year", safetyWindowStart("2026-12-05", "2026-03-15") === "2026-03-15");
  ok("…and resets to 1 Jan the following year", safetyWindowStart("2027-02-01", "2026-03-15") === "2027-01-01");
  ok("categories are registered in the IR vocabulary", IR_CATEGORY_KEYS.includes(W) && IR_CATEGORY_KEYS.includes(O));

  console.log("\nsetting:");
  ok("unset → falls back to the default start", getSafetyStartDate() === SAFETY_START_DEFAULT);
  setSafetyStartDate("2026-03-15");
  ok("saved date is read back", getSafetyStartDate() === "2026-03-15");
  setSafetyStartDate("garbage");
  ok("a corrupt value falls back to the default", getSafetyStartDate() === SAFETY_START_DEFAULT);
  setSafetyStartDate(null);

  console.log("\npure stats:");
  ok("before the start date → nothing shown", computeSafetyStats([], "2026-11-30", S) === null);
  const empty = computeSafetyStats([], "2026-12-05", S)!;
  ok("no accidents → 0/0 and days counted from the start (4 days on 5 Dec)", empty.workCount === 0 && empty.offworkCount === 0 && empty.daysFree === 4 && empty.lastAccidentDate === null);
  const some = computeSafetyStats([
    { category: W, date: "2026-12-02" }, { category: O, date: "2026-12-03" }, { category: O, date: "2026-12-04" },
    { category: W, date: "2026-11-20" },                      // before the window → ignored
    { category: "general.other", date: "2026-12-04" }         // not an accident category → ignored
  ], "2026-12-06", S)!;
  ok("counts each type separately inside the window", some.workCount === 1 && some.offworkCount === 2);
  ok("days free = days since the LAST accident (4 Dec → 6 Dec = 2)", some.daysFree === 2 && some.lastAccidentDate === "2026-12-04");
  const newYear = computeSafetyStats([{ category: W, date: "2026-12-20" }], "2027-01-03", S)!;
  ok("after 1 Jan the old year is not counted (reset) and days restart from 1 Jan", newYear.workCount === 0 && newYear.daysFree === 2);

  console.log("\nDB (per branch, real/actual only):");
  const b1 = (db.prepare("SELECT id FROM branches ORDER BY id LIMIT 1").get() as { id: number } | undefined)?.id
    ?? Number(db.prepare("INSERT INTO branches (name, slug) VALUES ('B1', 'b1-test')").run().lastInsertRowid);
  const b2 = Number(db.prepare("INSERT INTO branches (name, slug) VALUES ('B2', 'b2-test')").run().lastInsertRowid);
  const ins = (branch: number, cat: string, occ: string, type = "actual", status = "new", claimed = 0, amt: number | null = null) =>
    Number(db.prepare(
      `INSERT INTO ir_reports (code,branch_id,occurred_at,category,incident_type,severity,description,status,insurance_claimed,insurance_amount)
       VALUES (?,?,?,?,?,?,?,?,?,?)`
    ).run(`T-${Math.random()}`, branch, occ, cat, type, 3, "d", status, claimed, amt).lastInsertRowid);
  const knife = ins(b1, W, "2026-12-02T10:30", "actual", "new", 1, 1500);
  ins(b1, O, "2026-12-03T08:10", "actual");
  ins(b1, W, "2026-12-04T09:00", "near_miss");               // near miss → not an accident
  ins(b1, W, "2026-12-04T09:00", "actual", "dismissed");     // dismissed → not counted
  ins(b1, W, "2026-11-30T09:00", "actual");                  // before the start
  ins(b2, O, "2026-12-04T07:00", "actual");                  // another branch
  const s1 = getSafetyStats(b1, "2026-12-05")!;
  ok("branch 1: 1 at work + 1 outside, near-miss/dismissed/pre-start excluded", s1.workCount === 1 && s1.offworkCount === 1);
  ok("branch 1: last accident 3 Dec → 2 days free on 5 Dec", s1.lastAccidentDate === "2026-12-03" && s1.daysFree === 2);
  const s2 = getSafetyStats(b2, "2026-12-05")!;
  ok("branch 2 is counted separately", s2.workCount === 0 && s2.offworkCount === 1);

  console.log("\ninsurance claims:");
  const c = getSafetyClaims(b1, "2026-12-05");
  ok("admin summary: 1 claim, ฿1,500", c.claims === 1 && c.amount === 1500);
  const full = db.prepare("SELECT * FROM ir_reports WHERE id = ?").get(knife) as { insurance_claimed: number; insurance_amount: number | null };
  const red = redactInsurance(full);
  ok("staff copy hides the claim and the amount", red.insurance_claimed === 0 && red.insurance_amount === null);
  ok("redaction does not mutate the stored row", full.insurance_claimed === 1 && full.insurance_amount === 1500);
  const upd = updateReport(knife, b1, { insuranceClaimed: false }, 1);
  ok("un-ticking the claim also clears the amount", upd?.insurance_claimed === 0 && upd?.insurance_amount === null);

  console.log("\nsafety board (lost-time accidents only):");
  const none = computeSafetyBoard([], "2026-12-10", "2026-12-01", 365);
  ok("no lost-time accident → no date, operated days count from the start, best = current run", none.lastLostTimeDate === null && none.operatedDays === 9 && none.bestRecordDays === 9 && none.targetDays === 365);
  const oneLta = computeSafetyBoard(["2026-12-04"], "2026-12-06", "2026-12-01", 365);
  ok("after an accident the next day is day 1 (accident 4 Dec → 5 Dec = 1, 6 Dec = 2)", oneLta.operatedDays === 2 && computeSafetyBoard(["2026-12-04"], "2026-12-05", "2026-12-01", 365).operatedDays === 1);
  ok("best record = longest gap, here the 3 days before the accident", oneLta.bestRecordDays === 3);
  const two = computeSafetyBoard(["2026-12-04", "2026-12-20"], "2026-12-22", "2026-12-01", 365);
  ok("best record picks the longest of the gaps (3, 16, 2) = 16", two.bestRecordDays === 16 && two.operatedDays === 2 && two.lastLostTimeDate === "2026-12-20");
  const grown = computeSafetyBoard(["2026-12-04"], "2027-03-01", "2026-12-01", 365);
  ok("the pure board counts from the start it is given; the current run beats an older record", grown.operatedDays === 87 && grown.bestRecordDays === 87);
  const ny = computeSafetyStats([], "2027-01-01", "2026-09-01", ["2026-12-03"], 365)!;
  ok("on 1 Jan the board restarts: days 0, no last lost-time date, best record 0 (owner 2027-01-01)", ny.board.operatedDays === 0 && ny.board.lastLostTimeDate === null && ny.board.bestRecordDays === 0);
  const ny2 = computeSafetyStats([], "2027-03-01", "2026-09-01", [], 365)!;
  ok("…and counts from 1 Jan afterwards (1 Mar = 59 days), not from the old start", ny2.board.operatedDays === 59);
  const ny3 = computeSafetyStats([], "2027-01-20", "2026-09-01", ["2027-01-10"], 365)!;
  ok("a lost-time accident in the new year restarts it from that day", ny3.board.lastLostTimeDate === "2027-01-10" && ny3.board.operatedDays === 10);
  ok("an accident before the start date or in the future is ignored", computeSafetyBoard(["2026-11-01", "2027-01-01"], "2026-12-10", "2026-12-01", 365).lastLostTimeDate === null);
  ok("target default 365, settable, junk falls back", getSafetyTargetDays() === SAFETY_TARGET_DEFAULT && (setSafetyTargetDays(180), getSafetyTargetDays() === 180) && (setSafetyTargetDays(0), getSafetyTargetDays() === SAFETY_TARGET_DEFAULT));
  setSafetyTargetDays(365);

  console.log("\nDB board (lost_days >= 1 only, per branch):");
  const lostRep = ins(b1, W, "2026-12-03T14:00", "actual", "new");        // fall: had accident but no days lost
  db.prepare("UPDATE ir_reports SET lost_days = 2 WHERE id = ?").run(lostRep);
  const sb = getSafetyStats(b1, "2026-12-05")!;
  ok("only the report with lost_days >= 1 is the last lost-time accident", sb.board.lastLostTimeDate === "2026-12-03" && sb.board.operatedDays === 2);
  ok("the accident counters still count every actual accident (work: 2 incl. this one)", sb.workCount === 2);
  const sb2 = getSafetyStats(b2, "2026-12-05")!;
  ok("another branch has no lost-time accident", sb2.board.lastLostTimeDate === null && sb2.board.operatedDays === 4);
  const upd2 = updateReport(lostRep, b1, { lostDays: -5 }, 1);
  ok("lost days are clamped to >= 0", upd2?.lost_days === 0);

  console.log("\ntip:");
  ok("a tip is always returned and rotates by day", SAFETY_TIPS.includes(safetyTipFor("2026-12-05")) && safetyTipFor("2026-12-05") !== safetyTipFor("2026-12-06"));

  db.close?.();
  cleanup();
  console.log(`\n${failed === 0 ? "all safety-stats checks passed" : `${failed} FAILED`} (${passed} passed)`);
  process.exit(failed === 0 ? 0 : 1);
})();
