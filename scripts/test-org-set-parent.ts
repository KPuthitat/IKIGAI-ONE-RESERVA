// Org chart "move" (owner 2026-12-17): drag a box under a boss / to the top replaces its bosses; self and cycles are refused.
// Run: node --import tsx scripts/test-org-set-parent.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-org-set-parent.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const O = await import("../src/lib/org-chart");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('c')").run().lastInsertRowid);
  const br = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('b','B',?)").run(co).lastInsertRowid);
  const other = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('o','O',?)").run(co).lastInsertRowid);
  const mk = (n: string) => { const id = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES (?, 'x', ?, 'staff','active')").run(n, n).lastInsertRowid); db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?, ?)").run(id, br); return id; };
  const [a, b, c, d] = [mk("a"), mk("b"), mk("c"), mk("d")];
  const na = O.addOrgPlacement(br, a, null)!, nb = O.addOrgPlacement(br, b, na)!, nc = O.addOrgPlacement(br, c, nb)!, nd = O.addOrgPlacement(br, d, na)!;
  const parentsOf = (n: number) => (O.listBranchOrgPlacements(br).find((p) => p.nodeId === n)?.parentNodeIds ?? []).slice().sort().join();

  ok("moving under another boss replaces the old boss", O.setOrgParent(br, nc, nd) === null && parentsOf(nc) === String(nd));
  ok("a box with two bosses ends with only the new one", (O.addOrgParent(br, nc, na), parentsOf(nc) === [na, nd].sort().join()) && O.setOrgParent(br, nc, nb) === null && parentsOf(nc) === String(nb));
  ok("moving to the top clears every boss", O.setOrgParent(br, nc, null) === null && parentsOf(nc) === "");
  ok("under itself is refused", O.setOrgParent(br, na, na) === "self");
  ok("under its own subordinate is refused as a cycle", O.setOrgParent(br, na, nb) === "cycle" && parentsOf(na) === "");
  ok("the refused move changes nothing", parentsOf(nb) === String(na));
  ok("a boss from another branch is refused", O.setOrgParent(br, nc, O.addOrgPlacement(other, a, null) ?? 999999) === "manager_not_on_chart");
  ok("an unknown box is refused", O.setOrgParent(br, 999999, null) === "not_on_chart");

  cleanup();
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log("all passed");
})();
