// Cross-company SVC links (owner 2026-12-01). Run: node --import tsx scripts/test-svc-links.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-svc-links.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const SC = await import("../src/lib/service-charge");
  const LK = await import("../src/lib/svc-links");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const near = (a: number, b: number) => Math.abs(a - b) < 0.011;
  const throws = (fn: () => unknown, code: string) => { try { fn(); return false; } catch (e) { return (e as { code?: string }).code === code; } };

  const coA = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('อิคิไก เวลล์เทรด')").run().lastInsertRowid);
  const coB = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('กร็อกกี้')").run().lastInsertRowid);
  const hypo = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('hy','HYPOPLARAEMIA',?)").run(coA).lastInsertRowid);
  const gro = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('gr','GROGGY AND FRIENDS',?)").run(coB).lastInsertRowid);
  const mk = (u: string, code: string, branch: number) => { const id = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employee_code,receives_service_charge,is_test_account,hire_date) VALUES (?,?,?,'staff','active',?,1,0,'2026-01-01')").run(u, "x", u, code).lastInsertRowid); db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?,?)").run(id, branch); return id; };
  const h1 = mk("hypo1", "H-01", hypo);
  const g5 = mk("gaf5", "GAF-05", gro), g6 = mk("gaf6", "GAF-06", gro), g7 = mk("gaf7", "GAF-07", gro);
  const ikAdmin = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('ika','x','ika','admin','active')").run().lastInsertRowid);
  const grAdmin = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('gra','x','gra','admin','active')").run().lastInsertRowid);
  const ikActor = { id: ikAdmin, role: "admin", adminBranchIds: [hypo] };
  const grActor = { id: grAdmin, role: "admin", adminBranchIds: [gro] };

  const shift = (b: number) => Number(db.prepare("INSERT INTO shift_codes (branch_id, code, name, start_time, end_time, kind) VALUES (?, 'M', 'เช้า', '09:00', '18:00', 'work')").run(b).lastInsertRowid);
  const sH = shift(hypo), sG = shift(gro);
  const posH = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'a')").run(hypo).lastInsertRowid);
  const posG = Array.from({ length: 4 }, (_, i) => Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, ?)").run(gro, `p${i}`).lastInsertRowid));
  const roster = (b: number, p: number, s: number, uid: number, date: string) => db.prepare("INSERT INTO roster_assignments (branch_id, position_id, user_id, assignment_date, shift_code_id) VALUES (?,?,?,?,?)").run(b, p, uid, date, s);
  const clock = (b: number, uid: number, date: string, i: string, o: string | null) => { const ts = (t: string) => new Date(`${date}T${t}:00+07:00`).toISOString(); db.prepare("INSERT INTO time_entries (user_id, branch_id, ts, type) VALUES (?,?,?,'in')").run(uid, b, ts(i)); if (o) db.prepare("INSERT INTO time_entries (user_id, branch_id, ts, type) VALUES (?,?,?,'out')").run(uid, b, ts(o)); };
  const svc = (b: number, date: string, amt: number) => db.prepare("INSERT INTO daily_service_charge (branch_id, date, amount_baht, entered_by_user_id, entered_at) VALUES (?,?,?,?,?)").run(b, date, amt, h1, new Date().toISOString());
  const day = (date: string, withG7 = true) => {
    roster(hypo, posH, sH, h1, date); clock(hypo, h1, date, "09:00", "18:00");
    roster(gro, posG[0], sG, g5, date); clock(gro, g5, date, "09:00", "18:00");
    roster(gro, posG[1], sG, g6, date); clock(gro, g6, date, "09:00", "18:00");
    if (withG7) { roster(gro, posG[2], sG, g7, date); clock(gro, g7, date, "09:00", "18:00"); }
  };

  // Oct (before the link) and Nov (linked) — same pattern
  day("2026-10-10"); svc(hypo, "2026-10-10", 1000); svc(gro, "2026-10-10", 500);
  day("2026-11-10"); svc(hypo, "2026-11-10", 1000); svc(gro, "2026-11-10", 500);
  // 11 Nov: GAF-05 works 08:00–21:00 (over 8h, no OT) → capped at 480; GAF-06 forgot to clock out → dropped
  roster(hypo, posH, sH, h1, "2026-11-11"); clock(hypo, h1, "2026-11-11", "09:00", "18:00");
  roster(gro, posG[0], sG, g5, "2026-11-11"); clock(gro, g5, "2026-11-11", "08:00", "21:00");
  roster(gro, posG[1], sG, g6, "2026-11-11"); clock(gro, g6, "2026-11-11", "09:00", null);
  svc(hypo, "2026-11-11", 1000);
  // 12 Nov: GAF-06 clocks in with no shift on the roster → dropped
  roster(hypo, posH, sH, h1, "2026-11-12"); clock(hypo, h1, "2026-11-12", "09:00", "18:00");
  clock(gro, g6, "2026-11-12", "09:00", "18:00"); svc(hypo, "2026-11-12", 1000);

  console.log("permissions");
  const input = (u: number) => ({ userId: u, sourceBranchId: gro, targetBranchId: hypo, effectiveFrom: "2026-11-01" });
  ok("a GROGGY admin cannot create a link into HYPO", throws(() => LK.createLink(input(g5), grActor, "2026-12-01"), "forbidden"));
  ok("a link inside one company is refused", throws(() => LK.createLink({ ...input(h1), sourceBranchId: hypo, targetBranchId: hypo }, ikActor, "2026-12-01"), "invalid"));
  ok("the person must belong to the source branch", throws(() => LK.createLink({ ...input(h1) }, ikActor, "2026-12-01"), "not_member"));
  ok("a link before the SVC system start month is refused", throws(() => LK.createLink({ ...input(g5), effectiveFrom: "2026-05-01" }, ikActor, "2026-12-01"), "too_early"));

  // Before any link: HYPO sees only its own
  let sum = SC.computeMonthlySvcSummary(hypo, "2026-11");
  ok("without a link GROGGY staff are not in HYPO's pool", !sum.rows.some((r) => r.userId === g5 || r.userId === g6 || r.userId === g7));

  const l5 = LK.createLink(input(g5), ikActor, "2026-12-01");
  const l6 = LK.createLink(input(g6), ikActor, "2026-12-01");
  ok("an overlapping link for the same person is refused", throws(() => LK.createLink(input(g5), ikActor, "2026-12-01"), "overlap"));

  console.log("engine");
  sum = SC.computeMonthlySvcSummary(hypo, "2026-11");
  const r5 = sum.rows.find((r) => r.userId === g5), r6 = sum.rows.find((r) => r.userId === g6), rh = sum.rows.find((r) => r.userId === h1)!;
  ok("GAF-05 and GAF-06 are counted at HYPO from 1 Nov, marked with their source branch", !!r5 && !!r6 && r5.linkedFrom?.branchId === gro);
  ok("an unconfigured GROGGY person (GAF-07) is not counted", !sum.rows.some((r) => r.userId === g7));
  const d10 = (r: typeof rh) => r.dailyBreakdown.find((d) => d.date === "2026-11-10")!;
  ok("10 Nov: three people × 480 min share 600 equally (200 each)", near(d10(r5!).share, 200) && near(d10(r6!).share, 200) && near(d10(rh).share, 200) && d10(r5!).userMinutes === 480 && d10(r5!).totalMinutes === 1440);
  const d11 = r5!.dailyBreakdown.find((d) => d.date === "2026-11-11")!;
  ok("11 Nov: GAF-05's 13h day is capped at 8h (480 min) without approved OT", d11.userMinutes === 480);
  ok("11 Nov: GAF-06 with an incomplete punch is dropped", !r6!.dailyBreakdown.some((d) => d.date === "2026-11-11"));
  ok("12 Nov: GAF-06 with no shift on the roster is dropped", !r6!.dailyBreakdown.some((d) => d.date === "2026-11-12"));
  ok("12 Nov: H-01 gets the whole staff pool alone (600)", near(rh.dailyBreakdown.find((d) => d.date === "2026-11-12")!.share, 600));
  const sumShares = sum.rows.reduce((s, r) => s + r.dailyBreakdown.reduce((a, b) => a + b.share, 0), 0);
  ok("shares across everyone add up to 60 % of the pool (3 paying days × 600)", near(sumShares, 1800));

  const oct = SC.computeMonthlySvcSummary(hypo, "2026-10");
  ok("October is unchanged: no linked people, H-01 takes the whole 600", !oct.rows.some((r) => r.userId === g5) && near(oct.rows.find((r) => r.userId === h1)!.dailyBreakdown[0].share, 600));

  const grs = SC.computeMonthlySvcSummary(gro, "2026-11");
  const gd10 = (u: number) => grs.rows.find((r) => r.userId === u)?.dailyBreakdown.find((d) => d.date === "2026-11-10");
  ok("GROGGY's own pool no longer counts linked people on linked days: GAF-07 takes all 300", !gd10(g5) && !gd10(g6) && near(gd10(g7)!.share, 300));
  const goct = SC.computeMonthlySvcSummary(gro, "2026-10");
  ok("GROGGY's October pool is unchanged (three people, 100 each)", near(goct.rows.find((r) => r.userId === g5)!.dailyBreakdown[0].share, 100));

  console.log("company roll-up / payout");
  const cA = SC.computeCompanySvcSummary(coA, "2026-11");
  const c5 = cA.rows.find((r) => r.userId === g5);
  ok("the company roll-up (HYPO's company) includes GAF-05, booked to HYPO, with the badge source", !!c5 && c5.linkedFrom?.branchId === gro && c5.byBranch.every((b) => b.branchId === hypo));
  ok("GAF-05 carries no group-insurance deduction at HYPO", c5!.groupInsurance === 0);
  const pay = SC.computeBranchSvcPayout(hypo, "2026-11");
  ok("the payout for HYPO includes both linked people", pay.some((r) => r.userId === g5) && pay.some((r) => r.userId === g6));
  const payG = SC.computeBranchSvcPayout(gro, "2026-11");
  ok("GROGGY's payout does not include the linked people's linked days", !(payG.find((r) => r.userId === g5)?.gross));
  const cB = SC.computeCompanySvcSummary(coB, "2026-11");
  ok("GROGGY (the other company) never sees HYPO's data in its roll-up", !cB.rows.some((r) => r.userId === h1) && cB.totalCollected === 500);

  console.log("shared-pool (รวมกอง) month");
  db.prepare("INSERT INTO svc_shared_pool (company_id, year_month, enabled_by_user_id) VALUES (?, '2026-11', ?)").run(coA, ikAdmin);
  const shr = SC.computeCompanySvcSummaryShared(coA, "2026-11");
  const s5 = shr.rows.find((r) => r.userId === g5), sh = shr.rows.find((r) => r.userId === h1)!;
  ok("shared mode counts linked people too, with the badge source", !!s5 && s5.linkedFrom?.branchId === gro && !shr.rows.some((r) => r.userId === g7));
  ok("shared mode: 10 Nov is split in three equal parts (200)", near(s5!.dailyBreakdown.find((d) => d.date === "2026-11-10")!.share, 200) && near(sh.dailyBreakdown.find((d) => d.date === "2026-11-10")!.share, 200));
  ok("shared mode: GAF-05's long day is capped at 480", s5!.dailyBreakdown.find((d) => d.date === "2026-11-11")!.userMinutes === 480);
  ok("shared mode: payouts total the same shares", near(shr.rows.reduce((t, r) => t + r.grossAllocation, 0), 1800));
  db.prepare("DELETE FROM svc_shared_pool").run();

  console.log("roster clash warning");
  const posH2 = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'b')").run(hypo).lastInsertRowid);
  const posH3 = Number(db.prepare("INSERT INTO roster_positions (branch_id, title) VALUES (?, 'c')").run(hypo).lastInsertRowid);
  roster(hypo, posH2, sH, g5, "2026-11-10"); roster(hypo, posH3, sH, g7, "2026-11-10");
  const w5 = LK.crossBranchShiftWarning(g5, "2026-11-10", hypo), w7 = LK.crossBranchShiftWarning(g7, "2026-11-10", hypo);
  ok("a linked person's clash names the other branch and the shift time", !!w5 && w5.includes("GROGGY AND FRIENDS") && w5.includes("09:00"));
  ok("an unlinked person's clash is generic — no branch or time leaves the other company", !!w7 && !w7.includes("GROGGY") && !w7.includes("09:00"));
  ok("no warning when there is no shift elsewhere", LK.crossBranchShiftWarning(h1, "2026-11-10", hypo) === null);
  ok("the source branch's admins see the link status (read-only)", LK.linksOutOfBranchStatus(gro, "2026-11-20").length === 2);
  db.prepare("DELETE FROM roster_assignments WHERE branch_id = ? AND user_id IN (?, ?)").run(hypo, g5, g7);

  console.log("picker");
  const all = LK.searchLinkablePeople(hypo, "");
  ok("an empty search lists every person of other companies (the picker shows them up front)", all.length === 3 && all.every((x) => x.sourceBranches.some((b) => b.id === gro)));
  ok("only code + name + branches are returned, never anything else", all.every((x) => Object.keys(x).sort().join() === "employeeCode,name,sourceBranches,userId"));
  ok("people of the target's own company are not listed", !all.some((x) => x.userId === h1));
  ok("a code filter still narrows", LK.searchLinkablePeople(hypo, "GAF-05").length === 1);

  console.log("closed months");
  db.prepare("INSERT INTO svc_payout_batches (branch_id, year_month, status) VALUES (?, '2026-11', 'finalized')").run(hypo);
  ok("a finalized month cannot be edited (ending the link)", throws(() => LK.updateLink(l5, { effectiveTo: "2026-11-15" }, ikActor, "2026-12-01"), "month_closed"));
  ok("a finalized month cannot be deleted from", throws(() => LK.deleteLink(l6, ikActor, "2026-12-01"), "month_closed"));
  const before = SC.computeMonthlySvcSummary(hypo, "2026-11").rows.length;
  ok("the closed month is intact after the refused edits", before === sum.rows.length);

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall SVC link checks passed");
})();
