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

  // reports
  const eff = P.effectiveFor(sup);
  assert.equal(eff.length, C.PERMISSIONS.length); assert.equal(eff.find((e) => e.def.key === "leave.approve")!.decision.allowed, true); ok("effectiveFor lists every permission");
  const h = P.holdersOf("leave.approve");
  assert.ok(h.some((x) => x.userId === sup) && h.some((x) => x.userId === owner) && !h.some((x) => x.userId === plain)); ok("holdersOf lists position holders and the owner");
  console.log(`\nall ${n} permission checks passed`);
  fs.rmSync(dir, { recursive: true, force: true });
}
main().catch((e) => { console.error(e); process.exit(1); });
