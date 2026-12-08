// POS file (salesa_daily) vs shift-close sales in ACCOUNTA. Run: node --import tsx scripts/test-sales-reconcile.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-sales-reconcile.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const { salesReconcile, summarizeRecon, paymentReconcile, guessChannel, setPaymentMap } = await import("../src/lib/sales-reconcile");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บ.ทดสอบ')").run().lastInsertRowid);
  const B = Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('rc','RC',?)").run(co).lastInsertRowid);
  const pos = (d: string, nett: number, o: { bills?: number; sc?: number; vat?: number } = {}) => db.prepare("INSERT INTO salesa_daily (branch_id, sale_date, nett, bill_count, service_charge, vat, has_sales) VALUES (?,?,?,?,?,?,1)").run(B, d, nett, o.bills ?? 10, o.sc ?? 0, o.vat ?? 0);
  const shift = (d: string, ch: string | null, amt: number) => db.prepare("INSERT INTO accounta_income (branch_id, company_id, income_date, channel, amount, source) VALUES (?,?,?,?,?, 'shift_close')").run(B, co, d, ch, amt);
  const manual = (d: string, amt: number) => db.prepare("INSERT INTO accounta_income (branch_id, company_id, income_date, channel, amount, source) VALUES (?,?,?,?,?, 'revshare')").run(B, co, d, "พาร์ทเนอร์", amt);
  const bdr = (d: string, rev: number, bills: number | null = null) => db.prepare("INSERT INTO branch_daily_revenue (branch_id, date, revenue, bill_count, source) VALUES (?,?,?,?, 'shift_close')").run(B, d, rev, bills);
  // 1: match (per-channel rows add up to the POS total)
  pos("2026-12-01", 10000); shift("2026-12-01", "เงินสด", 4000); shift("2026-12-01", "โอน", 6000); bdr("2026-12-01", 10000);
  // 2: POS not imported yet, shift closed
  shift("2026-12-02", null, 8000); bdr("2026-12-02", 8000);
  // 3: shift not closed, POS imported
  pos("2026-12-03", 9000);
  // 4: differ by exactly the service charge
  pos("2026-12-04", 10700, { sc: 700 }); shift("2026-12-04", null, 10000); bdr("2026-12-04", 10000);
  // 5: ACCOUNTA higher than POS (typo) with a bill-count difference
  pos("2026-12-05", 5000, { bills: 20 }); shift("2026-12-05", null, 5500); bdr("2026-12-05", 5500, 22);
  // 6: ties out once a revenue-share row is added
  pos("2026-12-06", 12000); shift("2026-12-06", null, 9000); manual("2026-12-06", 3000); bdr("2026-12-06", 9000);
  // 7: lump + channels on the same day must not double (channels win)
  pos("2026-12-07", 7000); shift("2026-12-07", null, 7000); shift("2026-12-07", "เงินสด", 7000);
  // 8: only the close total exists in branch_daily_revenue (no ledger row) — still compared
  pos("2026-12-08", 3000); bdr("2026-12-08", 3000);
  // 9: other branch / other month must not leak in
  const B2 = Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('rc2','RC2',?)").run(co).lastInsertRowid);
  db.prepare("INSERT INTO salesa_daily (branch_id, sale_date, nett, has_sales) VALUES (?,?,?,1)").run(B2, "2026-12-01", 999); pos("2026-11-30", 1);

  const rows = salesReconcile(B, "2026-12-01", "2026-12-31");
  const r = (d: string) => rows.find((x) => x.date === d)!;
  console.log("\nstatus per day:");
  ok("per-channel rows add up → match", r("2026-12-01").status === "match" && r("2026-12-01").close === 10000);
  ok("shift closed but no POS file → pos_missing", r("2026-12-02").status === "pos_missing" && r("2026-12-02").pos === null && /ANALYTICA/.test(r("2026-12-02").hint));
  ok("POS imported but no shift close → close_missing", r("2026-12-03").status === "close_missing" && r("2026-12-03").close === 0);
  ok("difference equal to the service charge is named", r("2026-12-04").status === "differ" && r("2026-12-04").diff === -700 && /service charge/.test(r("2026-12-04").hint));
  ok("ACCOUNTA higher than POS says so and flags the bill-count difference", r("2026-12-05").status === "differ" && r("2026-12-05").diff === 500 && /สูงกว่า POS/.test(r("2026-12-05").hint) && /จำนวนบิลต่างกัน/.test(r("2026-12-05").hint));
  ok("the shift close alone differs, but with the revenue-share row it ties out (hint says so)", r("2026-12-06").status === "differ" && /รายรับอื่น/.test(r("2026-12-06").hint));
  ok("lump + channel rows of one day are not counted twice", r("2026-12-07").close === 7000 && r("2026-12-07").status === "match");
  ok("a day with only the close total in branch_daily_revenue is compared", r("2026-12-08").status === "match");
  ok("other branches and other months do not leak in", rows.length === 8 && !rows.some((x) => x.date === "2026-11-30"));
  const s = summarizeRecon(rows);
  console.log("\nsummary:");
  ok("counts: 3 match, 1 POS missing, 1 shift missing, 3 differ", s.match === 3 && s.posMissing === 1 && s.closeMissing === 1 && s.differ === 3);
  // ── per payment type ──
  console.log("\nper payment type:");
  for (const n of ["เงินสด", "โอน", "บัตรเครดิต"]) db.prepare("INSERT INTO accounta_income_channels (branch_id, name) VALUES (?,?)").run(B, n);
  db.prepare("UPDATE salesa_daily SET payments_json = ? WHERE branch_id = ? AND sale_date = '2026-12-01'").run(JSON.stringify([{ name: "Cash", qty: 5, total: 4000 }, { name: "QR Payment", qty: 5, total: 6000 }]), B);
  pos("2026-12-09", 5000); db.prepare("UPDATE salesa_daily SET payments_json = ? WHERE branch_id = ? AND sale_date = '2026-12-09'").run(JSON.stringify([{ name: "Cash", qty: 3, total: 3000 }, { name: "GrabFood", qty: 2, total: 2000 }]), B);
  shift("2026-12-09", "เงินสด", 3500); shift("2026-12-09", "โอน", 1500); bdr("2026-12-09", 5000);
  ok("guess: same words across English POS names and Thai channels", ["Cash", "QR Payment", "Credit Card"].map((n) => guessChannel(n, ["เงินสด", "โอน", "บัตรเครดิต"], undefined).channel).join() === "เงินสด,โอน,บัตรเครดิต");
  ok("guess: a delivery app is not mistaken for the generic 'payment' word", guessChannel("GrabFood Payment", ["เงินสด", "โอน", "Grab"], undefined).channel === "Grab" && guessChannel("GrabFood", ["เงินสด", "โอน"], undefined).channel === null);
  ok("each card network goes to its own channel (JCB / Mastercard / VISA), not all to the first card channel", ["JCB Credit card", "Mastercard Credit card", "VISA Credit card", "Debit card"].map((n) => guessChannel(n, ["บัตรเครดิต VISA", "บัตรเครดิต Mastercard", "บัตรเครดิต JCB"], undefined).channel).join() === "บัตรเครดิต JCB,บัตรเครดิต Mastercard,บัตรเครดิต VISA,บัตรเครดิต VISA");
  ok("a saved pairing wins; '' means do not compare", guessChannel("Cash", ["เงินสด"], "โอน").channel === "โอน" && guessChannel("Cash", ["เงินสด"], "").how === "ignore");
  let pr = paymentReconcile(B, "2026-12-01", "2026-12-31");
  const d1 = pr.byDay.get("2026-12-01")!.groups, d9 = pr.byDay.get("2026-12-09")!.groups;
  ok("day 1: Cash→เงินสด 4,000 and QR Payment→โอน 6,000 both match", d1.length === 2 && d1.every((g) => g.state === "match") && d1.find((g) => g.label === "เงินสด")!.pos === 4000);
  ok("day 9: เงินสด differs by +500 (close 3,500 vs POS 3,000)", d9.find((g) => g.label === "เงินสด")!.state === "differ" && d9.find((g) => g.label === "เงินสด")!.diff === 500);
  ok("day 9: an unpaired POS payment (GrabFood) is listed on its own, never lost", d9.some((g) => g.state === "pos_only" && g.posNames.includes("GrabFood") && g.pos === 2000));
  ok("day 9: a channel only in the shift close shows as close-only (โอน 1,500)", d9.some((g) => g.label === "โอน" && g.state === "close_only" && g.close === 1500));
  ok("a day whose shift close has no channels says so", pr.byDay.get("2026-12-04") === undefined || pr.byDay.get("2026-12-04")!.closeHasChannels === false);
  setPaymentMap(B, "GrabFood", "", 1);
  pr = paymentReconcile(B, "2026-12-01", "2026-12-31");
  ok("'do not compare' removes that payment from the check", !pr.byDay.get("2026-12-09")!.groups.some((g) => g.posNames.includes("GrabFood")) && pr.names.find((n) => n.posName === "GrabFood")!.how === "ignore");
  setPaymentMap(B, "GrabFood", "โอน", 1);
  pr = paymentReconcile(B, "2026-12-01", "2026-12-31");
  ok("pairing GrabFood with โอน adds it there: POS โอน = 2,000 vs close 1,500", pr.byDay.get("2026-12-09")!.groups.find((g) => g.label === "โอน")!.pos === 2000);
  setPaymentMap(B, "GrabFood", null, 1);
  ok("forgetting the pairing goes back to the guess", paymentReconcile(B, "2026-12-01", "2026-12-31").names.find((n) => n.posName === "GrabFood")!.how === "none");
  console.log(`\n${failed ? "FAILED" : "all sales reconcile checks passed"}`);
  cleanup(); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); cleanup(); process.exit(1); });
