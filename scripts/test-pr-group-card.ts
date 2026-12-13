// One combined purchase-request card (owner 2026-12-13). Run: node --import tsx scripts/test-pr-group-card.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-pr-group-card.db");
for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } }
fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const C = await import("../src/lib/pr-group-card");
  const P = await import("../src/lib/purchasing");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('c')").run().lastInsertRowid);
  const nama = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('nama','NAMA',?)").run(co).lastInsertRowid);
  const mgr = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('m','x','M','admin','active')").run().lastInsertRowid);
  const v = P.viewerOf({ id: mgr, role: "admin", adminBranchIds: [nama] });
  const cat = (db.prepare("SELECT name FROM accounta_categories WHERE active = 1 AND code = 'GD'").get() as { name: string }).name;
  const mk = (title: string) => P.createPr({ branchId: nama, category: cat, title, memoSkipReason: "ทดสอบ", overBudgetReason: "x", items: [{ description: "ไข่", qty: 2, unit: "แผง", unit_price: 100 }] } as never, v);
  const ids = [mk("วัตถุดิบ 1"), mk("วัตถุดิบ 2"), mk("วัตถุดิบ 3"), mk("วัตถุดิบ 4"), mk("วัตถุดิบ 5"), mk("วัตถุดิบ 6"), mk("วัตถุดิบ 7")];
  ok("creating a PR sends nothing and marks it unsent", ids.every((i) => P.getPr(i)!.lineSentAt === null));
  const prs = ids.map((i) => P.getPr(i)!);
  const card = JSON.stringify(C.prGroupFlex(prs, "https://x"));
  ok("one card names every PR", prs.every((p) => card.includes(p.prNo)));
  ok("only the first buttons carry a PR, the rest go through 'open all'", (card.match(/"label":"OPEN PR/g) ?? []).length === C.MAX_PR_BUTTONS && card.includes("OPEN ALL (2 MORE)"));
  ok("the card names the branch in English", card.includes("Branch: NAMA") && card.includes("Purchase Requests: 7") && card.includes("Awaiting approval") === false && card.includes("Draft"));
  const none = await C.sendPrsToGroup(ids, { allowed: () => true });
  ok("no LINE token → clear error, nothing marked", !none.ok && none.error === "no_line" && P.getPr(ids[0])!.lineSentAt === null);
  const denied = await C.sendPrsToGroup(ids, { allowed: () => false });
  ok("PRs the caller may not send are refused", !denied.ok && denied.error === "nothing_to_send");
  if (failed) process.exit(1); console.log("all passed");
})();
