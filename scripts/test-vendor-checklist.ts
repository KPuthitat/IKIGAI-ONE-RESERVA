// ทะเบียน vendor + Check list 8 ข้อ. Run: node --import tsx scripts/test-vendor-checklist.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-vendor-checklist.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const V = await import("../src/lib/vendor-checklist");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const code = (fn: () => unknown): string | null => { try { fn(); return null; } catch (e) { return e instanceof V.VendorRegError ? e.code : `other:${(e as Error).message}`; } };

  const b1 = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('a','A')").run().lastInsertRowid);
  const b2 = Number(db.prepare("INSERT INTO branches (slug, name) VALUES ('b','B')").run().lastInsertRowid);
  const mkUser = (u: string) => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES (?,?,?,'admin','active')").run(u, "x", u).lastInsertRowid);
  const buyer = mkUser("buyer"), boss = mkUser("boss");
  const staff = { id: buyer, canApprove: false }, approver = { id: boss, canApprove: true };
  const full: import("../src/lib/vendor-checklist").Checklist = { vat: "yes", creditDays: 30, payMethods: ["transfer", "cheque"], invoiceType: "tax_invoice", billWithGoods: "yes", docsOnline: "yes", docsChannel: "LINE", deliveryDays: [1, 3, 5], leadDays: 2 };

  // an old vendor that was never registered
  db.prepare("INSERT INTO inventa_suppliers (branch_id, name, active) VALUES (?, 'ร้านเก่า', 1)").run(b1);
  const old = V.listRegistrations(b1)[0];
  ok("an existing vendor shows as never registered with nothing answered", old.status === null && old.answered === 0);

  console.log("answers");
  ok("eight questions are counted; delivery days need at least one day", V.answeredCount(full) === 8 && V.answeredCount({ ...full, deliveryDays: [] }) === 7 && V.answeredCount(V.EMPTY_CHECKLIST) === 0);
  ok("credit 0 days counts as an answer (no credit), not as blank", V.answeredCount({ ...V.EMPTY_CHECKLIST, creditDays: 0 }) === 1);
  const dirty = V.normalizeChecklist({ vat: "maybe", creditDays: -5, payMethods: ["transfer", "bitcoin", "transfer"], invoiceType: "x", deliveryDays: [1, 9, 1, 0], leadDays: 500, docsOnline: "yes", docsChannel: "  LINE  " });
  ok("junk input becomes 'not answered' and duplicates collapse", dirty.vat === null && dirty.creditDays === null && dirty.payMethods.join() === "transfer" && dirty.invoiceType === null && dirty.deliveryDays.join() === "0,1" && dirty.leadDays === null && dirty.docsChannel === "LINE");

  console.log("register / approve");
  const id = V.saveRegistration(b1, staff, { name: "  บริษัท ซัพพลาย จำกัด ", taxId: "0105500000000", checklist: full });
  let r = V.getRegistration(id, b1)!;
  ok("purchasing staff registers a new vendor with all eight answers → รออนุมัติ", r.name === "บริษัท ซัพพลาย จำกัด" && r.status === "pending" && r.answered === 8);
  ok("the answers are stored as given", r.checklist.vat === "yes" && r.checklist.creditDays === 30 && r.checklist.payMethods.join() === "transfer,cheque" && r.checklist.invoiceType === "tax_invoice" && r.checklist.deliveryDays.join() === "1,3,5" && r.checklist.leadDays === 2 && r.checklist.docsChannel === "LINE");
  ok("staff cannot approve", code(() => V.approveRegistration(id, b1, staff)) === "forbidden");
  V.approveRegistration(id, b1, approver);
  r = V.getRegistration(id, b1)!;
  ok("an approver approves it, with who and when", r.status === "approved" && r.approvedByName === "boss" && r.approvedAt != null);
  ok("approving something not waiting is refused", code(() => V.approveRegistration(id, b1, approver)) === "nothing_to_approve");

  console.log("drafts, edits, scope");
  const d = V.saveRegistration(b1, staff, { name: "ร้านร่าง", checklist: { ...full, leadDays: null, vat: null } });
  ok("fewer than eight answers saves a draft (nothing is blocked, work can continue)", V.getRegistration(d, b1)!.status === "draft" && V.getRegistration(d, b1)!.answered === 6);
  ok("a draft cannot be approved", code(() => V.approveRegistration(d, b1, approver)) === "not_complete");
  V.saveRegistration(b1, staff, { vendorId: id, name: "บริษัท ซัพพลาย จำกัด", checklist: { ...full, creditDays: 45 } });
  ok("a staff edit of an approved vendor sends it back for approval", V.getRegistration(id, b1)!.status === "pending" && V.getRegistration(id, b1)!.checklist.creditDays === 45);
  V.saveRegistration(b1, approver, { vendorId: id, name: "บริษัท ซัพพลาย จำกัด", checklist: full });
  ok("an approver saving a complete checklist approves it directly", V.getRegistration(id, b1)!.status === "approved");
  V.saveRegistration(b1, approver, { vendorId: old.id, name: "ร้านเก่า", checklist: full });
  ok("an old vendor can be registered in place (same id, no duplicate)", V.listRegistrations(b1).filter((x) => x.name === "ร้านเก่า").length === 1 && V.getRegistration(old.id, b1)!.status === "approved");
  ok("duplicate names in a branch are refused (any case)", code(() => V.saveRegistration(b1, staff, { name: "บริษัท ซัพพลาย จำกัด", checklist: full })) === "duplicate_name" && code(() => V.saveRegistration(b1, staff, { name: "ร้านร่าง", checklist: full })) === "duplicate_name");
  ok("a name is required", code(() => V.saveRegistration(b1, staff, { name: "  ", checklist: full })) === "name_required");
  ok("another branch cannot touch this branch's vendor", V.getRegistration(id, b2) === null && code(() => V.saveRegistration(b2, staff, { vendorId: id, name: "x", checklist: full })) === "not_found");
  ok("the same name can exist in another branch", V.saveRegistration(b2, staff, { name: "บริษัท ซัพพลาย จำกัด", checklist: full }) > 0);

  console.log("summary");
  const sum = V.checklistSummary(full);
  ok("the summary line reads the answers back", sum.includes("มี VAT") && sum.includes("เครดิต 30 วัน") && sum.includes("โอนเงิน/เช็ค") && sum.includes("ส่งวัน จ, พ, ศ") && sum.includes("ถึงใน 2 วัน") && sum.includes("LINE"));
  ok("no credit / same day read naturally", V.checklistSummary({ ...full, creditDays: 0, leadDays: 0 }).includes("ไม่มีเครดิต") && V.checklistSummary({ ...full, leadDays: 0 }).includes("ถึงภายในวันเดียวกัน"));

  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall vendor-checklist checks passed");
})();
