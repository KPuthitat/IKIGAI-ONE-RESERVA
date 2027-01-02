// A staff member keys purchase requests in a supervisor's place only after the supervisor acknowledged it (PIN), for one
// Bangkok day and one branch, material category only, own PRs only (owner 2026-12-05).
// Run:  node --import tsx scripts/test-pr-delegation.ts

import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";

const TMP = path.join(process.cwd(), "data", "test-pr-delegation.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup();
fs.mkdirSync(path.dirname(TMP), { recursive: true });
process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const D = await import("../src/lib/pr-delegation");
  const P = await import("../src/lib/purchasing");
  const N = await import("../src/lib/purchase-notify");
  const db = getDb();
  let passed = 0, failed = 0;
  const ok = (n: string, c: boolean) => { if (c) { passed++; console.log(`  ✓ ${n}`); } else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const throwsCode = (fn: () => unknown, code: string) => { try { fn(); return false; } catch (e) { return (e as { code?: string }).code === code; } };

  const mkBranch = (slug: string) => Number(db.prepare("INSERT INTO branches (slug, name) VALUES (?, ?)").run(slug, slug.toUpperCase()).lastInsertRowid);
  const B1 = mkBranch("b1"), B2 = mkBranch("b2");
  const mkUser = (name: string, role: string, extra: { pin?: string; manager?: number | null; branches?: Array<[number, number]>; cLevel?: number } = {}) => {
    const id = Number(db.prepare("INSERT INTO users (username, password_hash, display_name, role, status, pin_hash, reports_to_user_id, is_c_level) VALUES (?,?,?,?, 'active', ?, ?, ?)")
      .run(name, "x", name, role, extra.pin ? bcrypt.hashSync(extra.pin, 4) : null, extra.manager ?? null, extra.cLevel ?? 0).lastInsertRowid);
    for (const [b, isAdmin] of extra.branches ?? []) db.prepare("INSERT OR REPLACE INTO user_branches (user_id, branch_id, is_admin) VALUES (?,?,?)").run(id, b, isAdmin);
    return id;
  };
  const boss = mkUser("boss", "admin", { pin: "1234", branches: [[B1, 1]] });
  const otherAdmin = mkUser("other-admin", "admin", { pin: "4321", branches: [[B1, 1]] });
  const b2Admin = mkUser("b2-admin", "admin", { pin: "1111", branches: [[B2, 1]] });
  const nong = mkUser("nong", "staff", { manager: boss, branches: [[B1, 0], [B2, 0]] });
  const nongNoMgr = mkUser("nong2", "staff", { branches: [[B1, 0]] });
  const outsider = mkUser("outsider", "staff", { branches: [[B2, 0]] });
  db.prepare("INSERT OR IGNORE INTO accounta_categories (code, name) VALUES ('GD', 'ต้นทุนสินค้า/วัตถุดิบ')").run();
  db.prepare("INSERT OR IGNORE INTO accounta_categories (name) VALUES ('ค่าใช้จ่ายอื่น')").run();
  const GD = (db.prepare("SELECT name FROM accounta_categories WHERE code = 'GD'").get() as { name: string }).name;
  const viewer = (id: number, role: "staff" | "admin", adminB: number[]) => P.viewerOf({ id, role, adminBranchIds: adminB });
  const pr = (category = GD) => ({ branchId: B1, category, title: "วัตถุดิบ", memoSkipReason: "ทดสอบ ไม่ทำ Memo", items: [{ description: "ไข่", qty: 10, unit: "แผง", unit_price: 100 }] });

  console.log("\nwithout an acknowledgement:");
  ok("a staff member cannot key a PR", throwsCode(() => P.createPr(pr(), viewer(nong, "staff", [])), "forbidden"));
  ok("…and holds no delegation", D.activeDelegation(nong, B1) === null && D.delegatedBranchIds(nong).length === 0);

  console.log("\nasking:");
  ok("the person is asked through their direct manager when that manager can supervise the branch", D.supervisorCandidates(nong, B1).map((c) => c.id).join() === String(boss));
  const anyAdmins = D.supervisorCandidates(nongNoMgr, B1).map((c) => c.id).sort().join();
  ok("without a manager every supervisor of the branch is asked", anyAdmins === [boss, otherAdmin].sort().join());
  ok("a user who is not a member of the branch cannot ask", throwsCode(() => D.requestDelegation(outsider, B1), "forbidden"));
  const req = D.requestDelegation(nong, B1, "หัวหน้าลาป่วย");
  ok("a request is created pending", req.delegation.status === "pending" && req.delegation.delegateName === "nong");
  ok("only one open request per person and branch", throwsCode(() => D.requestDelegation(nong, B1), "already_pending"));
  ok("still no right to key while pending", throwsCode(() => P.createPr(pr(), viewer(nong, "staff", [])), "forbidden"));
  ok("the supervisor sees it in their pending list", D.pendingForSupervisor(boss).some((d) => d.id === req.delegation.id));
  ok("a supervisor of another branch does not", !D.pendingForSupervisor(b2Admin).some((d) => d.id === req.delegation.id));

  console.log("\nacknowledging:");
  ok("a wrong PIN is refused", throwsCode(() => D.acknowledgeDelegation(req.delegation.id, boss, "9999"), "bad_pin"));
  ok("an admin of another branch cannot acknowledge", throwsCode(() => D.acknowledgeDelegation(req.delegation.id, b2Admin, "1111"), "forbidden"));
  ok("the requester cannot acknowledge their own request", throwsCode(() => D.acknowledgeDelegation(req.delegation.id, nong, "1234"), "forbidden") || throwsCode(() => D.acknowledgeDelegation(req.delegation.id, nong, "1234"), "own_request"));
  const ack = D.acknowledgeDelegation(req.delegation.id, boss, "1234");
  ok("the supervisor's PIN acknowledges it for today", ack.status === "acknowledged" && ack.validDate === D.todayBkk() && ack.supervisorName === "boss");
  ok("an acknowledged request cannot be acknowledged again", throwsCode(() => D.acknowledgeDelegation(req.delegation.id, boss, "1234"), "bad_status"));

  console.log("\nwhat the acknowledgement opens:");
  const v = viewer(nong, "staff", []);
  ok("the delegate may key a PR for that branch", v.delegatedBranchIds?.join() === String(B1) && P.canKeyPr(v, B1));
  const id = P.createPr(pr(), v);
  const row = P.getPr(id)!;
  ok("the PR keeps the delegate as the requester and records whose acknowledgement it was", row.requestedBy === nong && row.delegatedFor === boss && row.delegatedForName === "boss");
  ok("it is counted like any other PR (draft)", row.status === "draft" && row.total === 1000);
  ok("the delegate may edit their own draft", (() => { P.updatePr(id, { ...pr(), title: "วัตถุดิบ 2" }, v); return P.getPr(id)!.title === "วัตถุดิบ 2"; })());
  // The quote comparison (≥ 2 vendors) is on by default and is entered by the supervisor on the ACCOUNTA page.
  ok("submit is stopped by the quote-comparison rule, and the draft keeps its quota deduction", throwsCode(() => P.submitPr(id, v), "compare_required") && P.getPr(id)!.status === "draft");
  db.prepare("INSERT INTO purchasing_settings (key, value) VALUES ('quotes_required', '0') ON CONFLICT(key) DO UPDATE SET value = '0'").run();
  ok("with the rule off, a PR over the budget/quota still needs its reason (warn + reason, never a block)", throwsCode(() => P.submitPr(id, v), "over_budget_reason_required"));
  P.updatePr(id, { ...pr(), title: "วัตถุดิบ 2", overBudgetReason: "ของขาดหน้าร้าน" }, v);
  ok("…with the reason the delegate submits into the normal approval flow", P.submitPr(id, v).status === "submitted");
  ok("another branch is not opened", !P.canKeyPr(v, B2) && throwsCode(() => P.createPr({ ...pr(), branchId: B2 }, v), "forbidden"));
  ok("only the material category", throwsCode(() => P.createPr(pr("ค่าใช้จ่ายอื่น"), v), "forbidden"));
  const bossPr = P.createPr(pr(), viewer(boss, "admin", [B1]));
  ok("an admin's own PR is not marked as delegated", P.getPr(bossPr)!.delegatedFor === null);
  ok("a delegate cannot touch someone else's PR", throwsCode(() => P.updatePr(bossPr, pr(), v), "forbidden") && throwsCode(() => P.submitPr(bossPr, v), "forbidden"));
  ok("nothing beyond keying: no PO, receiving, bills or approving", throwsCode(() => P.issuePo(id, { expectedDate: null }, v), "forbidden") && throwsCode(() => P.decidePr(id, true, "", v), "forbidden"));
  ok("cancelling stays with the admins", throwsCode(() => P.cancelPr(id, v), "forbidden"));

  console.log("\nvalidity:");
  ok("it only holds for today (Bangkok)", D.activeDelegation(nong, B1, "2099-01-01") === null && D.delegatedBranchIds(nong, "2099-01-01").length === 0);
  db.prepare("UPDATE users SET status = 'resigned' WHERE id = ?").run(boss);
  ok("it stops when the supervisor can no longer supervise", D.activeDelegation(nong, B1) === null);
  db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(boss);
  ok("…and returns with the supervisor", D.activeDelegation(nong, B1) !== null);
  D.cancelDelegation(ack.id, boss);
  ok("the supervisor can revoke it the same day", D.activeDelegation(nong, B1) === null && throwsCode(() => P.createPr(pr(), viewer(nong, "staff", [])), "forbidden"));

  console.log("\ndeclining / withdrawing:");
  const r2 = D.requestDelegation(nong, B1);
  D.declineDelegation(r2.delegation.id, boss);
  ok("a declined request gives no right", D.getDelegation(r2.delegation.id)!.status === "declined" && D.activeDelegation(nong, B1) === null);
  const r3 = D.requestDelegation(nong, B1);
  D.cancelDelegation(r3.delegation.id, nong);
  ok("the requester can withdraw a pending request", D.getDelegation(r3.delegation.id)!.status === "cancelled");

  console.log("\nHOD group notice:");
  const lines = N.prNoticeLines(P.getPr(id)!);
  ok("the card names who keyed it and for whom", lines.some((l) => l.includes("nong") && l.includes("คีย์แทน boss")));
  ok("the card carries the PR number, title and total", lines[0].includes(P.getPr(id)!.prNo) && lines.some((l) => l.includes("1,000")));
  ok("the card names the vendor, or says none was given", lines.some((l) => l.startsWith("ผู้ขาย ")));
  const skip = await N.notifyHodGroup(B1, { title: "t", lines: [], url: "/", button: "b" });
  ok("no HOD group set → a quiet skip, not an error", skip.ok === false && skip.skipped === "no_group");

  db.close?.();
  cleanup();
  console.log(`\n${failed === 0 ? "all pr-delegation checks passed" : `${failed} FAILED`} (${passed} passed)`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((e) => { console.error(e); cleanup(); process.exit(1); });
