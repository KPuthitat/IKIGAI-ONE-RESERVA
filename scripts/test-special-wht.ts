// Off-cycle ("จ่ายนอกรอบ") payments: 3% WHT for people on 'wht', and a company that only has such a payment still gets an export scope
// (owner 2026-12-08). Run:  node --import tsx scripts/test-special-wht.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-special-wht.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;
(async () => {
  const { getDb } = await import("../src/lib/db");
  const M = await import("../src/lib/payroll-month");
  const D = await import("../src/lib/payroll-summary-doc");
  const db = getDb();
  let passed = 0, failed = 0;
  const ok = (n: string, c: boolean) => { if (c) { passed++; console.log(`  ✓ ${n}`); } else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const co = (n: string) => Number(db.prepare("INSERT INTO companies (name_th) VALUES (?)").run(n).lastInsertRowid);
  const c1 = co("HYPO CO"), c2 = co("ศาลาชิลล์");
  const br = (slug: string, name: string, c: number) => Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES (?,?,?)").run(slug, name, c).lastInsertRowid);
  const b1 = br("hypo", "HYPOPLARAEMIA", c1), b2 = br("groggy", "GROGGY AND FRIENDS", c2);
  const admin = Number(db.prepare("INSERT INTO users (username, password_hash, display_name, role, status) VALUES ('boss','x','boss','admin','active')").run().lastInsertRowid);
  const staff = (u: string, name: string, tax: string | null, b: number) => {
    const id = Number(db.prepare("INSERT INTO users (username, password_hash, display_name, role, status, employment_type, salary_tax_mode) VALUES (?, 'x', ?, 'staff', 'active', 'ft', ?)").run(u, name, tax).lastInsertRowid);
    db.prepare("INSERT INTO user_branches (user_id, branch_id, is_primary) VALUES (?,?,1)").run(id, b); return id;
  };
  const s1 = staff("a", "ศิรภพ", "wht", b2), s2 = staff("b", "อารีรัตน์", "wht", b2), s3 = staff("c", "ประกันสังคมคนนี้", "sso", b2);
  const pay = (u: number, amt: number) => db.prepare("INSERT INTO staff_special_payments (user_id, kind, paid_on, amount, reason, created_by) VALUES (?, 'aid', '2026-12-05', ?, 'SVC', ?)").run(u, amt, admin);
  pay(s1, 1895.78); pay(s2, 1895.78); pay(s3, 1000);
  const r = M.monthlyPayrollRollup(db, "2026-12");
  const p1 = r.people.find((p) => p.userId === s1)!, p3 = r.people.find((p) => p.userId === s3)!;
  ok("a 'wht' person's off-cycle payment is withheld 3% (1,895.78 → 56.87)", p1.specialGross === 1895.78 && p1.specialWht === 56.87);
  ok("net transferred = 1,838.91", p1.takeAll === 1838.91);
  ok("tax and deduction columns carry it", p1.taxAll === 56.87 && p1.dedAll === 56.87);
  ok("the payslip figures (income / take) are untouched", p1.income === 0 && p1.take === 0 && p1.tax === 0);
  ok("a person on SSO is not withheld", p3.specialWht === 0 && p3.takeAll === 1000);
  ok("the company that only has off-cycle payments gets a branch", r.branches.some((b) => b.companyId === c2 && b.branchId === b2));
  const scopes = D.listExportScopes(db, "2026-12", r).map((o) => o.value);
  ok("export scopes list the company and its branch", scopes.includes(`company:${c2}`) && scopes.includes(`branch:${b2}`));
  const doc = D.buildPayrollSummaryDoc("2026-12", { kind: "company", id: c2 });
  const rows = doc.companies.flatMap((c) => c.branches.flatMap((b) => b.rollup));
  ok("the company document lists the people with tax and net", rows.length === 3 && rows.find((x) => x.userId === s1)!.tax === 56.87 && rows.find((x) => x.userId === s1)!.take === 1838.91);
  const docB = D.buildPayrollSummaryDoc("2026-12", { kind: "branch", id: b2 });
  ok("the branch document works too", docB.companies.length === 1 && docB.companies[0].branches[0].rollup.length === 3);
  console.log(`\n${passed} passed, ${failed} failed`);
  cleanup(); process.exit(failed ? 1 : 0);
})();
