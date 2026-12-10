// Departments from the org chart + the "within the money already requested" rule (owner 2026-12-10). Run: node --import tsx scripts/test-pr-dept.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-pr-dept.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const P = await import("../src/lib/purchasing");
  const A = await import("../src/lib/pr-authority");
  const AD = await import("../src/lib/pr-authority-admin");
  const db = getDb();
  db.prepare("INSERT OR REPLACE INTO purchasing_settings (key, value) VALUES ('quotes_required', '0')").run();
  db.pragma("foreign_keys = OFF");
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const code = (fn: () => unknown): string => { try { fn(); return ""; } catch (e) { return e instanceof P.PurchasingError ? e.code : e instanceof Error ? e.message : String(e); } };

  const br = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('b','NAMA')").run().lastInsertRowid);
  const mk = (u: string, role: string, c = 0, top = 0) => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,is_c_level,is_top_exec) VALUES (?,?,?,?, 'active', ?, ?)").run(u, "x", u, role, c, top).lastInsertRowid);
  const author = mk("author", "staff"), e1 = mk("exec1", "admin", 1), owner = mk("owner", "super_admin");
  const kitchenHead = mk("kitchenhead", "staff"), serviceHead = mk("servicehead", "staff"), cook = mk("cook", "staff"), waiter = mk("waiter", "staff");
  const sv = (id: number) => P.viewerOf({ id, role: "staff", adminBranchIds: [] });
  const v = (id: number) => P.viewerOf({ id, role: "admin", adminBranchIds: [br] });
  db.prepare("INSERT INTO user_branches (user_id, branch_id, is_admin) VALUES (?,?,1)").run(author, br);
  // org chart: ครัว (kitchenhead above cook), บริการ (servicehead above waiter)
  const node = (u: number, dept: string, so: number) => Number(db.prepare("INSERT INTO org_chart_nodes (branch_id, user_id, department, sort_order) VALUES (?,?,?,?)").run(br, u, dept, so).lastInsertRowid);
  const nKh = node(kitchenHead, "ครัว", 1), nCook = node(cook, "ครัว", 2), nSh = node(serviceHead, "บริการ", 1), nW = node(waiter, "บริการ", 2), nAuthor = node(author, "ครัว", 3);
  db.prepare("INSERT INTO org_chart_edges (branch_id, node_id, parent_node_id) VALUES (?,?,?)").run(br, nCook, nKh); db.prepare("INSERT INTO org_chart_edges (branch_id, node_id, parent_node_id) VALUES (?,?,?)").run(br, nW, nSh);
  void nAuthor;
  const acct = (n: string) => Number(db.prepare("INSERT INTO accounta_cash_accounts (name, type, bank_name) VALUES (?, 'bank', ?)").run(n, n).lastInsertRowid);
  const scb = acct("SCB"), kbank = acct("KBANK");
  const cat = (db.prepare("SELECT name FROM accounta_categories WHERE active = 1 LIMIT 1").get() as { name: string } | undefined)?.name ?? (db.prepare("INSERT INTO accounta_categories (name, kind) VALUES ('วัตถุดิบ','expense')").run(), "วัตถุดิบ");
  for (const y of [new Date().getFullYear(), new Date().getFullYear() + 1]) db.prepare("INSERT INTO budget_lines (year, branch_id, kind, category, amount, updated_by, updated_at) VALUES (?, ?, 'opex', ?, 1e9, ?, datetime('now'))").run(y, br, cat, owner);
  const pr = (account: number | null, total: number, department?: string) => { const id = P.createPr({ memoSkipReason: "ทดสอบ ไม่ทำ Memo", branchId: br, category: cat, title: "ทดสอบ", payAccountId: account, department, overBudgetReason: "x", items: [{ description: "x", qty: 1, unit_price: total }] }, v(author)); P.submitPr(id, v(author)); return id; };
  const status = (id: number) => P.getPr(id)!.status;

  // ── departments come from the org chart
  ok("a branch's departments are the ones on its org chart", A.departmentsOf(br).join() === "ครัว,บริการ" && A.departmentsOf(null).length === 0);
  ok("the chart suggests the person at the top of each department as head", (() => { const d = AD.authoritySnapshot().branches.find((b) => b.id === br)!.departments; return d.find((x) => x.name === "ครัว")!.suggested === kitchenHead && d.find((x) => x.name === "บริการ")!.suggested === serviceHead; })());
  AD.setDeptPositionHolders(br, "ครัว", "dh", [kitchenHead], owner); AD.setDeptPositionHolders(br, "บริการ", "dh", [serviceHead], owner);
  ok("heads are handed out per department; an unknown department or position is refused", A.branchPositions(br, "ครัว").dh.join() === String(kitchenHead) && A.branchPositions(br, "บริการ").dh.join() === String(serviceHead)
    && (() => { try { AD.setDeptPositionHolders(br, "ห้องเย็น", "dh", [kitchenHead], owner); return false; } catch { return true; } })() && (() => { try { AD.setDeptPositionHolders(br, "ครัว", "bh", [kitchenHead], owner); return false; } catch { return true; } })());
  ok("with no department every department's heads count", A.branchPositions(br, null).dh.length === 2);

  // ── a PR names its department; only that department's head fills the slot
  AD.setTiers(scb, [{ upTo: null, rule: "dh" }], owner);
  const k = pr(scb, 1000, "ครัว");
  ok("a PR keeps its department", P.getPr(k)!.department === "ครัว");
  ok("a department that is not on the chart is refused", code(() => P.createPr({ memoSkipReason: "ทดสอบ ไม่ทำ Memo", branchId: br, category: cat, title: "x", department: "ห้องเย็น", items: [{ description: "x", qty: 1, unit_price: 1 }] }, v(author))) === "invalid_department");
  ok("the other department's head may not approve a kitchen PR", code(() => P.decidePr(k, true, "", sv(serviceHead))) === "forbidden");
  ok("the kitchen head is offered and approves in the capacity of head of department", A.approvalState(k).eligible.some((e) => e.id === kitchenHead) && (P.decidePr(k, true, "", sv(kitchenHead)), status(k) === "approved" && A.approvalState(k).approvals[0].asPosition === "dh"));
  const own = pr(scb, 500);
  ok("with no department chosen the requester's own department on the chart is used", P.getPr(own)!.department === "ครัว");
  const none = (() => { db.prepare("DELETE FROM org_chart_nodes WHERE user_id = ?").run(author); return pr(scb, 500); })();
  ok("a requester who is not on the chart leaves it blank — then any department's head may approve", P.getPr(none)!.department === "" && (P.decidePr(none, true, "", sv(serviceHead)), status(none) === "approved"));
  AD.setPositionHolders(br, "dh", [waiter], owner);
  const k2 = pr(scb, 800, "ครัว");
  ok("a branch-wide head of department counts for every department", (P.decidePr(k2, true, "", sv(waiter)), status(k2) === "approved"));
  AD.setPositionHolders(br, "dh", [], owner);
  ok("people holding a position only in a department still open the PR page", A.holdsApprovingPosition(kitchenHead) && A.positionBranchIds(kitchenHead).join() === String(br));

  // ── the "within the money already requested" rule
  AD.setTiers(kbank, [{ upTo: null, rule: "exec+exec|top" }], owner);
  AD.setPositionHolders(br, "bh", [serviceHead], owner);
  ok("the fund rule defaults to head of branch, head of department or an executive", A.fundRule() === "bh|dh|exec");
  const noFund = pr(kbank, 3000);
  ok("an account that is not funded by transfers keeps the amount-tier rule", A.approvalState(noFund).ruleSource === "tier" && A.approvalState(noFund).rule === "exec+exec|top");
  db.prepare("INSERT INTO fund_transfers (memo_id, from_account_id, to_account_id, amount, status, transferred_on, actual_amount) VALUES (1, ?, ?, 10000, 'transferred', date('now'), 10000)").run(scb, kbank);
  const inFund = pr(kbank, 3000, "ครัว");
  ok("a PR within the money transferred to its account follows the fund rule", A.approvalState(inFund).ruleSource === "fund" && A.approvalState(inFund).rule === "bh|dh|exec");
  P.decidePr(inFund, true, "", sv(kitchenHead));
  ok("so the head of department can approve the payment by themselves", status(inFund) === "approved");
  const big = pr(kbank, 9000, "ครัว");
  ok("what is already approved is claimed from the fund (7,000 left < 9,000) → back to the amount-tier rule", A.approvalState(big).ruleSource === "tier" && A.approvalState(big).rule === "exec+exec|top");
  AD.setFundRule("bh", owner);
  const f2 = pr(kbank, 2000, "ครัว");
  ok("the fund rule can be changed; the department head is then no longer enough", A.fundRule() === "bh" && A.approvalState(f2).rule === "bh" && code(() => P.decidePr(f2, true, "", sv(kitchenHead))) === "forbidden");
  P.decidePr(f2, true, "", sv(serviceHead));
  ok("the head of branch approves it", status(f2) === "approved");
  ok("a bad fund rule is refused", (() => { try { AD.setFundRule("nobody", owner); return false; } catch { return true; } })());
  AD.setPositionLimits({ bh: 1000 }, owner);
  AD.setFundRule("bh|exec", owner);
  const f3 = pr(kbank, 1500, "ครัว");
  ok("the per-position limit still applies inside the fund rule (head of branch limit 1,000 < 1,500)", A.approvalState(f3).ruleSource === "fund" && code(() => P.decidePr(f3, true, "", sv(serviceHead))) === "over_limit");
  db.prepare("UPDATE purchase_requests SET over_budget = 1 WHERE id = ?").run(f3);
  ok("beyond the quota the over-quota rule beats the fund rule", A.approvalState(f3).ruleSource === "over_quota");
  void e1;

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall PR department checks passed");
})();
