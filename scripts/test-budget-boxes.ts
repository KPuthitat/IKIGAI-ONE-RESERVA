// Budget boxes + the profit box + month close (owner 2026-12-10). Run: node --import tsx scripts/test-budget-boxes.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-budget-boxes.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const X = await import("../src/lib/budget-boxes");
  const B = await import("../src/lib/budget-plan");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const near = (a: number, b: number) => Math.abs(a - b) < 0.02;

  const br = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('b','NAMA')").run().lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('o','x','owner','super_admin','active')").run().lastInsertRowid);
  const cats = db.prepare("SELECT code, name FROM accounta_categories WHERE active = 1").all() as Array<{ code: string | null; name: string }>;
  const gd = cats.find((c) => c.code === "GD")!, lb = cats.find((c) => c.code === "LB")!;
  const rent = cats.find((c) => c.name === "ค่าเช่า")!, mkt = cats.find((c) => c.name === "การตลาด/โฆษณา")!;
  const income = (d: string, amt: number) => db.prepare("INSERT INTO accounta_income (branch_id, income_date, channel, amount, is_revenue, source) VALUES (?,?, 'เงินสด', ?, 1, 'manual')").run(br, d, amt);
  const spend = (d: string, cat: string, amt: number) => db.prepare("INSERT INTO accounta_expenses (branch_id, bill_date, category, amount_total, review_status) VALUES (?,?,?,?, 'confirmed')").run(br, d, cat, amt);

  // a finished month: March 2027, sales 100,000 a day... use 10,000 × 31 = 310,000 real sales
  for (let d = 1; d <= 31; d++) income(`2027-03-${String(d).padStart(2, "0")}`, 10000);
  for (let d = 1; d <= 28; d++) income(`2027-02-${String(d).padStart(2, "0")}`, 10000);   // February: sales but no payroll booked
  B.applyPreset(br, 2027, "restaurant_italian");       // COG 32 · COL 22 · rent 10 · util 4 · equip 1 · supplies 2 · marketing 3 · repair 1 · fees 4 · misc 1 · profit 20 = 100
  spend("2027-03-05", gd.name, 80000);                  // COG budget 99,200 → saved 19,200
  spend("2027-03-06", lb.name, 75000);                  // COL budget 68,200 → over by 6,800
  spend("2027-03-07", rent.name, 31000);                // rent budget 31,000 → exactly used
  const today = "2027-04-02";                           // March is over
  const live = X.liveBoxes(br, "2027-03", today);

  ok("the sales base of a past month is its real sales", near(live.basis.basis, 310000) && live.basis.source === "actual");
  const cog = live.boxes.find((b) => b.key === "COG")!, col = live.boxes.find((b) => b.key === "COL")!;
  ok("a box per cost line with its own %: budget = % × sales (COG 32% × 310,000 = 99,200)", !!cog && near(cog.budget, 99200) && cog.pct === 32);
  ok("used and left per box (COG used 80,000 → left 19,200; 81% of the budget → a warning tone)", near(cog.used, 80000) && near(cog.left, 19200) && cog.tone === "warn" && cog.usedPct === 81);
  ok("a box that went over is marked over, with a negative left (COL 75,000 of 68,200)", col.tone === "over" && near(col.left, -6800));
  ok("a line nobody spent on still shows as a box with its full budget (marketing 3% = 9,300)", (() => { const m = live.boxes.find((b) => b.label === mkt.name)!; return !!m && near(m.budget, 9300) && near(m.left, 9300) && m.tone === "ok"; })());
  ok("a box at 80%+ of its budget is a warning (rent: 100% used → warn, not over)", live.boxes.find((b) => b.label === rent.name)!.tone === "warn");

  // profit box = target + saved − overspent
  const pr = live.profit;
  ok("profit target = 20% × 310,000 = 62,000", near(pr.target, 62000) && pr.targetPct === 20);
  ok("saved = Σ of what boxes left unused (all boxes with a positive remainder on real use)", pr.saved > 19200 && near(pr.overspent, 6800));
  ok("projected profit = target + saved − overspent (and the plan is fully shared out: nothing unallocated)", near(pr.projected, pr.target + pr.saved - pr.overspent) && pr.unallocated === 0 && live.totalPct === 100);
  ok("…which equals real profit: sales − real spend (310,000 − 186,000 = 124,000)", near(pr.projected, 310000 - (80000 + 75000 + 31000)));
  ok("vs target: how far above/below the profit target the month is heading", near(pr.vsTarget, pr.projected - pr.target));

  // a month still running: the budget that is left is NOT yet saved (the spend so far is only a part of the month)
  const midMonth = X.liveBoxes(br, "2027-03", "2027-03-10");
  ok("a month still running is a projection: only what is already over reduces the profit, nothing is counted as saved yet", midMonth.profit.mode === "projection" && midMonth.profit.saved === 0 && near(midMonth.profit.projected, midMonth.profit.target - midMonth.profit.overspent));
  ok("…and the unspent budget so far is shown separately (it becomes profit only if it is still unspent at the end)", midMonth.profit.unspentSoFar > 19200 && pr.mode === "final");

  // warnings make a too-good picture obvious
  const noPay = X.liveBoxes(br, "2027-02", today);
  ok("no payroll in the month → a warning that the labour line is empty", noPay.warnings.some((w) => w.includes("ค่าแรง")) && !live.warnings.some((w) => w.includes("ค่าแรง")));

  // close / reopen
  ok("an open month cannot be closed before its last day", (() => { try { X.closeMonth(br, "2027-04", "2027-04-02", u); return false; } catch (e) { return e instanceof X.CloseError && e.code === "too_early"; } })());
  const closed = X.closeMonth(br, "2027-03", today, u);
  ok("closing locks the month: state closed, who and when, the same numbers", closed.state === "closed" && !!closed.closedAt && closed.closedByName === "owner" && near(closed.profit.projected, pr.projected));
  spend("2027-03-20", gd.name, 50000);                  // a late bill after the close
  ok("a closed month stays as it was closed (a late bill does not move it); the live view does move", near(X.budgetBoxes(br, "2027-03", today).profit.projected, pr.projected) && X.liveBoxes(br, "2027-03", today).profit.projected < pr.projected);
  ok("a month cannot be closed twice", (() => { try { X.closeMonth(br, "2027-03", today, u); return false; } catch (e) { return e instanceof X.CloseError && e.code === "already_closed"; } })());
  X.reopenMonth(br, "2027-03", u);
  ok("reopening makes it live again", X.budgetBoxes(br, "2027-03", today).state === "live" && (() => { try { X.reopenMonth(br, "2027-03", u); return false; } catch (e) { return e instanceof X.CloseError && e.code === "not_closed"; } })());
  ok("a month with warnings needs an acknowledgement to close", (() => { try { X.closeMonth(br, "2027-02", today, u); return false; } catch (e) { return e instanceof X.CloseError && e.code === "warnings"; } })() && X.closeMonth(br, "2027-02", today, u, true).state === "closed");

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall budget box checks passed");
})();
