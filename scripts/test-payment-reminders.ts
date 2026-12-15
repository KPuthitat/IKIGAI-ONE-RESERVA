// Payment reminders (owner 2026-12-16): unpaid advance POs, bills falling due in 3 days, once-only claims.
// Run: node --import tsx scripts/test-payment-reminders.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-payment-reminders.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const R = await import("../src/lib/payment-reminders");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บริษัท ทดสอบ')").run().lastInsertRowid);
  const br = Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('t1','สาขาทดสอบ',?)").run(co).lastInsertRowid);
  const br2 = Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('t2','สาขาสอง',?)").run(co).lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('u','x','u','staff','active')").run().lastInsertRowid);
  let n = 0;
  const mkPo = (branch: number, terms: string | null, status: string, payStatus: string, total: number) => {
    n++;
    const pr = Number(db.prepare("INSERT INTO purchase_requests (pr_no,branch_id,kind,category,title,status,requested_by,total,pay_terms) VALUES (?,?,'opex','วัตถุดิบ','t',?,?,?,?)").run(`PR-${n}`, branch, status, u, total, terms).lastInsertRowid);
    db.prepare("INSERT INTO purchase_orders (po_no,pr_id,vendor_name,total,pay_status,issued_at) VALUES (?,?,?,?,?,?)").run(`PO-${n}`, pr, `ผู้ขาย ${n}`, total, payStatus, "2026-12-10 08:00:00");
    return pr;
  };
  const a = mkPo(br, "advance", "ordered", "pending", 1000);
  mkPo(br, "advance", "ordered", "paid", 2000);          // paid → not listed
  mkPo(br, "credit", "ordered", "pending", 3000);        // not advance
  mkPo(br, "advance", "cancelled", "pending", 4000);     // cancelled
  mkPo(br2, "advance", "ordered", "pending", 5000);

  console.log("unpaid advance POs");
  const all = R.listUnpaidAdvancePos();
  ok("lists only unpaid advance POs of live PRs (2)", all.length === 2 && all.every((p) => p.total === 1000 || p.total === 5000));
  ok("filters by branch", R.listUnpaidAdvancePos(br).length === 1 && R.listUnpaidAdvancePos(br)[0].prId === a);
  db.prepare("UPDATE purchase_orders SET pay_status = 'paid' WHERE pr_id = ?").run(a);
  ok("recording the payment removes it", R.listUnpaidAdvancePos(br).length === 0);

  console.log("claims");
  ok("first claim wins", R.claimReminder("k", 1, "2026-12-16") === true);
  ok("same day again is refused", R.claimReminder("k", 1, "2026-12-16") === false);
  ok("another day is a new claim", R.claimReminder("k", 1, "2026-12-17") === true);

  console.log("bills due soon");
  const bill = (vendor: string, due: string | null, pay: string, review = "confirmed") =>
    Number(db.prepare("INSERT INTO accounta_expenses (branch_id,bill_date,vendor_name,amount_total,payment_status,review_status,due_date) VALUES (?,?,?,?,?,?,?)").run(br, "2026-12-01", vendor, 500, pay, review, due).lastInsertRowid);
  const d1 = bill("due tomorrow", "2026-12-17", "unpaid");
  const d3 = bill("due in 3", "2026-12-19", "unpaid");
  bill("due in 4", "2026-12-20", "unpaid");
  bill("due today", "2026-12-16", "unpaid");
  bill("no due date (cycle)", null, "unpaid");
  bill("already paid", "2026-12-18", "paid");
  bill("draft", "2026-12-18", "unpaid", "draft");
  const soon = R.listBillsDueSoon("2026-12-16", 3);
  ok("only unpaid confirmed bills due in 1–3 days", soon.length === 2 && soon.map((b) => b.id).sort().join() === [d1, d3].sort().join());
  R.claimReminder("bill_due_soon", d1, "once");
  ok("a bill already announced is not repeated", R.listBillsDueSoon("2026-12-16", 3).map((b) => b.id).join() === String(d3));

  console.log("cards");
  const card = R.advancePoCard({ poNo: "PO-1", prNo: "PR-1", vendorName: "ผู้ขาย", total: 1234.5, branchName: "สาขา", prId: 1 }, true) as unknown as { altText: string };
  ok("reminder card is titled as waiting for payment", card.altText.includes("รอชำระ"));

  cleanup();
  if (failed) { console.error(`\n✗ ${failed} failed`); process.exit(1); }
  console.log("\n✓ ALL PASS");
})();
