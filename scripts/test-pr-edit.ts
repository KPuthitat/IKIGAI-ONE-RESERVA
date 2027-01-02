// An approver edits the lines of a PR that is waiting for approval. Run: node --import tsx scripts/test-pr-edit.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-pr-edit.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const P = await import("../src/lib/purchasing");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const code = (fn: () => unknown): string | null => { try { fn(); return null; } catch (e) { return e instanceof P.PurchasingError ? e.code : `other:${(e as Error).message}`; } };
  db.prepare("INSERT OR REPLACE INTO purchasing_settings (key, value) VALUES ('quotes_required', '0')").run();
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บ')").run().lastInsertRowid);
  const br = Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('b','B',?)").run(co).lastInsertRowid);
  const mk = (u: string, role: string) => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES (?,?,?,?,'active')").run(u, "x", u, role).lastInsertRowid);
  const owner = mk("owner", "super_admin"), mgr = mk("mgr", "admin");
  db.prepare("INSERT INTO user_branches (user_id, branch_id, is_admin) VALUES (?,?,1)").run(mgr, br);
  const vOwner = P.viewerOf({ id: owner, role: "super_admin", adminBranchIds: [] }), vMgr = P.viewerOf({ id: mgr, role: "admin", adminBranchIds: [br] });
  db.prepare("INSERT INTO pr_approval_tiers (account_id, up_to, rule) VALUES (NULL, NULL, 'one_exec')").run();
  const opex = (db.prepare("SELECT name FROM accounta_categories WHERE active = 1 AND name != 'CapEx' LIMIT 1").get() as { name: string }).name;
  const id = P.createPr({ branchId: br, category: opex, title: "ของใช้", neededDate: "2027-02-01", vatRate: 0, items: [{ description: "ก", qty: 2, unit_price: 100 }, { description: "ข", qty: 1, unit_price: 300 }], memoSkipReason: "ทดสอบ ไม่ทำ Memo", overBudgetReason: "ทดสอบ" }, vMgr);
  const base = { branchId: br, category: opex, title: "ของใช้", neededDate: "2027-02-01", vatRate: 0, overBudgetReason: "ทดสอบ" };
  const edit = (title: string, qty: number, price: number, extra: Record<string, unknown> = {}) => ({ ...base, title, items: [{ description: "ก", qty, unit_price: price }], ...extra });
  const stranger = P.viewerOf({ id: mk("x", "staff"), role: "staff", adminBranchIds: [] });

  ok("a draft cannot be edited this way", code(() => P.editPr(id, edit("ใหม่", 1, 100), "ปรับตามงบ", vOwner)) === "bad_status");
  P.submitPr(id, vMgr);
  ok("a reason is required", code(() => P.editPr(id, edit("ใหม่", 1, 100), "สั้น", vOwner)) === "edit_note_required");
  ok("someone unrelated cannot edit", code(() => P.editPr(id, edit("ใหม่", 1, 100), "ปรับตามงบ", stranger)) === "forbidden");
  const r1 = P.editPr(id, edit("ของใช้ (แก้)", 3, 100, { vendorName: "ร้านใหม่", reason: "เพิ่ม" }), "ผู้ขอแก้เอง", vMgr);
  ok("the requester edits everything while it waits (title, vendor, lines); 3 × 100 = 300", r1.pr.title === "ของใช้ (แก้)" && r1.pr.vendorName === "ร้านใหม่" && r1.pr.total === 300 && r1.oldTotal === 500 && r1.pr.status === "submitted");
  ok("the log names the changed fields and the reason", (() => { const l = P.listPrEdits(id)[0]; return l.fields.includes("ชื่อเรื่อง") && l.fields.includes("ผู้ขาย") && l.fields.includes("รายการสินค้า") && l.note === "ผู้ขอแก้เอง" && l.before.length === 2 && l.after.length === 1; })());
  const r2 = P.editPr(id, edit("ของใช้ (แก้)", 4, 100, { vendorName: "ร้านใหม่" }), "ปรับตามงบ", vOwner);
  ok("an approver edits too", r2.pr.total === 400);
  ok("editing clears the signatures already given", (db.prepare("SELECT COUNT(*) AS n FROM pr_approvals WHERE pr_id = ?").get(id) as { n: number }).n === 0);

  // approved + a PO
  db.prepare("UPDATE purchase_requests SET status = 'ordered' WHERE id = ?").run(id);
  db.prepare("INSERT INTO purchase_orders (po_no, pr_id, vendor_name, total) VALUES ('PO-T-1', ?, 'ร้านใหม่', 400)").run(id);
  const low = P.editPr(id, edit("ของใช้ (แก้)", 2, 100, { vendorName: "ร้านสาม", neededDate: "2027-02-05" }), "ลดจำนวน", vMgr);
  const po = db.prepare("SELECT vendor_name, total, expected_date FROM purchase_orders WHERE pr_id = ?").get(id) as { vendor_name: string; total: number; expected_date: string };
  ok("after approval the requester may lower it and the PO follows (vendor, total, date)", low.pr.total === 200 && po.vendor_name === "ร้านสาม" && po.total === 200 && po.expected_date === "2027-02-05" && low.pr.status === "ordered");
  ok("after approval the requester may NOT raise the amount", code(() => P.editPr(id, edit("ของใช้ (แก้)", 5, 100, { vendorName: "ร้านสาม" }), "เพิ่มจำนวน", vMgr)) === "raise_needs_approver");
  ok("the failed raise left everything as it was", P.getPr(id)!.total === 200);
  const up = P.editPr(id, edit("ของใช้ (แก้)", 5, 100, { vendorName: "ร้านสาม" }), "เพิ่มจำนวน", vOwner);
  ok("someone who may approve the new amount can raise it", up.pr.total === 500);

  // locks
  db.prepare("UPDATE purchase_orders SET received_at = datetime('now') WHERE pr_id = ?").run(id);
  ok("received goods lock the request", code(() => P.editPr(id, edit("x", 1, 1, { vendorName: "ร้านสาม" }), "แก้หลังรับของ", vOwner)) === "edit_locked" && P.editLock(id) !== null);
  db.prepare("UPDATE purchase_orders SET received_at = NULL, pay_status = 'paid' WHERE pr_id = ?").run(id);
  ok("payment locks the request", P.editLock(id) === "ชำระเงินแล้ว แก้ไขไม่ได้");
  db.prepare("UPDATE purchase_orders SET pay_status = 'pending' WHERE pr_id = ?").run(id);
  ok("before payment it is editable", P.editLock(id) === null);
  cleanup();
  if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
  console.log("\nall pr-edit checks passed");
})();
