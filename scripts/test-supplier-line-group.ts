// The PO as a document: share token, vendor copy without prices, the vendor's LINE group (owner 2026-12-07 / 2026-12-11).
// Run:  node --import tsx scripts/test-supplier-line-group.ts
import fs from "node:fs";
import path from "node:path";

const TMP = path.join(process.cwd(), "data", "test-supplier-line-group.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup();
fs.mkdirSync(path.dirname(TMP), { recursive: true });
process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const S = await import("../src/lib/supplier-notify");
  const D = await import("../src/lib/purchase-po-doc");
  const { generatePoPdf } = await import("../src/lib/inventa-po-pdf");
  const db = getDb();
  let passed = 0, failed = 0;
  const ok = (n: string, c: boolean) => { if (c) { passed++; console.log(`  ✓ ${n}`); } else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

  const co = Number(db.prepare("INSERT INTO companies (name_th, tax_id) VALUES ('บริษัททดสอบ','0105500000000')").run().lastInsertRowid);
  const B = Number(db.prepare("INSERT INTO branches (slug, name, company_id) VALUES ('b1','B1',?)").run(co).lastInsertRowid);
  const u = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('u','x','ผู้ขอ','staff','active')").run().lastInsertRowid);
  const G1 = "C" + "a".repeat(32);
  const sup = (name: string, g: string | null) => Number(db.prepare("INSERT INTO inventa_suppliers (branch_id, name, line_group_id) VALUES (?,?,?)").run(B, name, g).lastInsertRowid);
  const s1 = sup("ร้านลุงสม", G1), s2 = sup("ร้านไม่มีกลุ่ม", null);
  const item = Number(db.prepare("INSERT INTO inventa_items (branch_id, name, item_code) VALUES (?,?,?)").run(B, "หมูสามชั้น", "PK01").lastInsertRowid);
  const mk = (vendor: number, vendorName: string, lump: boolean) => {
    const pr = Number(db.prepare("INSERT INTO purchase_requests (pr_no, branch_id, kind, category, title, status, total, subtotal, vendor_id, vendor_name, requested_by, lump_sum, lump_note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)").run(`PR-${Math.random()}`, B, "opex", "x", "หมูพารวย", "ordered", 4000, 4000, vendor, vendorName, u, lump ? 1 : 0, lump ? "หมูสามชั้นตามที่ตกลงทางโทรศัพท์" : "").lastInsertRowid);
    db.prepare("INSERT INTO purchase_request_items (pr_id, line_no, description, qty, unit, unit_price, amount, inventa_item_id) VALUES (?,1,?,?,?,?,?,?)").run(pr, "หมูสามชั้น", 10, "กก.", 400, 4000, lump ? null : item);
    db.prepare("INSERT INTO purchase_orders (po_no, pr_id, vendor_id, vendor_name, total, issued_by) VALUES (?,?,?,?,4000,?)").run(`PO-2026-${pr}`, pr, vendor, vendorName, u);
    return pr;
  };
  const a = mk(s1, "ร้านลุงสม", false), b = mk(s2, "ร้านไม่มีกลุ่ม", true);

  ok("group id validation", S.normalizeGroupId(G1) === G1 && S.normalizeGroupId("") === null && S.normalizeGroupId(" ") === null && S.normalizeGroupId("U123") === undefined && S.normalizeGroupId("C12") === undefined);
  ok("a PR with no PO has no token", D.ensurePoToken(999999) === null);
  const t = D.ensurePoToken(a)!;
  ok("the share token is 32 hex chars, stable, and validates only for its own PO", /^[0-9a-f]{32}$/.test(t) && D.ensurePoToken(a) === t && D.poTokenValid(a, t) && !D.poTokenValid(b, t) && !D.poTokenValid(a, "x") && !D.poTokenValid(a, null));
  ok("the vendor link points at the PDF route with the token", (D.supplierPoUrl(a) ?? "").endsWith(`/api/purchasing/po/${a}/pdf?token=${t}`));
  ok("the vendor's LINE group is found only when the supplier has one", D.supplierGroupOf(a)?.groupId === G1 && D.supplierGroupOf(b) === null);

  const internal = D.poPdfData(a, false)!, vendor = D.poPdfData(a, true)!;
  ok("PDF data carries the PO number, the vendor, the buyer company and the lines", internal.poNo === `PO-2026-${a}` && internal.supplierName === "ร้านลุงสม" && internal.buyerName === "บริษัททดสอบ" && internal.lines.length === 1 && internal.lines[0].item_code === "PK01" && internal.lines[0].order_qty === 10);
  ok("the vendor copy hides the cost, the internal copy keeps it", vendor.hideCost === true && internal.hideCost === false);
  ok("a lump-sum PO prints its typed description in its own detail box", /หมูสามชั้นตามที่ตกลง/.test(D.poPdfData(b, true)!.detail ?? "") && !/หมูสามชั้นตามที่ตกลง/.test(D.poPdfData(b, true)!.note ?? ""));
  ok("a PO with item lines has no detail box", !D.poPdfData(a, true)!.detail);
  db.prepare("UPDATE purchase_requests SET pay_terms = 'credit', credit_days = 30 WHERE id = ?").run(b);
  ok("the payment terms are printed on the PO (and so in the vendor LINE message)", /เงื่อนไขชำระเงิน: เครดิต 30 วัน/.test(D.poPdfData(b, true)!.note ?? ""));
  const pdf = await generatePoPdf(vendor);
  ok("a real PDF is produced", pdf.length > 1000 && pdf.subarray(0, 4).toString() === "%PDF");
  ok("no OA configured → sending to the vendor's LINE group is a quiet false", (await D.sendPoToSupplier(a)) === false);

  console.log(`\n${passed} passed, ${failed} failed`);
  cleanup();
  process.exit(failed ? 1 : 0);
})();
