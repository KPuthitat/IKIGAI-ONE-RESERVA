// OT approval scope (owner 2026-12-09). Run: node --import tsx scripts/test-ot-scope.ts
import { otBranchAllowed, otBranchClause } from "../src/lib/ot-scope";
type S = Parameters<typeof otBranchAllowed>[0];
let failed = 0;
const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
const nama: S = { role: "admin", adminBranchIds: [1] }, hypo: S = { role: "admin", adminBranchIds: [2] };
const both: S = { role: "admin", adminBranchIds: [1, 2] }, sup: S = { role: "super_admin", adminBranchIds: [] };
ok("admin of branch 1 may decide branch 1's OT", otBranchAllowed(nama, 1));
ok("admin/executive of another branch may NOT decide it", !otBranchAllowed(hypo, 1));
ok("an admin of both branches may decide either", otBranchAllowed(both, 1) && otBranchAllowed(both, 2));
ok("super_admin may decide any branch", otBranchAllowed(sup, 1) && otBranchAllowed(sup, 99));
ok("a record with no branch is visible to every admin", otBranchAllowed(hypo, null));
ok("super_admin list is not restricted", otBranchClause(sup) === null);
const c = otBranchClause(nama)!;
ok("an admin's list is limited to their branch ids (+ unassigned)", c.params.length === 1 && c.params[0] === 1 && c.sql.includes("IN (?)"));
ok("an admin with no branches only sees unassigned rows", otBranchClause({ role: "admin", adminBranchIds: [] })!.sql.includes("IS NULL"));
if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log("OT scope: all passed");
