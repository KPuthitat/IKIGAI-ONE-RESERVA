// PR approval authority by account and amount. Run: node --import tsx scripts/test-pr-authority.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-pr-authority.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const P = await import("../src/lib/purchasing");
  const A = await import("../src/lib/pr-authority");
  const AD = await import("../src/lib/pr-authority-admin");
  const db = getDb();
  db.prepare("INSERT OR REPLACE INTO purchasing_settings (key, value) VALUES ('quotes_required', '0')").run();   // these checks are about other rules; quote comparison has its own test
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const code = (fn: () => unknown): string => { try { fn(); return ""; } catch (e) { return e instanceof P.PurchasingError ? e.code : e instanceof Error ? e.message : String(e); } };

  const br = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('b','NAMA')").run().lastInsertRowid);
  const mk = (u: string, role: string, c = 0, top = 0) => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,is_c_level,is_top_exec) VALUES (?,?,?,?, 'active', ?, ?)").run(u, "x", u, role, c, top).lastInsertRowid);
  const author = mk("author", "admin"), e1 = mk("exec1", "admin", 1), e2 = mk("exec2", "admin", 1), kb = mk("kbexec", "admin", 1), top = mk("top", "admin", 1, 1), plain = mk("plainadmin", "admin"), owner = mk("owner", "super_admin");
  const v = (id: number, role: "admin" | "super_admin" = "admin") => P.viewerOf({ id, role, adminBranchIds: [br] });
  const acct = (n: string) => Number(db.prepare("INSERT INTO accounta_cash_accounts (name, type, bank_name) VALUES (?, 'bank', ?)").run(n, n).lastInsertRowid);
  const scb = acct("SCB"), kbank = acct("KBANK"), sme = acct("SME D BANK");
  const cat = (db.prepare("SELECT name FROM accounta_categories WHERE active = 1 LIMIT 1").get() as { name: string } | undefined)?.name ?? (db.prepare("INSERT INTO accounta_categories (name, kind) VALUES ('วัตถุดิบ','expense')").run(), "วัตถุดิบ");
  // a budget big enough that these PRs stay within quota (a PR beyond its quota follows the over-quota rule instead — tested in test-pr-capacity)
  for (const y of [new Date().getFullYear(), new Date().getFullYear() + 1]) db.prepare("INSERT INTO budget_lines (year, branch_id, kind, category, amount, updated_by, updated_at) VALUES (?, ?, 'opex', ?, 1e9, ?, datetime('now'))").run(y, br, cat, owner);
  const pr = (account: number | null, total: number) => {
    const id = P.createPr({ memoSkipReason: "ทดสอบ ไม่ทำ Memo", branchId: br, category: cat, title: "ทดสอบ", payAccountId: account, overBudgetReason: "ไม่มีงบ", items: [{ description: "x", qty: 1, unit_price: total }] }, v(author));
    P.submitPr(id, v(author)); return id;
  };
  const status = (id: number) => P.getPr(id)!.status;

  // ── default: two executives, or the top executive
  const p1 = pr(scb, 5000);
  ok("default rule (no tiers): two executives, or one top executive", A.ruleFor(scb, 5000) === "exec+exec|top" && A.ruleFor(null, 1e9) === "exec+exec|top");
  ok("a plain admin (not an executive) cannot approve", code(() => P.decidePr(p1, true, "", v(plain))) === "forbidden");
  P.decidePr(p1, true, "", v(e1));
  ok("one executive: the PR stays submitted, 1 of 2 recorded, and says what is still needed", status(p1) === "submitted" && A.approvalState(p1).approveCount === 1 && A.approvalState(p1).remainingText.includes("อีก 1 คน"));
  ok("the same executive cannot count twice", (P.decidePr(p1, true, "again", v(e1)), status(p1) === "submitted" && A.approvalState(p1).approveCount === 1));
  P.decidePr(p1, true, "ok", v(e2));
  ok("a second executive approves it; the last approver is recorded", status(p1) === "approved" && P.getPr(p1)!.decidedBy === e2 && A.approvalState(p1).approved);
  const p2 = pr(scb, 5000);
  P.decidePr(p2, true, "", v(top));
  ok("the top executive alone is enough", status(p2) === "approved");
  const p3 = pr(scb, 5000);
  ok("the requester cannot approve their own PR", code(() => P.decidePr(p3, true, "", P.viewerOf({ id: author, role: "admin", adminBranchIds: [br] }))) === "forbidden");

  // ── rejection by one executive
  const p4 = pr(scb, 5000);
  ok("a rejection needs a reason, and one rejection rejects the PR", code(() => P.decidePr(p4, false, " ", v(e1))) === "reject_note_required" && (P.decidePr(p4, false, "แพง", v(e1)), status(p4) === "rejected"));
  P.reopenPr(p4, v(author)); P.submitPr(p4, v(author));
  ok("a re-sent PR starts its approvals again", A.approvalState(p4).approveCount === 0 && A.approvalState(p4).approvals.length === 0);

  // ── tiers by amount on SCB
  db.prepare("INSERT INTO pr_approval_tiers (account_id, up_to, rule, sort_no) VALUES (?, 20000, 'one_exec', 1), (?, 100000, 'two_execs_or_top', 2), (?, NULL, 'top_only', 3)").run(scb, scb, scb);
  ok("tiers pick the rule by total: ≤20,000 one executive · ≤100,000 two or top · above that the top executive only", A.ruleFor(scb, 20000) === "exec" && A.ruleFor(scb, 20000.01) === "exec+exec|top" && A.ruleFor(scb, 100000) === "exec+exec|top" && A.ruleFor(scb, 100001) === "top");
  const s1 = pr(scb, 15000); P.decidePr(s1, true, "", v(e1));
  ok("a small PR: one executive is enough", status(s1) === "approved");
  const s2 = pr(scb, 150000);
  ok("a large PR: ordinary executives are refused; only the top executive approves", code(() => P.decidePr(s2, true, "", v(e1))) === "not_authorised" && (P.decidePr(s2, true, "", v(top)), status(s2) === "approved"));
  ok("another account without tiers keeps the company default", A.ruleFor(kbank, 500000) === "exec+exec|top");

  // ── KBANK: its own approver
  db.prepare("INSERT INTO pr_approval_tiers (account_id, up_to, rule, sort_no) VALUES (?, NULL, 'one_exec', 1)").run(kbank);
  db.prepare("INSERT INTO account_approvers (account_id, user_id) VALUES (?,?)").run(kbank, kb);
  const k1 = pr(kbank, 80000);
  ok("KBANK: only its named approver may approve, and one is enough", code(() => P.decidePr(k1, true, "", v(e1))) === "not_authorised" && (P.decidePr(k1, true, "", v(kb)), status(k1) === "approved"));
  ok("who may approve is listed for the screen / notices", A.eligibleApprovers(kbank, "one_exec").join() === String(kb) && A.eligibleApprovers(scb, "top_only").join() === String(top));

  // ── no top executive flagged: the super admin stands in
  db.prepare("UPDATE users SET is_top_exec = 0").run();
  const s3 = pr(scb, 150000);
  ok("with nobody flagged as top executive the super admin can approve a top-only PR (no lock-out)", (P.decidePr(s3, true, "", v(owner, "super_admin")), status(s3) === "approved"));

  // ── editing the rules (owner only through the API)
  const bad = (fn: () => unknown) => { try { fn(); return ""; } catch (e) { return e instanceof AD.AuthorityError ? e.code : String(e); } };
  ok("tier editing is validated: limits must rise, the last tier has no limit, bad rule refused", bad(() => AD.setTiers(sme, [{ upTo: 100, rule: "one_exec" }, { upTo: 50, rule: "top_only" }, { upTo: null, rule: "top_only" }], owner)) === "invalid" && bad(() => AD.setTiers(sme, [{ upTo: 100, rule: "one_exec" }], owner)) === "invalid" && bad(() => AD.setTiers(sme, [{ upTo: null, rule: "anyone" }], owner)) === "invalid" && bad(() => AD.setTiers(99999, [], owner)) === "not_found");
  AD.setTiers(sme, [{ upTo: 10000, rule: "one_exec" }, { upTo: null, rule: "two_execs_or_top" }], owner);
  ok("saved tiers apply at once; clearing them returns the account to the company default", A.ruleFor(sme, 9000) === "exec" && A.ruleFor(sme, 10001) === "exec+exec|top" && (AD.setTiers(sme, [], owner), A.ruleFor(sme, 9000) === "exec+exec|top"));
  ok("account approvers must be executives; the top-executive flag can be set and read back", bad(() => AD.setAccountApprovers(kbank, [plain], owner)) === "invalid" && (AD.setAccountApprovers(kbank, [kb, e1], owner), A.accountApproverIds(kbank).sort().join() === [kb, e1].sort().join()) && (AD.setTopExec(top, true, owner), A.topExecIds().join() === String(top)));
  ok("the snapshot lists accounts, their own and effective tiers, people and who is top", (() => { const sn = AD.authoritySnapshot(); return sn.accounts.length === 3 && sn.people.some((x) => x.top) && sn.defaultTiers.length >= 1; })());

  // ── flexible positions (owner 2026-12-09): top+exec, sup+exec, sup…
  const R = await import("../src/lib/approval-rule");
  ok("rules are data: parse, normalise and describe", R.normalizeRule("top+exec") === "top+exec" && R.normalizeRule("nope") === null && R.ruleText("top+exec") === "Chief Executive Officer (CEO) 1 คน ร่วมกับC-level คนใดคนหนึ่ง" && R.ruleText("sup+exec|bh") === "Supervisor 1 คน ร่วมกับC-level คนใดคนหนึ่ง หรือ Branch Manager (BM) 1 คน");
  const sup = mk("sup1", "staff"), bh = mk("bh1", "staff"), dh = mk("dh1", "staff"), sup2 = mk("sup2", "staff");
  AD.setPositionHolders(br, "bh", [bh], owner); AD.setPositionHolders(br, "dh", [dh], owner); AD.setPositionHolders(br, "sup", [sup, sup2], owner);
  ok("branch positions are stored per branch; a bad position or user is refused", A.branchPositions(br).bh.join() === String(bh) && A.branchPositions(br).sup.length === 2 && bad(() => AD.setPositionHolders(br, "top", [bh], owner)) === "invalid" && bad(() => AD.setPositionHolders(br, "bh", [99999], owner)) === "invalid");
  const sc2 = acct("FLEX");
  AD.setTiers(sc2, [{ upTo: null, rule: "top+exec" }], owner);
  const q1 = pr(sc2, 5000);
  ok("top+exec: the top executive alone is not enough; executive alone is not enough", (P.decidePr(q1, true, "", v(top)), status(q1) === "submitted") && (P.decidePr(q1, true, "", v(e1)), status(q1) === "approved"));
  const q2 = pr(sc2, 5000);
  ok("top+exec: two ordinary executives never satisfy it", (P.decidePr(q2, true, "", v(e1)), P.decidePr(q2, true, "", v(e2)), status(q2) === "submitted" && A.approvalState(q2).remainingText.includes("Chief Executive Officer")));
  AD.setTiers(sc2, [{ upTo: null, rule: "sup+exec" }], owner);
  const q3 = pr(sc2, 5000);
  ok("sup+exec: a branch supervisor may decide; an unrelated person may not; an executive plus the supervisor approves", code(() => P.decidePr(q3, true, "", P.viewerOf({ id: plain, role: "admin", adminBranchIds: [br] }))) === "forbidden"
    && (P.decidePr(q3, true, "", P.viewerOf({ id: sup, role: "staff", adminBranchIds: [] })), status(q3) === "submitted") && (P.decidePr(q3, true, "", v(e1)), status(q3) === "approved"));
  const q4 = pr(sc2, 5000);
  ok("sup+exec: a supervisor of the SAME branch only; one executive cannot fill both slots", (P.decidePr(q4, true, "", v(e1)), status(q4) === "submitted"));
  AD.setTiers(sc2, [{ upTo: null, rule: "sup" }], owner);
  const q5 = pr(sc2, 5000);
  ok("sup: one branch supervisor is enough; a head of branch is not a supervisor", code(() => P.decidePr(q5, true, "", P.viewerOf({ id: bh, role: "staff", adminBranchIds: [] }))) === "forbidden" && (P.decidePr(q5, true, "", P.viewerOf({ id: sup2, role: "staff", adminBranchIds: [] })), status(q5) === "approved"));
  AD.setTiers(sc2, [{ upTo: null, rule: "bh|dh" }], owner);
  const q6 = pr(sc2, 5000);
  ok("bh|dh: either position approves", (P.decidePr(q6, true, "", P.viewerOf({ id: dh, role: "staff", adminBranchIds: [] })), status(q6) === "approved"));
  const q7 = (() => { AD.setTiers(sc2, [{ upTo: null, rule: "sup" }], owner); return pr(sc2, 5000); })();
  ok("the author who is also a supervisor may sign, but the PR stays submitted until somebody else signs", (() => { db.prepare("UPDATE purchase_requests SET requested_by = ? WHERE id = ?").run(sup, q7); P.decidePr(q7, true, "", P.viewerOf({ id: sup, role: "staff", adminBranchIds: [] })); return status(q7) === "submitted" && A.approvalState(q7).remainingText.includes("คนอื่น"); })());
  ok("who holds a position anywhere is known (the PR page opens for them)", A.holdsApprovingPosition(sup) && A.holdsApprovingPosition(bh) && !A.holdsApprovingPosition(plain) && A.positionBranchIds(dh).join() === String(br));
  ok("legacy rule names still work when saving tiers", (AD.setTiers(sc2, [{ upTo: null, rule: "top_only" }], owner), A.ruleFor(sc2, 1) === "top"));

  // ── the approvers must match the PR's branch (owner 2026-12-09)
  const coA = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บริษัท A')").run().lastInsertRowid), coB = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บริษัท B')").run().lastInsertRowid);
  const brA = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('ba','CLINIC',?)").run(coA).lastInsertRowid), brB = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('bb','RESTO',?)").run(coB).lastInsertRowid);
  db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?,?)").run(e1, brA); db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?,?)").run(e2, brB);
  const exA = A.executivesFor(brA);
  ok("executives of another company are not asked: company A's PR goes to its own executive, the top executive and the system owner", exA.includes(e1) && !exA.includes(e2) && exA.includes(top) && exA.includes(owner));
  ok("a branch without a company, or no branch at all, keeps every executive", A.executivesFor(null).includes(e2) && A.executivesFor(br).includes(e2));
  db.prepare("DELETE FROM user_branches WHERE user_id = ? AND branch_id = ?").run(e1, brA);
  ok("a company with no executive of its own does NOT borrow another company's executives — only the top executive and the system owner act (a PR is never left without approvers)", (() => { const x = A.executivesFor(brA); return !x.includes(e1) && !x.includes(e2) && x.includes(top) && x.includes(owner); })());
  // executives named per branch (owner 2026-12-10): "ผู้อนุมัติแต่ละสาขาไม่เหมือนกัน"
  AD.setBranchExecs(brA, [e2], owner);
  ok("executives named for a branch are the only ordinary executives that act on it (plus top and owner)", (() => { const x = A.executivesFor(brA); return x.includes(e2) && !x.includes(e1) && x.includes(top) && x.includes(owner); })());
  ok("naming executives for one branch does not change another branch (company B keeps its own executive)", (() => { const x = A.executivesFor(brB); return x.includes(e2) && !x.includes(e1); })());
  ok("only executives can be named; an unknown branch is refused", (() => { try { AD.setBranchExecs(brA, [plain], owner); return false; } catch { return true; } })() && (() => { try { AD.setBranchExecs(99999, [e1], owner); return false; } catch { return true; } })());
  ok("approvers asked for that branch follow the named list", A.eligibleApprovers(null, "exec", brA).includes(e2) && !A.eligibleApprovers(null, "exec", brA).includes(e1));
  AD.setBranchExecs(brA, [], owner);
  ok("clearing the list goes back to the executives of the same company", (() => { db.prepare("INSERT OR IGNORE INTO user_branches (user_id, branch_id) VALUES (?,?)").run(e1, brA); const x = A.executivesFor(brA); return x.includes(e1) && !x.includes(e2); })());
  ok("eligible approvers and what a person may fill follow the same restriction", (() => { db.prepare("INSERT OR IGNORE INTO user_branches (user_id, branch_id) VALUES (?,?)").run(e1, brA); return !A.eligibleApprovers(null, "exec", brA).includes(e2) && A.eligibleApprovers(null, "exec", brA).includes(e1) && !A.rolesFor(brA)(e2).has("exec") && A.rolesFor(brA)(e1).has("exec"); })());

  // ── the system owner may approve their own PR; nobody else may (the PR page must offer the button to the owner)
  const ownAcct = acct("OWNPR");
  AD.setTiers(ownAcct, [{ upTo: null, rule: "exec" }], owner);
  const ownPr = (() => { const id = P.createPr({ memoSkipReason: "ทดสอบ ไม่ทำ Memo", branchId: br, category: cat, title: "ของเจ้าของ", payAccountId: ownAcct, overBudgetReason: "x", items: [{ description: "x", qty: 1, unit_price: 1000 }] }, P.viewerOf({ id: owner, role: "super_admin", adminBranchIds: [br] })); P.submitPr(id, P.viewerOf({ id: owner, role: "super_admin", adminBranchIds: [br] })); return id; })();
  ok("the system owner is an eligible approver of their own PR and may approve it", A.approvalState(ownPr).eligible.some((e) => e.id === owner) && (P.decidePr(ownPr, true, "", P.viewerOf({ id: owner, role: "super_admin", adminBranchIds: [br] })), P.getPr(ownPr)!.status === "approved"));
  const ownPr2 = (() => { const id = P.createPr({ memoSkipReason: "ทดสอบ ไม่ทำ Memo", branchId: br, category: cat, title: "ของผู้บริหาร", payAccountId: ownAcct, overBudgetReason: "x", items: [{ description: "x", qty: 1, unit_price: 1000 }] }, P.viewerOf({ id: e1, role: "admin", adminBranchIds: [br] })); P.submitPr(id, P.viewerOf({ id: e1, role: "admin", adminBranchIds: [br] })); return id; })();
  ok("a C-level who requested the PR may approve it alone (owner 2026-12-24)", (() => { P.decidePr(ownPr2, true, "", P.viewerOf({ id: e1, role: "admin", adminBranchIds: [br] })); return status(ownPr2) === "approved"; })());

  // ── per-branch tiers (owner 2026-12-24): a branch's own ceilings beat the account / company ones; copy to another branch
  const brT = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('t1','TIERA')").run().lastInsertRowid);
  const brU = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('t2','TIERB')").run().lastInsertRowid);
  ok("a branch with no tiers of its own uses the account / company ones", A.ruleFor(ownAcct, 500, brT) === "exec");
  AD.setBranchTiers(brT, [{ upTo: 1000, rule: "bh" }, { upTo: null, rule: "exec+bh" }], owner);
  ok("under the ceiling the branch head alone; above it the next rule", A.ruleFor(ownAcct, 1000, brT) === "bh" && A.ruleFor(ownAcct, 1000.01, brT) === "exec+bh");
  ok("another branch is not affected", A.ruleFor(ownAcct, 500, brU) === "exec" && A.ruleFor(ownAcct, 500, null) === "exec");
  AD.copyBranchTiers(brT, brU, owner);
  ok("copying gives the other branch the same tiers", A.ruleFor(ownAcct, 500, brU) === "bh" && A.ruleFor(ownAcct, 5000, brU) === "exec+bh");
  ok("copy from a branch with none, or to itself, is refused", (() => { let n = 0; try { AD.copyBranchTiers(br, brU, owner); } catch { n++; } try { AD.copyBranchTiers(brT, brT, owner); } catch { n++; } return n === 2; })());
  AD.setBranchTiers(brT, [], owner);
  ok("clearing returns the branch to the company tiers", A.ruleFor(ownAcct, 500, brT) === "exec" && A.ruleFor(ownAcct, 500, brU) === "bh");

  // ── Area Manager (AM) + the standard ladder (owner 2026-12-24)
  const am = mk("areamgr", "staff");
  AD.setPositionHolders(brT, "am", [am], owner);
  ok("an area manager is held per branch and may fill the am slot", A.branchPositions(brT).am.includes(am) && A.rolesFor(brT)(am).has("am") && !A.rolesFor(brU)(am).has("am"));
  ok("the ladder rules are valid and read in Thai + English", R.normalizeRule("sup|bh|am|exec") === "sup|bh|am|exec" && R.ruleText("am|exec") === "Area Manager (AM) 1 คน หรือ C-level 1 คน");
  AD.setBranchTiers(brT, [{ upTo: 1000, rule: "sup|bh|am|exec" }, { upTo: 2000, rule: "bh|am|exec" }, { upTo: 5000, rule: "am|exec" }, { upTo: 10000, rule: "exec" }, { upTo: 20000, rule: "top+exec" }, { upTo: null, rule: "top+exec" }], owner);
  ok("each step picks its rule by the ceiling", A.ruleFor(null, 900, brT) === "sup|bh|am|exec" && A.ruleFor(null, 4000, brT) === "am|exec" && A.ruleFor(null, 10000, brT) === "exec" && A.ruleFor(null, 15000, brT) === "top+exec" && A.ruleFor(null, 90000, brT) === "top+exec");
  ok("an area manager is eligible on a 4,000 PR but not on a 9,000 one; the CEO rule needs a CEO", A.eligibleApprovers(null, "am|exec", brT, 4000).includes(am) && !A.eligibleApprovers(null, "exec", brT, 9000).includes(am));
  ok("explicit CEO + another C-level meets the top rule, two plain C-levels do not", R.isMet("top+exec", [top, e1], (id) => A.rolesFor(brT)(id)) && !R.isMet("top+exec", [e1, e2], (id) => A.rolesFor(brT)(id)));

  // ── over the main quota → a C-level joins; over the reserve ceiling too → the CEO joins (owner 2026-12-24)
  ok("withExtraExec adds a C-level slot to every alternative; withExtraTop adds the CEO (unless already there)", R.withExtraExec("sup") === "exec+sup" && R.withExtraExec("top") === "top+exec" && R.withExtraExec("sup|bh") === "exec+sup|exec+bh" && R.withExtraTop("sup") === "top+sup" && R.withExtraTop("top+exec") === "top+exec" && R.withExtraTop("exec") === "top+exec");
  const normal = A.ruleForPr({ payAccountId: null, total: 500, overBudget: false, branchId: brT });
  const mainOver = A.ruleForPr({ payAccountId: null, total: 500, overBudget: true, overCeiling: false, branchId: brT });
  const ceilOver = A.ruleForPr({ payAccountId: null, total: 500, overBudget: true, overCeiling: true, branchId: brT });
  ok("within quota: the amount tier only", normal.source === "tier");
  ok("over the main quota (reserve holds): tier rule + a C-level in every alternative", mainOver.source === "reserve" && mainOver.rule === R.withExtraExec(normal.rule) && (R.parseRule(mainOver.rule) ?? []).every((alt) => alt.includes("exec")));
  ok("over the reserve ceiling: tier rule + the CEO in every alternative; unknown (old rows) counts as over the ceiling", ceilOver.source === "over_quota" && ceilOver.rule === R.withExtraTop(normal.rule) && (R.parseRule(ceilOver.rule) ?? []).every((alt) => alt.includes("top")) && A.ruleForPr({ payAccountId: null, total: 500, overBudget: true, branchId: brT }).source === "over_quota");
  ok("a supervisor alone no longer completes a reserve-zone PR; supervisor + C-level does, and a ceiling PR needs the CEO", (() => { const P = (...x: import("../src/lib/approval-rule").Position[]) => new Set(x); const roles = (id: number) => (id === sup ? P("sup") : id === e1 ? P("exec") : P("top", "exec")); return !R.isMet(mainOver.rule, [sup], roles) && R.isMet(mainOver.rule, [sup, e1], roles) && !R.isMet(ceilOver.rule, [sup, e1], roles) && R.isMet(ceilOver.rule, [sup, top], roles); })());

  // ── the three-step DOA policy (owner 2026-12-24)
  const D = await import("../src/lib/doa-policy");
  const pol = D.DEFAULT_POLICY;
  ok("default policy: 800 → any of sup / dh / bh / am / exec / top alone", D.compileRule(pol, 800) === "sup|dh|bh|am|exec|top");
  ok("3,000 → branch manager and above only; 8,000 → area manager and above", D.compileRule(pol, 3000) === "bh|am|exec|top" && D.compileRule(pol, 8000) === "am|exec|top");
  ok("30,000 → a C-level together with the CEO (never the CEO or a C-level alone)", D.compileRule(pol, 30000) === "top+exec");
  ok("over the main quota a C-level joins every alternative; over the reserve the CEO joins", D.compileRule(pol, 800, "main") === "exec+sup|exec+dh|exec+bh|exec+am|exec+exec|top+exec" && (R.parseRule(D.compileRule(pol, 800, "ceiling") ?? "") ?? []).every((a) => a.includes("top")));
  ok("a policy with nobody unlimited is refused; so is a co-signer that is switched off; so is no position at all", D.policyProblem({ ...pol, bands: { ...pol.bands, exec: [{ upTo: 20000, with: [] }], top: [{ upTo: 20000, with: [] }] } }) != null && D.policyProblem({ ...pol, on: { ...pol.on, exec: false } }) != null && D.policyProblem({ on: {}, bands: {}, overMain: {}, overCeiling: {}, selfApprove: {} }) != null);
  ok("without a saved policy the old tiers still rule", A.doaPolicy() === null);
  AD.setDoaPolicy(pol, owner);
  ok("saved: ruleFor follows the policy, the per-position limits stop applying, and ruleForPr maps the quota levels", A.doaPolicy() != null && A.ruleFor(null, 3000, brT) === "bh|am|exec|top" && A.positionCovers("sup", 999999) && A.ruleForPr({ payAccountId: null, total: 30000, overBudget: false, branchId: brT }).rule === "top+exec" && A.ruleForPr({ payAccountId: null, total: 800, overBudget: true, overCeiling: false, branchId: brT }).source === "reserve" && A.ruleForPr({ payAccountId: null, total: 800, overBudget: true, overCeiling: true, branchId: brT }).source === "over_quota");
  ok("a bad policy is refused and the saved one stays", (() => { try { AD.setDoaPolicy({ on: {}, bands: {} }, owner); return false; } catch { return A.doaPolicy() != null; } })());
  const bcrypt = (await import("bcryptjs")).default;
  db.prepare("UPDATE users SET pin_hash = ? WHERE id = ?").run(bcrypt.hashSync("1234", 4), owner);
  const pol2 = { ...pol, bands: { ...pol.bands, sup: [{ upTo: 500, with: [] }] } };
  ok("changing a saved policy needs the PIN: none or wrong is refused (policy unchanged), the right PIN saves", (() => { let n = 0; try { AD.setDoaPolicy(pol2, owner); } catch { n++; } try { AD.setDoaPolicy(pol2, owner, "9999"); } catch { n++; } const same = A.ruleFor(null, 800, brT) === "sup|dh|bh|am|exec|top"; AD.setDoaPolicy(pol2, owner, "1234"); return n === 2 && same && A.ruleFor(null, 800, brT) === "dh|bh|am|exec|top"; })());

  // ── which requesters may approve their own PR alone is a setting of the policy (owner 2026-12-24)
  const selfPr = () => { const vE = P.viewerOf({ id: e1, role: "admin", adminBranchIds: [br] }); const id = P.createPr({ memoSkipReason: "ทดสอบ ไม่ทำ Memo", branchId: br, category: cat, title: "ผู้ขอ C-level", payAccountId: null, overBudgetReason: "x", items: [{ description: "x", qty: 1, unit_price: 800 }] }, vE); P.submitPr(id, vE); return { id, vE }; };
  AD.setDoaPolicy({ ...pol, bands: pol.bands, selfApprove: { exec: true, top: true } }, owner, "1234");
  const sA = selfPr(); P.decidePr(sA.id, true, "", sA.vE);
  ok("policy lets a C-level requester approve alone", status(sA.id) === "approved");
  AD.setDoaPolicy({ ...pol, selfApprove: { top: true } }, owner, "1234");
  const sB = selfPr(); P.decidePr(sB.id, true, "", sB.vE);
  ok("with C-level unticked, the same requester's own signature is not enough", status(sB.id) === "submitted" && A.approvalState(sB.id).remainingText.includes("คนอื่น"));
  AD.setDoaPolicy({ ...pol, selfApprove: { exec: true, top: true } }, owner, "1234");
  ok("a PR left waiting becomes approved once the rule allows it (the list/page settles it)", status(sB.id) === "submitted" && P.settleApprovedPrs() >= 1 && status(sB.id) === "approved");
  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall PR authority checks passed");
})();
