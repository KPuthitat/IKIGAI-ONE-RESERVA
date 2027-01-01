// Approval cards: the branch is in the header; one-by-one notices only reach the levels set to be notified (owner 2027-01-02).
// Run: node --import tsx scripts/test-approval-notify.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-approval-notify.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const P = await import("../src/lib/purchasing");
  const A = await import("../src/lib/pr-authority");
  const { DEFAULT_POLICY } = await import("../src/lib/doa-policy");
  const { noticeFlex } = await import("../src/lib/special-duty-notify");
  const { EVENTS } = await import("../src/lib/line-routing");
  const db = getDb();
  db.prepare("INSERT OR REPLACE INTO purchasing_settings (key, value) VALUES ('quotes_required', '0')").run();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('c')").run().lastInsertRowid);
  const nama = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('nama','NAMA',?)").run(co).lastInsertRowid);
  const mk = (u: string, role: string, extra = "") => Number(db.prepare(`INSERT INTO users (username,password_hash,display_name,role,status${extra ? "," + extra.split("=")[0] : ""}) VALUES (?,?,?,?,'active'${extra ? ",1" : ""})`).run(u, "x", u, role).lastInsertRowid);
  const top = mk("ceo", "admin", "is_top_exec=1"), am = mk("am", "staff"), req = mk("req", "admin");
  db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?, ?)").run(req, nama);
  db.prepare("INSERT INTO pr_approver_positions (branch_id, user_id, position) VALUES (?,?,?)").run(nama, am, "am");
  const gd = (db.prepare("SELECT name FROM accounta_categories WHERE active = 1 AND code = 'GD'").get() as { name: string }).name;
  const v = P.viewerOf({ id: req, role: "admin", adminBranchIds: [nama] });
  const id = P.createPr({ branchId: nama, category: gd, title: "ของ", memoSkipReason: "ทดสอบ", overBudgetReason: "x", items: [{ description: "ของ", qty: 1, unit: "ชิ้น", unit_price: 800 }] } as never, v);
  db.prepare("UPDATE purchase_requests SET status = 'submitted' WHERE id = ?").run(id);

  A.putSetting("doa_policy", JSON.stringify(DEFAULT_POLICY));   // the owner's policy: an AM may sign up to 10,000 alone
  const eligible = A.approvalState(id).eligible.map((e) => e.id);
  ok("both the CEO and the AM may approve an 800 baht PR", eligible.includes(top) && eligible.includes(am));
  ok("default levels are the executives only", A.approvalNotifyLevels().join() === "top,exec");
  const only = A.notifiableApprovers(id).map((e) => e.id);
  ok("by default only the executive is told one by one, not the AM", only.includes(top) && !only.includes(am));
  A.setApprovalNotifyLevels(["am"]);
  const am2 = A.notifiableApprovers(id).map((e) => e.id);
  ok("setting the AM level tells the AM and no longer the CEO", am2.includes(am) && !am2.includes(top));
  A.setApprovalNotifyLevels([]);
  ok("no level set → nobody is told one by one (the group still is)", A.notifiableApprovers(id).length === 0);
  const card = noticeFlex({ title: "มีใบขอซื้อรออนุมัติ", subtitle: "สาขา NAMA", lines: ["x"], url: "https://x", button: "เปิด" });
  ok("the card header carries the branch", JSON.stringify(card).includes("สาขา NAMA"));
  ok("the purchasing-group event is registered for routing", EVENTS.some((e) => e.key === "pr.approval.purchasing"));
  cleanup();
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
})();
