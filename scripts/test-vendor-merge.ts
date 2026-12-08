// Merge duplicate vendors: detect look-alikes, fold them into the right one (re-point rows, rewrite bill names, fill blanks), undo (owner 2026-12-07).
// Run:  node --import tsx scripts/test-vendor-merge.ts
import fs from "node:fs";
import path from "node:path";

const TMP = path.join(process.cwd(), "data", "test-vendor-merge.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup();
fs.mkdirSync(path.dirname(TMP), { recursive: true });
process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const V = await import("../src/lib/vendor-merge");
  const A = await import("../src/lib/accounta-db");
  const P = await import("../src/lib/purchasing");
  const db = getDb();
  let passed = 0, failed = 0;
  const ok = (n: string, c: boolean) => { if (c) { passed++; console.log(`  ✓ ${n}`); } else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const throwsCode = (fn: () => unknown, code: string) => { try { fn(); return false; } catch (e) { return (e as { code?: string }).code === code; } };

  const B1 = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('b1','B1')").run().lastInsertRowid);
  const B2 = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('b2','B2')").run().lastInsertRowid);
  const U = Number(db.prepare("INSERT INTO users (username, password_hash, display_name, role, status) VALUES ('boss','x','boss','admin','active')").run().lastInsertRowid);
  db.prepare("INSERT INTO user_branches (user_id, branch_id, is_admin) VALUES (?,?,1)").run(U, B1);
  db.prepare("INSERT OR IGNORE INTO accounta_categories (code, name) VALUES ('GD', 'ต้นทุนสินค้า/วัตถุดิบ')").run();
  const sup = (b: number, n: string, extra: Record<string, string | null> = {}) => {
    const id = Number(db.prepare("INSERT INTO inventa_suppliers (branch_id, name) VALUES (?, ?)").run(b, n).lastInsertRowid);
    for (const [k, v] of Object.entries(extra)) db.prepare(`UPDATE inventa_suppliers SET ${k} = ? WHERE id = ?`).run(v, id);
    return id;
  };
  const fk = sup(B1, "Freshket", { tax_id: "0105558000111" });
  const fk2 = sup(B1, "FRESHKET จำกัด", { line_group_id: "C" + "a".repeat(32), category: "วัตถุดิบ" });
  const fk3 = sup(B1, "Fresh ket");
  const pk = sup(B1, "หมูพารวย");
  const pk2 = sup(B1, "หมู พารวย");
  const jg = sup(B1, "Jagota");
  const otherBranchTwin = sup(B2, "Freshket");

  console.log("\ndetection:");
  const groups = V.similarVendorGroups(B1);
  const gOf = (id: number) => groups.find((g) => g.vendors.some((v) => v.id === id));
  ok("the three Freshket spellings form one group", gOf(fk)?.vendors.length === 3 && gOf(fk2) === gOf(fk) && gOf(fk3) === gOf(fk));
  ok("the two หมูพารวย spellings form another", gOf(pk)?.vendors.length === 2 && gOf(pk) !== gOf(fk));
  ok("an unrelated vendor is left alone", gOf(jg) === undefined);
  ok("another branch's twin is not mixed in", !gOf(fk)!.vendors.some((v) => v.id === otherBranchTwin));
  ok("the vendor with a tax id is suggested to keep", gOf(fk)!.suggestedKeepId === fk);

  console.log("\nrows that point at the twins:");
  const item = (s: number, n: string) => Number(db.prepare("INSERT INTO inventa_items (branch_id, name, supplier_id) VALUES (?,?,?)").run(B1, n, s).lastInsertRowid);
  const i1 = item(fk2, "มะนาว"), i2 = item(fk3, "ส้ม");
  const bill = (name: string, b = B1, extra = "") => Number(db.prepare(`INSERT INTO accounta_expenses (branch_id, bill_date, vendor_name, amount_total ${extra ? ", " + extra.split("=")[0] : ""}) VALUES (?, '2026-12-01', ?, 100 ${extra ? ", " + extra.split("=")[1] : ""})`).run(b, name).lastInsertRowid);
  const b1 = bill("FRESHKET จำกัด"), b2 = bill("fresh ket"), b3 = bill("Freshket"), bOther = bill("FRESHKET จำกัด", B2);
  const viewer = P.viewerOf({ id: U, role: "admin", adminBranchIds: [B1] });
  const GD = (db.prepare("SELECT name FROM accounta_categories WHERE code = 'GD'").get() as { name: string }).name;
  const pr = P.createPr({ branchId: B1, category: GD, title: "ของ", vendorId: fk2, items: [{ description: "x", qty: 1, unit: "", unit_price: 10 }] }, viewer);

  console.log("\nmerge:");
  ok("merging into the vendor itself is refused", throwsCode(() => V.mergeVendors({ branchId: B1, keepId: fk, mergeIds: [fk], userId: U }), "invalid"));
  ok("a vendor of another branch is refused", throwsCode(() => V.mergeVendors({ branchId: B1, keepId: fk, mergeIds: [otherBranchTwin], userId: U }), "branch_mismatch"));
  const r = V.mergeVendors({ branchId: B1, keepId: fk, mergeIds: [fk2, fk3], userId: U });
  ok("two twins merged", r.merged === 2);
  const sName = (id: number) => (db.prepare("SELECT vendor_name n FROM accounta_expenses WHERE id = ?").get(id) as { n: string }).n;
  ok("INVENTA items now belong to the kept vendor", (db.prepare("SELECT supplier_id s FROM inventa_items WHERE id = ?").get(i1) as { s: number }).s === fk && (db.prepare("SELECT supplier_id s FROM inventa_items WHERE id = ?").get(i2) as { s: number }).s === fk);
  ok("old bills carry the right name", sName(b1) === "Freshket" && sName(b2) === "Freshket" && sName(b3) === "Freshket");
  ok("another branch's bill is untouched", sName(bOther) === "FRESHKET จำกัด");
  const prRow = db.prepare("SELECT vendor_id, vendor_name FROM purchase_requests WHERE id = ?").get(pr) as { vendor_id: number; vendor_name: string };
  ok("the PR follows (id and name)", prRow.vendor_id === fk && prRow.vendor_name === "Freshket");
  const kept = db.prepare("SELECT * FROM inventa_suppliers WHERE id = ?").get(fk) as { line_group_id: string | null; category: string | null; tax_id: string | null };
  ok("blanks of the kept vendor were filled (LINE group, category); its tax id stayed", kept.line_group_id === "C" + "a".repeat(32) && kept.category === "วัตถุดิบ" && kept.tax_id === "0105558000111");
  const dead = db.prepare("SELECT active, merged_into FROM inventa_suppliers WHERE id = ?").get(fk2) as { active: number; merged_into: number };
  ok("the twin is kept inactive and points at the vendor", dead.active === 0 && dead.merged_into === fk);
  ok("the groups no longer list it", V.similarVendorGroups(B1).every((g) => !g.vendors.some((v) => v.id === fk2)));
  ok("typing the old name finds the right vendor instead of creating a twin", A.createVendor(B1, U, { name: "FRESHKET จำกัด" }) === fk);
  ok("the merge is in the history", V.recentMerges(B1).length === 2 && V.recentMerges(B1)[0].keepName === "Freshket");

  console.log("\nundo:");
  const mid = (db.prepare("SELECT id FROM vendor_merges WHERE merged_id = ?").get(fk2) as { id: number }).id;
  V.undoMerge(mid, B1, U);
  ok("the twin is back and active", (db.prepare("SELECT active, merged_into FROM inventa_suppliers WHERE id = ?").get(fk2) as { active: number; merged_into: number | null }).active === 1);
  ok("its item, bill and PR are back", (db.prepare("SELECT supplier_id s FROM inventa_items WHERE id = ?").get(i1) as { s: number }).s === fk2 && sName(b1) === "FRESHKET จำกัด"
    && (db.prepare("SELECT vendor_id v, vendor_name n FROM purchase_requests WHERE id = ?").get(pr) as { v: number; n: string }).v === fk2);
  ok("the other twin's rows stayed merged", sName(b2) === "Freshket" && (db.prepare("SELECT supplier_id s FROM inventa_items WHERE id = ?").get(i2) as { s: number }).s === fk);
  ok("an undone merge cannot be undone again", throwsCode(() => V.undoMerge(mid, B1, U), "already_undone"));
  ok("the filled blanks were put back", (db.prepare("SELECT line_group_id g FROM inventa_suppliers WHERE id = ?").get(fk) as { g: string | null }).g === null);

  console.log("\nchoose what to merge, and what to merge into (a new name):");
  const m1 = sup(B1, "AEON SUPERMARKET #01"), m2 = sup(B1, "AEON SUPERMARKET #02"), m3 = sup(B1, "AEON SUPERMARKET #02 NON-VAT ITEM"), other = sup(B1, "MAKRO");
  const idBill = (_vid: number | null, name: string) => Number(db.prepare("INSERT INTO accounta_expenses (branch_id, bill_date, vendor_name, amount_total) VALUES (?, '2026-12-02', ?, 50)").run(B1, name).lastInsertRowid);
  const e1 = idBill(m1, "AEON SUPERMARKET #01"), e2 = idBill(m2, "AEON SUPERMARKET #02"), e3 = idBill(m3, "ชื่อเก่าอื่น"), eo = idBill(other, "MAKRO");
  const rec = Number(db.prepare("INSERT INTO accounta_recurring_expenses (branch_id, vendor_name, amount_total, start_month) VALUES (?, 'AEON SUPERMARKET #02', 10, '2026-12')").run(B1).lastInsertRowid);
  const it3 = item(m3, "ไข่");
  const pr1 = P.createPr({ branchId: B1, category: GD, title: "ของ", vendorId: m1, items: [{ description: "x", qty: 1, unit: "", unit_price: 10 }] }, viewer);
  ok("a merge into a name that belongs to an unselected vendor is refused", throwsCode(() => V.mergeVendors({ branchId: B1, keepId: m1, mergeIds: [m2], userId: U, finalName: "MAKRO" }), "name_taken"));
  const res = V.mergeVendors({ branchId: B1, keepId: m1, mergeIds: [m2, m3], userId: U, finalName: "AEON" });
  const exp = (id: number) => db.prepare("SELECT vendor_id v, vendor_name n FROM accounta_expenses WHERE id = ?").get(id) as { v: number | null; n: string };
  ok("the merged vendor ends up with the chosen name", res.finalName === "AEON" && (db.prepare("SELECT name FROM inventa_suppliers WHERE id = ?").get(m1) as { name: string }).name === "AEON");
  ok("bills of the kept vendor AND of the twins carry the new name (found by name)", exp(e1).n === "AEON" && exp(e2).n === "AEON");
  ok("a bill whose name matches no selected vendor is left alone (bills are matched by name, never by the legacy id)", exp(e3).n === "ชื่อเก่าอื่น");
  ok("an unselected vendor is untouched", exp(eo).n === "MAKRO" && (db.prepare("SELECT active FROM inventa_suppliers WHERE id = ?").get(other) as { active: number }).active === 1);
  ok("recurring bills, items and PRs follow", (db.prepare("SELECT vendor_name n FROM accounta_recurring_expenses WHERE id = ?").get(rec) as { n: string }).n === "AEON"
    && (db.prepare("SELECT supplier_id s FROM inventa_items WHERE id = ?").get(it3) as { s: number }).s === m1
    && (db.prepare("SELECT vendor_name n FROM purchase_requests WHERE id = ?").get(pr1) as { n: string }).n === "AEON");
  ok("the history shows the rename", V.recentMerges(B1).slice(0, 2).some((m) => m.summary.includes("เปลี่ยนชื่อจาก")));
  const pv = V.previewVendors(B1, [m1, other, 99999]);
  ok("a hand-picked preview lists the active vendors with usage", pv.length === 2 && pv.find((x) => x.id === m1)!.usage.bills === 2);
  // undo both records of this merge (the rename belongs to the first one)
  const recs = db.prepare("SELECT id FROM vendor_merges WHERE keep_id = ? ORDER BY id").all(m1) as Array<{ id: number }>;
  for (const r2 of recs) V.undoMerge(r2.id, B1, U);
  ok("undo: the kept vendor has its old name back", (db.prepare("SELECT name FROM inventa_suppliers WHERE id = ?").get(m1) as { name: string }).name === "AEON SUPERMARKET #01");
  ok("undo: each bill has its old name back", exp(e1).n === "AEON SUPERMARKET #01" && exp(e2).n === "AEON SUPERMARKET #02" && exp(e3).n === "ชื่อเก่าอื่น");
  ok("undo: recurring bill, item and PR are back", (db.prepare("SELECT vendor_name n FROM accounta_recurring_expenses WHERE id = ?").get(rec) as { n: string }).n === "AEON SUPERMARKET #02"
    && (db.prepare("SELECT supplier_id s FROM inventa_items WHERE id = ?").get(it3) as { s: number }).s === m3
    && (db.prepare("SELECT vendor_name n FROM purchase_requests WHERE id = ?").get(pr1) as { n: string }).n === "AEON SUPERMARKET #01");

  console.log("\nwater vs electricity are not twins:");
  const w = sup(B1, "การประปาส่วนภูมิภาค สาขาศรีราชา"), e1x = sup(B1, "การไฟฟ้าส่วนภูมิภาค สาขาศรีราชา"), e2x = sup(B1, "การไฟฟ้าส่วนภูมิภาคสาขาศรีราชา");
  const g2 = V.similarVendorGroups(B1);
  const inGroup = (id: number) => g2.find((g) => g.vendors.some((v) => v.id === id));
  ok("the two electricity spellings are a group", inGroup(e1x) !== undefined && inGroup(e1x) === inGroup(e2x));
  ok("the water authority is NOT put in that group", inGroup(w) === undefined || inGroup(w) !== inGroup(e1x));
  ok("a real one-letter typo is still caught", V.similarityReason({ name: "Freshket Thailand", tax_id: null }, { name: "Freshkit Thailand", tax_id: null }) !== "");

  console.log("\nbranches of one company are kept apart:");
  const t1 = sup(B1, "บริษัท มิสเตอร์.ดี.ไอ.วาย. (กรุงเทพ) จำกัด (สาขาที่ 00267)", { tax_id: "0105558162529" });
  const t2 = sup(B1, "บริษัท มิสเตอร์.ดี.ไอ.วาย. (กรุงเทพ) จำกัด (สาขาที่ 01086)", { tax_id: "0105558162529" });
  const t3 = sup(B1, "บริษัท มิสเตอร์.ดี.ไอ.วาย. (กรุงเทพ) จำกัด (สาขาที่ 00267) ", { tax_id: "0105558162529" });
  const t4 = sup(B1, "บริษัท มิสเตอร์.ดี.ไอ.วาย. (กรุงเทพ) จำกัด", { tax_id: "0105558162529" });
  ok("branch markers are read", V.branchMarker("(สาขาที่ 00267)") === "00267" && V.branchMarker("การไฟฟ้า สาขาศรีราชา") === "ศรีราชา" && V.branchMarker("ร้านเอ") === null);
  ok("same tax id but different สาขาที่ → NOT similar", V.similarityReason({ name: "X (สาขาที่ 00267)", tax_id: "0105558162529" }, { name: "X (สาขาที่ 01086)", tax_id: "0105558162529" }) === "");
  ok("same tax id and the same marker → still similar", V.similarityReason({ name: "X (สาขาที่ 00267)", tax_id: "0105558162529" }, { name: "X  (สาขาที่ 00267)", tax_id: "0105558162529" }) !== "");
  ok("no marker vs a marker (same tax id) → still offered (the owner decides)", V.similarityReason({ name: "X", tax_id: "0105558162529" }, { name: "X (สาขาที่ 00267)", tax_id: "0105558162529" }) !== "");
  ok("two different named branches are apart", V.similarityReason({ name: "การไฟฟ้าส่วนภูมิภาค สาขาศรีราชา", tax_id: null }, { name: "การไฟฟ้าส่วนภูมิภาค สาขาระยอง", tax_id: null }) === "");
  const g3 = V.similarVendorGroups(B1);
  const withT = g3.find((g) => g.vendors.some((v) => v.id === t1));
  ok("00267 and 01086 are never in one group", !g3.some((g) => g.vendors.some((v) => v.id === t1) && g.vendors.some((v) => v.id === t2)));
  ok("the two 00267 entries (and the no-marker one) are a group", withT !== undefined && withT.vendors.some((v) => v.id === t3));
  const n = V.ignoreVendorPairs(B1, [t1, t3], U);
  ok("'not duplicates' stores the pair", n === 1);
  ok("…and the pair is not offered again", !V.similarVendorGroups(B1).some((g) => g.vendors.some((v) => v.id === t1) && g.vendors.some((v) => v.id === t3)));
  ok("ignoring is idempotent", V.ignoreVendorPairs(B1, [t1, t3], U) === 0);
  void t4;

  console.log(`\n${passed} passed, ${failed} failed`);
  cleanup();
  process.exit(failed ? 1 : 0);
})();
