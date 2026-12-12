// CLINICA "ยอดวางบิลอื่นๆ" (owner 2026-12-12): hand-keyed bills outside HIS count in the month report and post to ACCOUNTA.
// Run: node --import tsx scripts/test-clinica-other-bills.ts
import fs from "node:fs";
import path from "node:path";

const TMP = path.join(process.cwd(), "data", "test-clinica-other.db");
for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } }
fs.mkdirSync(path.dirname(TMP), { recursive: true });
process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const O = await import("../src/lib/clinica-other");
  const { clinicaMonth } = await import("../src/lib/clinica-analytics");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('AT HOME CLINIC')").run().lastInsertRowid);
  const br = Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('clinic','AT HOME',?)").run(co).lastInsertRowid);
  const uid = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('adm','x','Adm','admin','active')").run().lastInsertRowid);
  db.prepare("INSERT INTO clinica_bills (branch_id,bill_no,bill_date,payer_group,net,paid,due) VALUES (?,?,?,?,?,?,?)").run(br, "B1", "2026-11-10", "ประกัน A", 1000, 1000, 0);
  db.prepare("INSERT INTO clinica_bills (branch_id,bill_no,bill_date,payer_group,net,paid,due) VALUES (?,?,?,?,?,?,?)").run(br, "B2", "2026-11-12", "บริษัท X", 5000, 0, 5000);

  const base = clinicaMonth(br, 2026, 11);
  ok("baseline net 6,000 / 2 bills", base.billNet === 6000 && base.billCount === 2);

  ok("rejects bad date/customer/amount",
    O.addOtherBill(br, uid, { billDate: "2026-02-30", customer: "Z", amount: 1 }).ok === false
    && O.addOtherBill(br, uid, { billDate: "2026-11-15", customer: " ", amount: 1 }).ok === false
    && O.addOtherBill(br, uid, { billDate: "2026-11-15", customer: "Z", amount: 0 }).ok === false);

  const a = O.addOtherBill(br, uid, { billDate: "2026-11-15", customer: "บริษัท Y", docNo: "INV-9", amount: 20000 });
  ok("add ok", a.ok);
  const m = clinicaMonth(br, 2026, 11);
  ok("net includes the keyed bill (26,000) but the bill count stays real (2)", m.billNet === 26000 && m.billCount === 2);
  ok("receivable total includes it", m.arTotal === 25000);
  ok("payer mix has the customer", m.payers.some((p) => p.group === "บริษัท Y" && p.net === 20000 && p.due === 20000));
  ok("category row added", m.categories.some((c) => c.key === "other_bills" && c.net === 20000));

  const inc = () => db.prepare("SELECT * FROM accounta_income WHERE branch_id=? AND source='clinic_other'").all(br) as Array<{ amount: number; is_outstanding: number; settled_date: string | null; channel: string; ref: string }>;
  ok("ACCOUNTA open receivable posted", inc().length === 1 && inc()[0].amount === 20000 && inc()[0].is_outstanding === 1 && inc()[0].settled_date === null && inc()[0].channel === "บริษัท Y");

  const d = O.addOtherBill(br, uid, { billDate: "2026-11-13", customer: "บริษัท X", amount: 5000 });
  ok("duplicate of a HIS bill (same payer, amount, ±3d) is warned", !d.ok && d.error === "possible_duplicate" && d.duplicate?.billNo === "B2");
  ok("forced add goes through", O.addOtherBill(br, uid, { billDate: "2026-11-13", customer: "บริษัท X", amount: 5000 }, true).ok);

  ok("pay before bill date refused", (O.payOtherBill(br, uid, a.ok ? a.id : 0, "2026-11-01", "ธนาคาร") as { ok: boolean }).ok === false);
  ok("pay ok", O.payOtherBill(br, uid, a.ok ? a.id : 0, "2026-11-25", "ธนาคาร").ok);
  const p = inc().find((r) => r.amount === 20000)!;
  ok("paid → settled on the paid date", p.settled_date === "2026-11-25");
  ok("month AR drops", clinicaMonth(br, 2026, 11).arTotal === 10000);
  ok("unpay re-opens", O.payOtherBill(br, uid, a.ok ? a.id : 0, null, null).ok && inc().find((r) => r.amount === 20000)!.settled_date === null);

  ok("edit works", O.updateOtherBill(br, uid, a.ok ? a.id : 0, { billDate: "2026-11-15", customer: "บริษัท Y", amount: 18000 }).ok && clinicaMonth(br, 2026, 11).billNet === 29000);
  ok("delete removes it everywhere", O.deleteOtherBill(br, uid, a.ok ? a.id : 0).ok && inc().length === 1 && O.listOtherBills(br, "2026-11").month.length === 1);
  ok("other branch cannot touch it", (O.deleteOtherBill(br + 99, uid, 1) as { ok: boolean }).ok === false);

  for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } }
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log("all passed");
})();
