// ANALYTICA · เทียบสองสาขา (owner 2026-12-07): metric maths, who is ahead, the important-difference highlights, notes, and the real
// numbers end to end on a small POS data set.
// Run:  node --import tsx scripts/test-branch-compare.ts

import fs from "node:fs";
import path from "node:path";

const TMP = path.join(process.cwd(), "data", "test-branch-compare.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup();
fs.mkdirSync(path.dirname(TMP), { recursive: true });
process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const C = await import("../src/lib/branch-compare");
  const N = await import("../src/lib/branch-compare-notes");
  const Acc = await import("../src/lib/compare-access");
  const db = getDb();
  let passed = 0, failed = 0;
  const ok = (n: string, c: boolean) => { if (c) { passed++; console.log(`  ✓ ${n}`); } else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  console.log("\nmetric maths:");
  const hi = C.makeMetric("x", "x", "baht", 120, 100, { higherIsBetter: true });
  ok("gap and relative gap (a − b, ÷ b)", hi.diff === 20 && hi.diffPct === 20);
  ok("higher is better → the higher side wins", hi.winner === "a" && C.makeMetric("x", "x", "baht", 80, 100, { higherIsBetter: true }).winner === "b");
  ok("lower is better (discount, void) → the lower side wins", C.makeMetric("d", "d", "pct", 4, 9, { higherIsBetter: false }).winner === "a");
  ok("a metric without a 'better' direction has no winner", C.makeMetric("p", "p", "num", 3, 2).winner === null);
  ok("equal values tie", C.makeMetric("x", "x", "baht", 5, 5, { higherIsBetter: true }).winner === "tie");
  ok("missing data on one side: no gap, no winner (never treated as 0)", (() => { const m = C.makeMetric("x", "x", "baht", 100, null, { higherIsBetter: true }); return m.diff === null && m.diffPct === null && m.winner === null; })());
  ok("percentage metrics use a point gap, not a relative one", C.makeMetric("d", "d", "pct", 8, 5, { higherIsBetter: false }).diffPct === null && C.makeMetric("d", "d", "pct", 8, 5).diff === 3);
  ok("no division by zero", C.makeMetric("x", "x", "baht", 5, 0, { higherIsBetter: true }).diffPct === null);

  console.log("\nhighlights:");
  const A = { id: 1, name: "NAMA" }, B = { id: 2, name: "HYPO" };
  const grp = (metrics: ReturnType<typeof C.makeMetric>[]) => [{ key: "g", title: "g", blurb: "", metrics, details: [] }];
  const h1 = C.deriveHighlights(grp([
    C.makeMetric("avgBill", "ยอดต่อบิล", "baht", 350, 296, { higherIsBetter: true }),          // +18.2 % → worth a talk
    C.makeMetric("bills", "จำนวนบิล", "count", 100, 98, { higherIsBetter: true }),            // +2 % → noise
    C.makeMetric("disc", "ส่วนลดเฉลี่ย", "pct", 4, 9, { higherIsBetter: false }),             // 5 points → worth a talk
    C.makeMetric("void", "ยกเลิกบิล %", "pct", 1.0, 2.0, { higherIsBetter: false }),          // 1 point → noise
    C.makeMetric("top5", "เมนู Top 5 %", "pct", 70, 40)                                       // 30 points, no winner
  ]), A, B);
  ok("small differences are not highlighted (2 % and 1 point)", !h1.highlights.some((h) => h.key === "bills" || h.key === "void"));
  ok("a ≥ 10 % gap and a ≥ 3-point gap are", h1.highlights.some((h) => h.key === "avgBill") && h1.highlights.some((h) => h.key === "disc"));
  ok("the biggest gap comes first", h1.highlights[0].key === "top5");
  ok("the sentence names the better side and both values", (() => { const t = h1.highlights.find((h) => h.key === "avgBill")!; return t.winnerName === "NAMA" && t.text.includes("NAMA") && t.text.includes("฿350") && t.text.includes("฿296"); })());
  ok("lower-is-better: the side with the LOWER discount is the one named", h1.highlights.find((h) => h.key === "disc")!.winnerName === "NAMA" && h1.highlights.find((h) => h.key === "disc")!.text.includes("ต่ำกว่า"));
  ok("a descriptive gap names nobody as the winner", h1.highlights.find((h) => h.key === "top5")!.winnerName === null);
  ok("the summary says who leads in what, and flags the no-winner differences", h1.summary.some((s) => s.startsWith("NAMA เด่นกว่า")) && h1.summary.some((s) => s.includes("ไม่มีฝั่งที่")));
  ok("nothing important → a plain 'close' sentence", C.deriveHighlights(grp([C.makeMetric("a", "a", "baht", 100, 101, { higherIsBetter: true })]), A, B).summary[0].includes("ใกล้เคียงกัน"));
  ok("text metrics and missing data never produce a highlight", C.deriveHighlights(grp([C.makeMetric("t", "t", "text", null, null), C.makeMetric("m", "m", "baht", 100, null, { higherIsBetter: true })]), A, B).highlights.length === 0);

  console.log("\nperiods:");
  ok("a week is Monday–Sunday, whichever day is picked", (() => { const r = C.compareRange({ kind: "week", date: "2026-12-09" }, "2026-12-20"); return r.start === "2026-12-07" && r.end === "2026-12-13" && r.prevStart === "2026-11-30" && r.prevEnd === "2026-12-06"; })());
  ok("a Sunday belongs to the week that ends on it", C.compareRange({ kind: "week", date: "2026-12-13" }, "2026-12-20").start === "2026-12-07");
  ok("a finished month is compared whole, against the same days of the month before", (() => { const r = C.compareRange({ kind: "month", ym: "2026-11" }, "2026-12-20"); return r.start === "2026-11-01" && r.end === "2026-11-30" && r.prevStart === "2026-10-01" && r.prevEnd === "2026-10-30"; })());
  ok("the current month stops at today for BOTH branches (same window)", C.compareRange({ kind: "month", ym: "2026-12" }, "2026-12-10").end === "2026-12-10");
  ok("period query parsing: defaults to the current month; junk falls back", Acc.parsePeriod({}, "2026-12-07").key === "2026-12" && Acc.parsePeriod({ p: "month", m: "garbage" }, "2026-12-07").key === "2026-12" && Acc.parsePeriod({ p: "week", d: "2026-12-09" }, "2026-12-20").key === "2026-12-07");

  console.log("\nend to end on POS data:");
  const mkBranch = (slug: string) => Number(db.prepare("INSERT INTO branches (slug, name) VALUES (?, ?)").run(slug, slug.toUpperCase()).lastInsertRowid);
  const b1 = mkBranch("nama"), b2 = mkBranch("hypo"), b3 = mkBranch("empty");
  const day = (b: number, d: string, nett: number, bills: number, pax: number, discount = 0, voidAmt = 0) =>
    db.prepare("INSERT INTO salesa_daily (branch_id, sale_date, nett, gross, discount, bill_count, pax, void_amount, void_bill_count, has_sales) VALUES (?,?,?,?,?,?,?,?,?,1)")
      .run(b, d, nett, nett - discount, discount, bills, pax, voidAmt, voidAmt > 0 ? 1 : 0);
  // November 2026: NAMA 3 days × 10,000 (40 bills, 100 pax, 5 % discount); HYPO 2 days × 6,000 (30 bills, 50 pax)
  for (const d of ["2026-11-02", "2026-11-03", "2026-11-04"]) day(b1, d, 10000, 40, 100, -500, 0);
  for (const d of ["2026-11-02", "2026-11-03"]) day(b2, d, 6000, 30, 50, -1200, 300);
  // October (the previous period): NAMA 2 days × 8,000
  for (const d of ["2026-10-02", "2026-10-03"]) day(b1, d, 8000, 30, 80);
  const cmp = C.compareBranches({ id: b1, name: "NAMA" }, { id: b2, name: "HYPO" }, { kind: "month", ym: "2026-11" }, "2026-12-20");
  const sales = cmp.groups.find((g) => g.key === "sales")!;
  const mv = (g: typeof sales, k: string) => g.metrics.find((m) => m.key === k)!;
  ok("sales: nett, bills and selling days per branch", mv(sales, "nett").a === 30000 && mv(sales, "nett").b === 12000 && mv(sales, "bills").a === 120 && mv(sales, "bills").b === 60 && mv(sales, "days").a === 3 && mv(sales, "days").b === 2);
  ok("average bill = nett ÷ bills (250 vs 200), NAMA ahead", mv(sales, "avgBill").a === 250 && mv(sales, "avgBill").b === 200 && mv(sales, "avgBill").winner === "a");
  ok("average per selling day (10,000 vs 6,000)", mv(sales, "avgDay").a === 10000 && mv(sales, "avgDay").b === 6000);
  ok("growth vs October is computed per branch (NAMA +87.5 %, HYPO has no October → no value)", mv(sales, "growth").a === 87.5 && mv(sales, "growth").b === null);
  const guests = cmp.groups.find((g) => g.key === "guests")!;
  ok("guests: people per bill and spend per head", mv(guests, "party").a === 2.5 && mv(guests, "party").b === 1.67 && mv(guests, "perHead").a === 100 && mv(guests, "perHead").b === 120);
  const quality = cmp.groups.find((g) => g.key === "quality")!;
  ok("void amount: the branch with less is ahead", mv(quality, "voidAmount").a === 0 && mv(quality, "voidAmount").b === 600 && mv(quality, "voidAmount").winner === "a");
  ok("every group is present", cmp.groups.map((g) => g.key).join() === "sales,guests,quality,channels,rhythm,menu");
  ok("both branches report data; the range label is the month", cmp.a.hasData && cmp.b.hasData && cmp.range.start === "2026-11-01" && cmp.range.end === "2026-11-30");
  ok("highlights mention the average-bill gap", cmp.highlights.some((h) => h.key === "avgBill"));

  const empty = C.compareBranches({ id: b1, name: "NAMA" }, { id: b3, name: "EMPTY" }, { kind: "month", ym: "2026-11" }, "2026-12-20");
  const es = empty.groups.find((g) => g.key === "sales")!;
  ok("a branch without data shows null (not 0) and has no winner", !empty.b.hasData && mv(es, "nett").b === null && mv(es, "nett").winner === null && mv(es, "avgBill").b === null);
  ok("…and the other side is still reported", mv(es, "nett").a === 30000);
  const ch = cmp.groups.find((g) => g.key === "channels")!;
  ok("channel/menu detail tables exist even with no breakdown data (empty, not broken)", Array.isArray(ch.details) && ch.details.length === 3);

  console.log("\nnotes:");
  const user = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('u','x','พี่หมอ','admin','active')").run().lastInsertRowid);
  const scope = { a: b1, b: b2, kind: "month" as const, key: "2026-11" };
  N.saveNote(scope, "avgBill", "NAMA เสิร์ฟเซ็ตคู่ ทำให้ยอดต่อบิลสูง", user);
  ok("a note is saved against the pair, period and parameter", N.listNotes(scope).length === 1 && N.listNotes(scope)[0].paramKey === "avgBill" && N.listNotes(scope)[0].updatedByName === "พี่หมอ");
  ok("the pair is order-insensitive (right/left swapped sees the same note)", N.listNotes({ ...scope, a: b2, b: b1 }).length === 1);
  N.saveNote(scope, "avgBill", "แก้ข้อความ", user);
  ok("saving again updates in place", N.listNotes(scope).length === 1 && N.listNotes(scope)[0].note === "แก้ข้อความ");
  ok("another period has none", N.listNotes({ ...scope, key: "2026-10" }).length === 0 && N.listNotes({ ...scope, kind: "week", key: "2026-11-02" }).length === 0);
  N.saveNote(scope, N.OVERALL, "ภาพรวม: ดูเรื่องเซ็ตคู่", user);
  ok("an overall note sits beside the per-parameter ones", N.listNotes(scope).length === 2);
  N.saveNote(scope, "avgBill", "   ", user);
  ok("a blank note deletes it", N.listNotes(scope).length === 1);

  console.log("\naccess:");
  const staff = { role: "admin" as const, branches: [{ id: b1, name: "NAMA" }] as never };
  ok("a non-super-admin may compare only the branches they belong to", Acc.comparableBranches(staff).map((x) => x.id).join() === String(b1));
  ok("a super admin sees every branch", Acc.comparableBranches({ role: "super_admin", branches: [] as never }).length >= 3);

  db.close?.();
  cleanup();
  console.log(`\n${failed === 0 ? "all branch-compare checks passed" : `${failed} FAILED`} (${passed} passed)`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error(e); cleanup(); process.exit(1); });
