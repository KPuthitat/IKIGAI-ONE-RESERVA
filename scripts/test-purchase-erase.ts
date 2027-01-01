// Erase a test PR/PO and renumber the next one. Run: node --import tsx scripts/test-purchase-erase.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-purchase-erase.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const E = await import("../src/lib/purchase-erase");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const code = (fn: () => unknown): string | null => { try { fn(); return null; } catch (e) { return e instanceof E.EraseError ? e.code : `other:${(e as Error).message}`; } };
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บริษัท ทดสอบ')").run().lastInsertRowid);
  const br = Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('t1','สาขาทดสอบ',?)").run(co).lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('u','x','u','super_admin','active')").run().lastInsertRowid);
  const mk = (n: string, refCode: string | null, refStatus = "issued") => {
    const pr = Number(db.prepare("INSERT INTO purchase_requests (pr_no,branch_id,kind,category,title,status,requested_by,total) VALUES (?,?,'opex','วัตถุดิบ','t','ordered',?,1000)").run(`PR-2027-${n}`, br, u).lastInsertRowid);
    db.prepare("INSERT INTO purchase_orders (po_no,pr_id,vendor_name,total) VALUES (?,?,?,1000)").run(`PO-2027-${n}`, pr, "ผู้ขาย");
    if (refCode) db.prepare("INSERT INTO transfer_refs (code,prefix,pr_id,branch_id,payee,amount,status,issued_by) VALUES (?,?,?,?,?,1000,?,?)").run(refCode, "PO", pr, br, "x", refStatus, u);
    return pr;
  };
  const t1 = mk("0001", "PO27010001"), real = mk("0002", "PO27010002");
  const paid = mk("0003", "PO27010003", "booked");

  ok("a reason of at least 5 characters is required", code(() => E.eraseTestPurchase(t1, "ทด", u)) === "reason_required");
  ok("a document with a booked transfer code cannot be erased", code(() => E.eraseTestPurchase(paid, "รายการทดสอบ", u)) === "money_moved");
  ok("unknown id is not found", code(() => E.eraseTestPurchase(9999, "รายการทดสอบ", u)) === "not_found");
  ok("number 0001 is taken while the test exists", code(() => E.renumberPurchase(real, 1, false)) === "number_taken");

  const r = E.eraseTestPurchase(t1, "รายการทดสอบ", u);
  ok("erase returns the numbers and the code count", r.prNo === "PR-2027-0001" && r.poNo === "PO-2027-0001" && r.refsErased === 1);
  ok("the PR, PO and code are gone", !db.prepare("SELECT 1 FROM purchase_requests WHERE id = ?").get(t1) && !db.prepare("SELECT 1 FROM purchase_orders WHERE pr_id = ?").get(t1) && !db.prepare("SELECT 1 FROM transfer_refs WHERE pr_id = ?").get(t1));
  const log = db.prepare("SELECT * FROM purchase_erasures").all() as Array<{ pr_no: string; reason: string; snapshot: string }>;
  ok("an erasure record with reason and snapshot is kept", log.length === 1 && log[0].pr_no === "PR-2027-0001" && log[0].reason === "รายการทดสอบ" && JSON.parse(log[0].snapshot).refs.length === 1);

  const n = E.renumberPurchase(real, 1, true);
  ok("0002 becomes 0001 (PR, PO) and its transfer code takes the lowest free number", n.prNo === "PR-2027-0001" && n.poNo === "PO-2027-0001" && n.codes[0] === "PO27010001");
  ok("the other document is untouched", (db.prepare("SELECT pr_no FROM purchase_requests WHERE id = ?").get(paid) as { pr_no: string }).pr_no === "PR-2027-0003");
  ok("a bad sequence is refused", code(() => E.renumberPurchase(real, 0, false)) === "bad_number");

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall purchase-erase checks passed");
})();
