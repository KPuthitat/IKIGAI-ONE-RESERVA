// A new draft PR is announced to the branch's purchasing group(s) (owner 2026-12-12). Run: node --import tsx scripts/test-purchasing-draft-notify.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-draft-notify.db");
for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } }
fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const N = await import("../src/lib/purchase-notify");
  const P = await import("../src/lib/purchasing");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('c')").run().lastInsertRowid);
  const nama = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('nama','NAMA',?)").run(co).lastInsertRowid);
  const hypo = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('hypo','HYPO',?)").run(co).lastInsertRowid);
  const mgr = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('m','x','M','admin','active')").run().lastInsertRowid);
  db.prepare("INSERT INTO owl_purchasing_branches (group_id, branch_id, set_by) VALUES ('Cgroup-nama', ?, ?)").run(nama, mgr);
  ok("the purchasing groups of a branch are only its own", N.purchasingGroupsOfBranch(nama).join() === "Cgroup-nama" && N.purchasingGroupsOfBranch(hypo).length === 0);
  const v = P.viewerOf({ id: mgr, role: "admin", adminBranchIds: [nama] });
  const cat = (db.prepare("SELECT name FROM accounta_categories WHERE active = 1 AND code = 'GD'").get() as { name: string }).name;
  const id = P.createPr({ branchId: nama, category: cat, title: "วัตถุดิบเพิ่มเติม", memoSkipReason: "ทดสอบ", overBudgetReason: "x", items: [{ description: "ผัก", qty: 1, unit_price: 100 }] }, v);
  const lines = N.prNoticeLines(P.getPr(id)!);
  ok("the draft card carries the PR no., title and total", lines[0].includes("NAMA") && lines.some((l) => l.includes("วัตถุดิบเพิ่มเติม")) && lines.some((l) => l.includes("100")));
  ok("notifying without a LINE token is a quiet no-op", (() => { try { N.notifyPurchasingDraft(P.getPr(id)!); return true; } catch { return false; } })());
  if (failed) process.exit(1); console.log("all passed");
})();
