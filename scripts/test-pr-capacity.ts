// Per-position limits, "signing in a capacity", the over-quota rule (owner 2026-12-10). Run: node --import tsx scripts/test-pr-capacity.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-pr-capacity.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const P = await import("../src/lib/purchasing");
  const A = await import("../src/lib/pr-authority");
  const AD = await import("../src/lib/pr-authority-admin");
  const db = getDb();
  db.prepare("INSERT OR REPLACE INTO purchasing_settings (key, value) VALUES ('quotes_required', '0')").run();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const code = (fn: () => unknown): string => { try { fn(); return ""; } catch (e) { return e instanceof P.PurchasingError ? e.code : e instanceof Error ? e.message : String(e); } };

  const br = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('b','NAMA')").run().lastInsertRowid);
  const mk = (u: string, role: string, c = 0, top = 0) => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,is_c_level,is_top_exec) VALUES (?,?,?,?, 'active', ?, ?)").run(u, "x", u, role, c, top).lastInsertRowid);
  const author = mk("author", "admin"), e1 = mk("exec1", "admin", 1), e2 = mk("exec2", "admin", 1), top = mk("top", "admin", 1, 1), owner = mk("owner", "super_admin");
  const dualBh = mk("dual", "staff"), dh2 = mk("dh2", "staff"), sup = mk("sup", "staff");
  const sv = (id: number) => P.viewerOf({ id, role: "staff", adminBranchIds: [] });
  const v = (id: number) => P.viewerOf({ id, role: "admin", adminBranchIds: [br] });
  AD.setPositionHolders(br, "bh", [dualBh], owner); AD.setPositionHolders(br, "dh", [dualBh, dh2], owner); AD.setPositionHolders(br, "sup", [sup], owner);
  const acct = (n: string) => Number(db.prepare("INSERT INTO accounta_cash_accounts (name, type, bank_name) VALUES (?, 'bank', ?)").run(n, n).lastInsertRowid);
  const scb = acct("SCB");
  const cat = (db.prepare("SELECT name FROM accounta_categories WHERE active = 1 LIMIT 1").get() as { name: string } | undefined)?.name ?? (db.prepare("INSERT INTO accounta_categories (name, kind) VALUES ('วัตถุดิบ','expense')").run(), "วัตถุดิบ");
  const setBudget = (amount: number) => { for (const y of [new Date().getFullYear(), new Date().getFullYear() + 1]) db.prepare("INSERT INTO budget_lines (year, branch_id, kind, category, amount, updated_by, updated_at) VALUES (?, ?, 'opex', ?, ?, ?, datetime('now')) ON CONFLICT DO NOTHING").run(y, br, cat, amount, owner); };
  const clearBudget = () => db.prepare("DELETE FROM budget_lines").run();
  const pr = (total: number) => { const id = P.createPr({ memoSkipReason: "ทดสอบ ไม่ทำ Memo", branchId: br, category: cat, title: "ทดสอบ", payAccountId: scb, overBudgetReason: "เกินงบ", items: [{ description: "x", qty: 1, unit_price: total }] }, v(author)); P.submitPr(id, v(author)); return id; };
  const status = (id: number) => P.getPr(id)!.status;

  // ── limits are stored and read; executives are never limited
  ok("no limits by default", A.positionLimits().sup === null && A.positionLimits().dh === null && A.positionLimits().bh === null);
  AD.setPositionLimits({ sup: 5000, dh: 20000, bh: 100000 }, owner);
  ok("limits are saved per position", A.positionLimits().sup === 5000 && A.positionLimits().dh === 20000 && A.positionLimits().bh === 100000);
  ok("a position covers a total up to its limit; executives always", A.positionCovers("dh", 20000) && !A.positionCovers("dh", 20000.01) && A.positionCovers("exec", 1e9) && A.positionCovers("top", 1e9));
  AD.setPositionLimits({ dh: null }, owner);
  ok("clearing one limit leaves the others alone", A.positionLimits().dh === null && A.positionLimits().sup === 5000);
  AD.setPositionLimits({ dh: 20000 }, owner);
  ok("a negative limit is refused", (() => { try { AD.setPositionLimits({ sup: -1 }, owner); return false; } catch { return true; } })());

  // ── within quota: the tier rule, a head of department signs up to their limit
  setBudget(1e9);
  AD.setTiers(scb, [{ upTo: null, rule: "dh" }], owner);
  const a1 = pr(15000);
  P.decidePr(a1, true, "", sv(dh2));
  ok("a head of department approves within their limit; the signature records the capacity", status(a1) === "approved" && A.approvalState(a1).approvals[0].asPosition === "dh" && A.approvalState(a1).approvals[0].asText === "ในฐานะหัวหน้าแผนก");
  const a2 = pr(30000);
  ok("above the limit the head of department cannot sign (over_limit)", code(() => P.decidePr(a2, true, "", sv(dh2))) === "over_limit" && status(a2) === "submitted");
  ok("an over-limit person is not offered as eligible", !A.approvalState(a2).eligible.some((e) => e.id === dh2));

  // ── one person, two hats: one signature = one slot
  AD.setTiers(scb, [{ upTo: null, rule: "bh+dh" }], owner);
  const b1 = pr(10000);
  ok("a person who is both head of branch and head of department may choose the capacity", A.capacitiesFor(dualBh, "bh+dh", br, 10000).join() === "dh,bh");
  P.decidePr(b1, true, "", sv(dualBh), "bh");
  ok("their one signature fills ONE slot — the PR still waits for the other", status(b1) === "submitted" && A.approvalState(b1).approveCount === 1 && A.approvalState(b1).remainingText.includes("หัวหน้าแผนก"));
  ok("a capacity they do not hold is refused", code(() => P.decidePr(pr(10000), true, "", sv(dualBh), "exec")) === "bad_capacity");
  P.decidePr(b1, true, "", sv(dh2));
  ok("a second person fills the other slot and the PR is approved", status(b1) === "approved" && A.approvalState(b1).approvals.map((x) => x.asPosition).sort().join() === "bh,dh");
  const b2 = pr(10000);
  P.decidePr(b2, true, "", sv(dh2));
  P.decidePr(b2, true, "", sv(dualBh));
  ok("with no capacity given, the dual-hat person fills the slot that is still open", status(b2) === "approved" && A.approvalState(b2).approvals.find((x) => x.userId === dualBh)?.asPosition === "bh");

  // ── the top executive signs as top when the rule needs a top
  AD.setTiers(scb, [{ upTo: null, rule: "top+exec" }], owner);
  const t1 = pr(1000);
  P.decidePr(t1, true, "", v(top));
  ok("top+exec: the top executive's signature is recorded as top", A.approvalState(t1).approvals[0].asPosition === "top" && status(t1) === "submitted");
  P.decidePr(t1, true, "", v(e1));
  ok("…and an ordinary executive completes it", status(t1) === "approved");

  // ── beyond the quota: the over-quota rule replaces the tier rule
  AD.setTiers(scb, [{ upTo: null, rule: "dh" }], owner);
  ok("the over-quota rule defaults to two executives or the top executive", A.overQuotaRule() === "exec+exec|top");
  clearBudget();
  const o1 = pr(1000);
  ok("a PR beyond its quota follows the over-quota rule (not the tier's head of department)", A.approvalState(o1).ruleSource === "over_quota" && A.approvalState(o1).rule === "exec+exec|top" && code(() => P.decidePr(o1, true, "", sv(dh2))) === "forbidden");
  P.decidePr(o1, true, "", v(e1));
  ok("one executive is not enough beyond the quota", status(o1) === "submitted");
  P.decidePr(o1, true, "", v(e2));
  ok("a second executive completes it", status(o1) === "approved");
  AD.setOverQuotaRule("top+exec", owner);
  ok("the over-quota rule can be changed", A.overQuotaRule() === "top+exec" && (() => { const o2 = pr(1000); return A.approvalState(o2).rule === "top+exec"; })());
  ok("a bad over-quota rule is refused", (() => { try { AD.setOverQuotaRule("nobody", owner); return false; } catch { return true; } })());
  setBudget(1e9);
  const w1 = pr(1000);
  ok("back within quota the tier rule applies again", A.approvalState(w1).ruleSource === "tier" && A.approvalState(w1).rule === "dh");

  // ── legacy signatures (no capacity stored) still count
  db.prepare("INSERT INTO pr_approvals (pr_id, user_id, decision, note, as_position) VALUES (?,?, 'approve', '', NULL)").run(w1, dh2);
  ok("a signature saved before capacities existed counts as the highest position the signer holds", A.approvalState(w1).approved && A.approvalState(w1).approvals[0].asPosition === "dh");

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall PR capacity checks passed");
})();
