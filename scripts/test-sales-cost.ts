// ANALYTICA × ACCOUNTA joint analysis: per-day sales vs goods + labour, weekday pattern, break-even, findings. Run: node --import tsx scripts/test-sales-cost.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-sales-cost.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const A = await import("../src/lib/accounta-db");
  const { salesCostMonth } = await import("../src/lib/sales-cost-analysis");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const near = (a: number | null, b: number, t = 0.6) => a != null && Math.abs(a - b) <= t;
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บ.ทดสอบ')").run().lastInsertRowid);
  const B = Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('sc','SC',?)").run(co).lastInsertRowid);
  const cat = (code: string) => (A.listCategories().find((c) => c.code === code) as { name: string }).name;
  const GD = cat("GD"), LB = cat("LB");
  const exp = (d: string, c: string, amt: number, fixed = 0) => db.prepare("INSERT INTO accounta_expenses (branch_id, company_id, bill_date, category, amount_total, review_status, is_fixed) VALUES (?,?,?,?,?, 'confirmed', ?)").run(B, co, d, c, amt, fixed);
  const sale = (d: string, amt: number, bills: number) => { db.prepare("INSERT INTO branch_daily_revenue (branch_id, date, revenue, bill_count, source) VALUES (?,?,?,?, 'shift_close')").run(B, d, amt, bills); };
  // 2026-11: Mon 2, Tue 3, … ; two Mondays strong, two Tuesdays weak; labour each day 1,000 (a bill dated that day)
  const set: Array<[string, number, number, number]> = [["2026-11-02", 10000, 100, 3000], ["2026-11-03", 3000, 40, 1000], ["2026-11-09", 12000, 120, 3600], ["2026-11-10", 2000, 25, 600]];
  for (const [d, s, b, g] of set) { sale(d, s, b); exp(d, GD, g); exp(d, LB, 1000); }
  exp("2026-11-05", cat("RT") ?? "ค่าเช่า", 6000, 1);
  const m = salesCostMonth(B, "2026-11", "2026-11-12");
  const day = (d: string) => m.days.find((x) => x.date === d)!;
  console.log("\nper day:");
  ok("a day's sales, goods and labour sit on that day", day("2026-11-02").sales === 10000 && day("2026-11-02").cog === 3000 && day("2026-11-02").col === 1000 && day("2026-11-02").margin === 6000);
  ok("days that have not happened yet are not analysed", m.days.length === 12 && !m.days.some((x) => x.date > "2026-11-12"));
  ok("bill count comes with the day", day("2026-11-03").bills === 40);
  console.log("\nweekday pattern:");
  const mon = m.weekdays.find((w) => w.weekday === 1)!, tue = m.weekdays.find((w) => w.weekday === 2)!;
  ok("Monday average sales 11,000 over 2 days; Tuesday 2,500", mon.days === 2 && mon.avgSales === 11000 && tue.avgSales === 2500);
  ok("labour % by weekday: Monday 1,000÷11,000 ≈ 9.1%, Tuesday 1,000÷2,500 = 40%", near(mon.colPct, 9.09) && near(tue.colPct, 40));
  ok("average ticket: Monday (10,000+12,000)÷(100+120) = 100", mon.avgTicket === 100);
  ok("weekdays are listed Monday first, Sunday last", m.weekdays[0].weekday === 1 && m.weekdays[6].weekday === 0);
  console.log("\ntotals + break-even:");
  ok("totals: sales 27,000, goods 8,200, labour 4,000", m.totals.sales === 27000 && m.totals.cog === 8200 && m.totals.col === 4000);
  ok("break-even per day uses labour per elapsed day + the fixed bill spread over the month, over (1 − variable share)", m.breakEven.daily != null && near(m.breakEven.daily, (4000 / 12 + 6000 / 30) / (1 - 8200 / 27000), 1.5));
  ok("every selling day here (≥ 2,000) is above the break-even of about 765, so none is counted below", m.breakEven.daysBelow === 0 && m.breakEven.daysCounted === 4);
  console.log("\nfindings:");
  ok("says which weekday sells best and worst", m.insights.some((t) => /จันทร์/.test(t) && /ขายดีที่สุด/.test(t) && /อังคาร/.test(t)));
  ok("flags the weekday whose labour is over the target (Tuesday 40%)", m.insights.some((t) => /ค่าแรงสูงกว่าเป้า/.test(t) && /อังคาร/.test(t)));
  ok("mentions the break-even sales per day", m.insights.some((t) => /คุ้มทุน/.test(t)));
  const noLab = salesCostMonth(B, "2026-12", "2026-12-12");
  ok("a month with no data says so instead of inventing findings", noLab.insights.length === 1 && /ไม่พอ/.test(noLab.insights[0]));
  console.log(`\n${failed ? "FAILED" : "all sales-cost checks passed"}`);
  cleanup(); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); cleanup(); process.exit(1); });
