// Permissions by position: pure resolve rules + DB policy / exceptions / reports.
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "perm-"));
process.env.DATABASE_PATH = path.join(dir, "t.db");
let n = 0; const ok = (m: string) => { n++; console.log("  ✓", m); };

async function main() {
  const C = await import("../src/lib/permissions-catalog");
  const { getDb } = await import("../src/lib/db");
  const P = await import("../src/lib/permissions");
  const { setPositionHolders, setTopExec } = await import("../src/lib/pr-authority-admin");
  const db = getDb();

  // ── pure rules ──
  const g = (limit: number | null, scope: "own_branch" | "all" = "own_branch", roundBound = false): import("../src/lib/permissions-catalog").PosGrant => ({ allowed: true, limit, scope, roundBound });
  assert.equal(C.resolve(true, [], {}, []).allowed, true); ok("super admin always may");
  assert.equal(C.resolve(false, [], { sup: g(null) }, []).allowed, false); ok("no position held → no");
  const d1 = C.resolve(false, [{ position: "sup", local: true }], { sup: g(5000) }, []);
  assert.equal(d1.allowed, true); assert.equal(d1.limit, 5000); assert.equal(C.withinLimit(d1, 5000), true); assert.equal(C.withinLimit(d1, 5001), false); ok("limit enforced");
  const d2 = C.resolve(false, [{ position: "sup", local: false }], { sup: g(5000) }, []);
  assert.equal(d2.allowed, false); ok("position at another branch does not count for own-branch permission");
  const d3 = C.resolve(false, [{ position: "am", local: false }], { am: g(null, "all") }, []);
  assert.equal(d3.allowed, true); ok("scope all counts anywhere");
  const d4 = C.resolve(false, [{ position: "sup", local: true }, { position: "bh", local: true }], { sup: g(1000, "own_branch", true), bh: g(9000) }, []);
  assert.equal(d4.limit, 9000); assert.equal(d4.roundBound, false); ok("most generous wins; round-bound only if every grant is bound");
  const d5 = C.resolve(false, [{ position: "bh", local: true }], { bh: g(null) }, [{ effect: "deny", limit: null, scope: "own_branch", roundBound: false }]);
  assert.equal(d5.allowed, false); ok("deny beats position");
  const d6 = C.resolve(false, [], {}, [{ effect: "grant", limit: 700, scope: "all", roundBound: false }]);
  assert.equal(d6.allowed, true); assert.equal(d6.limit, 700); ok("grant exception without position");
  assert.equal(C.closedByHigher(["sup"], ["bh"]), true); assert.equal(C.closedByHigher(["bh"], ["sup"]), false); assert.equal(C.closedByHigher(["bh"], ["bh"]), false); assert.equal(C.closedByHigher([], ["top"]), false); ok("round-bound view closes only after a HIGHER position acted");
  const leave = C.permDef("leave.approve")!, flag = C.permDef("roster.edit")!;
  const rows = C.sanitizeRows(leave, { sup: { allowed: true, limit: "3", roundBound: true }, bh: { allowed: false }, zzz: { allowed: true } } as never);
  assert.deepEqual(Object.keys(rows), ["sup"]); assert.equal(rows.sup!.limit, 3); assert.equal(rows.sup!.roundBound, true);
  const rows2 = C.sanitizeRows(flag, { sup: { allowed: true, limit: 5, roundBound: true, scope: "all" } });
  assert.equal(rows2.sup!.limit, null); assert.equal(rows2.sup!.roundBound, false); assert.equal(rows2.sup!.scope, "all"); ok("sanitize: limit only for limit kind, round-bound only where capable");

  // ── DB ──
  const branch = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('a','A')").run().lastInsertRowid);
  const branch2 = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('b','B')").run().lastInsertRowid);
  const mk = (u: string, role: string, pin = true) => Number(db.prepare("INSERT INTO users (username, password_hash, display_name, role, status) VALUES (?, 'x', ?, ?, 'active')").run(u, u, role).lastInsertRowid);
  const owner = mk("owner", "super_admin"), sup = mk("sup", "staff"), bm = mk("bm", "staff"), plain = mk("plain", "staff");
  const bcrypt = (await import("bcryptjs")).default;
  db.prepare("UPDATE users SET pin_hash = ? WHERE id = ?").run(bcrypt.hashSync("1234", 4), owner);
  setPositionHolders(branch, "sup", [sup], owner);
  setPositionHolders(branch, "bh", [bm], owner);
  void setTopExec;

  assert.equal(P.policyConfigured("leave.approve"), false);
  assert.equal(P.can({ id: sup, role: "staff" }, "leave.approve", { branchId: branch }).allowed, false); ok("nothing configured → nobody (feature keeps its old rule)");
  P.savePolicy("leave.approve", { sup: { allowed: true, limit: 3, roundBound: true }, bh: { allowed: true, limit: 14 } }, owner, "1234");
  assert.equal(P.policyConfigured("leave.approve"), true);
  const ds = P.can({ id: sup, role: "staff" }, "leave.approve", { branchId: branch });
  assert.equal(ds.allowed, true); assert.equal(ds.limit, 3); assert.equal(ds.roundBound, true); ok("saved policy applies to the position holder");
  assert.equal(P.can({ id: sup, role: "staff" }, "leave.approve", { branchId: branch2 }).allowed, false); ok("other branch → no (own-branch scope)");
  assert.equal(P.permitted({ id: bm, role: "staff" }, "leave.approve", { branchId: branch, amount: 10 }), true);
  assert.equal(P.permitted({ id: bm, role: "staff" }, "leave.approve", { branchId: branch, amount: 20 }), false); ok("limit by position");
  assert.equal(P.can({ id: plain, role: "staff" }, "leave.approve", { branchId: branch }).allowed, false); ok("no position → no");

  assert.throws(() => P.savePolicy("leave.approve", {}, owner, "9999"), /PIN/); ok("wrong PIN refused");
  assert.throws(() => P.savePolicy("nope.nope", {}, owner, "1234"), /ไม่พบสิทธิ์/); ok("unknown permission refused");

  // exceptions
  assert.throws(() => P.addOverride({ userId: plain, key: "leave.approve", effect: "grant", reason: "สั้น", expiresAt: "2099-01-01" }, owner, "1234"), /เหตุผล/); ok("reason required");
  assert.throws(() => P.addOverride({ userId: plain, key: "leave.approve", effect: "grant", reason: "ช่วยงานชั่วคราว" }, owner, "1234"), /วันสิ้นสุด/); ok("end required");
  assert.throws(() => P.addOverride({ userId: plain, key: "roster.edit", effect: "grant", reason: "ช่วยงานชั่วคราว", roundBound: true }, owner, "1234"), /วันสิ้นสุด/); ok("round-bound end only where the permission supports it");
  const id = P.addOverride({ userId: plain, key: "leave.approve", effect: "grant", limit: 2, reason: "ช่วยงานชั่วคราว", expiresAt: "2099-01-01" }, owner, "1234");
  assert.equal(P.can({ id: plain, role: "staff" }, "leave.approve").allowed, true); ok("grant exception works");
  P.addOverride({ userId: bm, key: "leave.approve", effect: "deny", reason: "อยู่ระหว่างตรวจสอบ", expiresAt: "2099-01-01" }, owner, "1234");
  assert.equal(P.can({ id: bm, role: "staff" }, "leave.approve", { branchId: branch }).allowed, false); ok("deny exception beats position");
  db.prepare("UPDATE user_permission_overrides SET expires_at = '2000-01-01' WHERE id = ?").run(id);
  assert.equal(P.can({ id: plain, role: "staff" }, "leave.approve").allowed, false); ok("expired exception ends");
  assert.equal(P.listOverrides().some((o) => o.id === id), false); assert.equal(P.listOverrides(true).some((o) => o.id === id), true); ok("expired hidden from active list, kept in history");
  const oid = P.listOverrides()[0].id;
  P.revokeOverride(oid, owner, "1234");
  assert.equal(P.can({ id: bm, role: "staff" }, "leave.approve", { branchId: branch }).allowed, true); ok("revoking restores the position's right");

  // ── wired gates: leave + OT ──
  const L = await import("../src/lib/leave-decide");
  const R = await import("../src/lib/request-decide");
  db.prepare("INSERT INTO user_branches (user_id, branch_id, is_admin) VALUES (?,?,1)").run(sup, branch);
  db.prepare("INSERT INTO user_branches (user_id, branch_id, is_admin) VALUES (?,?,1)").run(bm, branch);
  const mkLeave = (days: number) => Number(db.prepare("INSERT INTO leave_requests (ref_no, user_id, branch_id, type, date_from, date_to, days, status) VALUES (?,?,?,?,?,?,?, 'pending')").run(`LV${Math.random()}`, plain, branch, "personal", "2030-01-01", "2030-01-02", days).lastInsertRowid);
  const supA = { id: sup, role: "admin", branchIds: [branch] }, bmA = { id: bm, role: "admin", branchIds: [branch] };
  P.savePolicy("ot.approve", {}, owner, "1234");   // saved but nobody ticked → nobody (owner excepted)
  const l2 = mkLeave(2), l10 = mkLeave(10);
  assert.equal((L.checkLeaveDecision(l2, supA) as { ok: boolean }).ok, true); ok("leave: sup within 3 days passes the policy gate");
  const c10 = L.checkLeaveDecision(l10, supA);
  assert.equal(c10.ok, false); assert.equal((c10 as { error: string }).error, "position_forbidden"); ok("leave: beyond the position's days is refused");
  assert.equal(L.checkLeaveDecision(l10, bmA).ok, true); ok("leave: the higher position may approve more days");
  assert.equal(L.checkLeaveDecision(l10, { id: owner, role: "super_admin", branchIds: [branch] }).ok, true); ok("leave: owner always passes");
  const ot = Number(db.prepare("INSERT INTO ot_requests (user_id, branch_id, work_date, requested_until, status, est_cost) VALUES (?,?,?,?, 'pending', 500)").run(plain, branch, "2030-01-01", "21:00").lastInsertRowid);
  const o1 = R.checkOtDecision(ot, supA);
  assert.equal(o1.ok, false); assert.equal((o1 as { error: string }).error, "position_forbidden"); ok("OT: saved policy with nobody ticked refuses a position holder");
  P.savePolicy("ot.approve", { sup: { allowed: true, limit: 300 }, bh: { allowed: true, limit: 1000 } }, owner, "1234");
  assert.equal(R.checkOtDecision(ot, supA).ok, false); assert.equal(R.checkOtDecision(ot, bmA).ok, true); ok("OT: cost limit by position");
  const ot2 = Number(db.prepare("INSERT INTO ot_requests (user_id, branch_id, work_date, requested_until, status, est_cost) VALUES (?,?,?,?, 'pending', 100)").run(plain, branch, "2030-01-02", "21:00").lastInsertRowid);
  assert.equal(R.checkOtDecision(ot2, supA).ok, true); ok("OT: within the limit passes");
  db.prepare("DELETE FROM position_permissions WHERE permission_key = 'leave.approve'").run(); db.prepare("DELETE FROM pr_authority_settings WHERE key = 'perm_saved:leave.approve'").run();
  assert.equal(L.checkLeaveDecision(l10, supA).ok, true); ok("no saved policy → the old rule only (nothing changes until the owner decides)");
  P.savePolicy("leave.approve", { sup: { allowed: true, limit: 3, roundBound: true }, bh: { allowed: true, limit: 14 } }, owner, "1234");

  // reports
  const eff = P.effectiveFor(sup);
  assert.equal(eff.length, C.PERMISSIONS.length); assert.equal(eff.find((e) => e.def.key === "leave.approve")!.decision.allowed, true); ok("effectiveFor lists every permission");
  const h = P.holdersOf("leave.approve");
  assert.ok(h.some((x) => x.userId === sup) && h.some((x) => x.userId === owner) && !h.some((x) => x.userId === plain)); ok("holdersOf lists position holders and the owner");
  console.log(`\nall ${n} permission checks passed`);
  fs.rmSync(dir, { recursive: true, force: true });
}
main().catch((e) => { console.error(e); process.exit(1); });
