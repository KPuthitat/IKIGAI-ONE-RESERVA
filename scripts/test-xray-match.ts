// Chest X-ray bulk attach: file name → person matching. Run: node --import tsx scripts/test-xray-match.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-xray-match.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const { matchXrayFiles } = await import("../src/lib/health-report/xray-match");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const mk = (u: string, name: string, code: string) => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,employee_code) VALUES (?,?,?,?,?,?)").run(u, "x", name, "staff", "active", code).lastInsertRowid);
  const G = await import("../src/lib/annual-checkup-db");
  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บริษัท ทดสอบ')").run().lastInsertRowid);
  const have = db.prepare("SELECT id FROM branches WHERE slug = 'at-home-clinic'").get() as { id: number } | undefined;
  if (have) db.prepare("UPDATE branches SET company_id = ? WHERE id = ?").run(co, have.id);
  const clinic = have?.id ?? Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('at-home-clinic','AT HOME CLINIC',?)").run(co).lastInsertRowid);
  const owner = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status) VALUES ('owner','x','owner','super_admin','active')").run().lastInsertRowid);
  const nurse = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,clinical_role) VALUES ('nurse','x','nurse','staff','active','nurse')").run().lastInsertRowid);
  db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?,?)").run(nurse, clinic);
  G.grantCapability({ id: owner }, nurse, "recorder", "test");
  const doc = Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,clinical_role,license_no) VALUES ('doc','x','doc','staff','active','doctor','ว.12345')").run().lastInsertRowid);
  db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?,?)").run(doc, clinic);
  G.grantCapability({ id: owner }, doc, "approver", "test");
  const a = mk("a", "สมชาย ใจดี", "IKG-1"), b = mk("b", "สมหญิง รักงาน", "IKG-2"), c = mk("c", "มานะ อดทน", "IKG-3"), d = mk("d", "ไม่มีเอกซเรย์ คนนี้", "IKG-4");
  const round = Number(db.prepare("INSERT INTO annual_checkup_rounds (name, year_be, status) VALUES ('รอบ', 2569, 'open')").run().lastInsertRowid);
  const cxr = (db.prepare("SELECT id FROM annual_checkup_tests WHERE code = 'CXR'").get() as { id: number } | undefined)?.id;
  ok("CXR test is seeded", cxr != null);
  const other = (db.prepare("SELECT id FROM annual_checkup_tests WHERE code <> 'CXR' LIMIT 1").get() as { id: number }).id;
  const order = (u: number, t: number) => Number(db.prepare("INSERT INTO annual_checkup_orders (round_id, user_id, test_id) VALUES (?,?,?)").run(round, u, t).lastInsertRowid);
  const oa = order(a, cxr!), ob = order(b, cxr!), oc = order(c, cxr!); order(d, other);
  db.prepare("INSERT INTO annual_checkup_exam_codes (round_id, user_id, exam_code, created_by) VALUES (?,?,?,?)").run(round, a, "AHC69-0001", nurse);
  db.prepare("INSERT INTO annual_checkup_results (order_id, file_path, file_mime, recorded_by) VALUES (?,?,?,?)").run(ob, "x.pdf", "application/pdf", nurse);
  db.prepare("INSERT INTO annual_checkup_results (order_id, recorded_by) VALUES (?,?)").run(oc, nurse);
  db.prepare("UPDATE annual_checkup_results SET status = 'verified', verified_by = ?, verified_at = CURRENT_TIMESTAMP WHERE order_id = ?").run(doc, oc);

  const m = matchXrayFiles(db, round, ["AHC69-0001.pdf", "สมหญิง รักงาน.jpg", "IKG-3_cxr.png", "IKG-4.jpg", "ใครไม่รู้.pdf", "notes.txt", "ahc69-0001 copy.jpg"]);
  ok("exam code → ready", m[0].status === "ready" && m[0].orderId === oa);
  ok("full name → replace (already has a file)", m[1].status === "replace" && m[1].orderId === ob);
  ok("employee code → locked (verified)", m[2].status === "locked");
  ok("person without CXR order → no_order", m[3].status === "no_order");
  ok("unknown name → no_person", m[4].status === "no_person");
  ok("wrong type → bad_type", m[5].status === "bad_type");
  ok("second file for the same person in a batch → ambiguous", m[6].status === "ambiguous");
  cleanup();
  if (failed) { console.error(`${failed} failed`); process.exit(1); }
  console.log("all passed");
})();
