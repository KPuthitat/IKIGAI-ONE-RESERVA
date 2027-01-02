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
  const items = [{ description: "ก", qty: 3, unit_price: 100 }, { description: "ค (เพิ่ม)", qty: 1, unit_price: 50 }];

  ok("a draft cannot be edited this way", code(() => P.approverEditPr(id, { items, note: "ปรับตามงบ" }, vOwner)) === "bad_status");
  P.submitPr(id, vMgr);
  ok("a reason is required", code(() => P.approverEditPr(id, { items, note: "สั้น" }, vOwner)) === "edit_note_required");
  ok("a branch admin who is not an approver cannot edit", code(() => P.approverEditPr(id, { items, note: "ปรับตามงบ" }, vMgr)) !== null);
  ok("an empty list is refused", code(() => P.approverEditPr(id, { items: [], note: "ปรับตามงบ" }, vOwner)) === "no_items");
  const pr = P.approverEditPr(id, { items, note: "ปรับตามงบ" }, vOwner);
  ok("lines and totals are replaced (300 + 50 = 350)", pr.total === 350 && pr.subtotal === 350 && P.listItems(id).length === 2 && P.listItems(id)[1].description === "ค (เพิ่ม)");
  ok("it stays waiting for approval", pr.status === "submitted");
  const log = P.listPrEdits(id);
  ok("the change is logged with before / after and the reason", log.length === 1 && log[0].oldTotal === 500 && log[0].newTotal === 350 && log[0].before.length === 2 && log[0].after[0].qty === 3 && log[0].note === "ปรับตามงบ" && log[0].editedByName === "owner");
  ok("editing clears the signatures already given", (db.prepare("SELECT COUNT(*) AS n FROM pr_approvals WHERE pr_id = ?").get(id) as { n: number }).n === 0);
  db.prepare("UPDATE purchase_requests SET status = 'approved' WHERE id = ?").run(id);
  ok("once approved the request can no longer be edited", code(() => P.approverEditPr(id, { items, note: "แก้ซ้ำหลังอนุมัติ" }, vOwner)) === "bad_status");
  cleanup();
  if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
  console.log("\nall pr-edit checks passed");
})();
