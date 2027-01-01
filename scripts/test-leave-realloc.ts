// Moving an approved unpaid leave onto another leave type with balance left. Run: node --import tsx scripts/test-leave-realloc.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-leave-realloc.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const L = await import("../src/lib/leave-realloc");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const err = (fn: () => unknown) => { try { fn(); return ""; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
  const admin = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employment_type) VALUES ('a','x','แอดมิน','admin','active','ft')").run().lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employment_type,hire_date) VALUES ('u','x','พนักงาน','staff','active','ft','2024-01-01')").run().lastInsertRowid);
  const lv = (type: string, d: string, days: number, status = "approved") => Number(db.prepare("INSERT INTO leave_requests (user_id, type, date_from, date_to, days, status) VALUES (?, ?, ?, ?, ?, ?)").run(u, type, d, d, days, status).lastInsertRowid);

  const a = lv("unpaid", "2026-12-08", 1);
  const opts = L.reallocOptions(u, 1, "2026");
  ok("annual leave is offered while it has balance; unpaid is not", opts.some((o) => o.code === "annual") && !opts.some((o) => o.code === "unpaid"));
  ok("sick leave is never offered or accepted", !opts.some((o) => o.code === "sick") && err(() => L.reallocateUnpaid(a, "sick", admin, "")) === "bad_type");
  const pend = lv("unpaid", "2026-12-09", 1, "pending");
  ok("a pending request cannot be moved unless approving it now", err(() => L.reallocateUnpaid(pend, "personal", admin, "")) === "bad_status");
  L.reallocateUnpaid(pend, "personal", admin, "", { pending: true });
  ok("approving a pending unpaid leave as personal leave changes its type", (db.prepare("SELECT type FROM leave_requests WHERE id = ?").get(pend) as { type: string }).type === "personal");
  ok("only unpaid leave can be moved", err(() => L.reallocateUnpaid(lv("personal", "2026-12-10", 1), "annual", admin, "")) === "not_unpaid");
  ok("a type outside personal/annual is refused", err(() => L.reallocateUnpaid(a, "maternity", admin, "")) === "bad_type");
  L.reallocateUnpaid(a, "annual", admin, "ยังเหลือพักร้อน");
  const r = db.prepare("SELECT type, decision_note FROM leave_requests WHERE id = ?").get(a) as { type: string; decision_note: string };
  ok("moved: the type is now annual and the note says why", r.type === "annual" && r.decision_note.includes("จัดสรรจากลาไม่รับค่าจ้างเป็นลาพักร้อน"));
  ok("already moved → no longer unpaid", err(() => L.reallocateUnpaid(a, "annual", admin, "")) === "not_unpaid");
  // exhaust annual (6 days/yr): 5 more approved days leave 0 — a new unpaid day cannot move there
  for (let i = 0; i < 5; i++) lv("annual", `2026-11-0${i + 1}`, 1);
  const b = lv("unpaid", "2026-12-15", 1);
  ok("annual exhausted → not offered, move refused", !L.reallocOptions(u, 1, "2026").some((o) => o.code === "annual") && err(() => L.reallocateUnpaid(b, "annual", admin, "")) === "no_balance");
  db.prepare("INSERT INTO payroll_periods (cycle, period_start, period_end, pay_date, status) VALUES ('monthly','2026-12-01','2026-12-31','2027-01-05','finalized')").run();
  ok("a finalized pay period blocks the move", err(() => L.reallocateUnpaid(b, "personal", admin, "")) === "period_finalized");
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
