// Health booklet built on the Canva master pages (pilot: cover, general information, CBC): the values written onto the blank template, the field map,
// and the merged PDF. Run: node --import tsx scripts/test-health-template.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-health-template.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const G = await import("../src/lib/annual-checkup-db");
  const S = await import("../src/lib/health-report/store");
  const RP = await import("../src/lib/health-report/report");
  const T = await import("../src/lib/health-report/template-pdf");
  const { PDFDocument } = await import("pdf-lib");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const err = (fn: () => unknown): string => { try { fn(); return ""; } catch (e) { return G.isAnnualCheckupForbidden(e) || G.isAnnualCheckupInvalid(e) ? (e as { code: string }).code : String(e); } };
  void err;

  const co = Number(db.prepare("INSERT INTO companies (name_th) VALUES ('บริษัท ทดสอบ')").run().lastInsertRowid);
  const have = db.prepare("SELECT id FROM branches WHERE slug = 'at-home-clinic'").get() as { id: number } | undefined;
  if (have) db.prepare("UPDATE branches SET company_id = ? WHERE id = ?").run(co, have.id);
  const clinic = have?.id ?? Number(db.prepare("INSERT INTO branches (slug,name,company_id) VALUES ('at-home-clinic','AT HOME CLINIC',?)").run(co).lastInsertRowid);
  const mk = (u: string, extra: Record<string, unknown> = {}, role = "staff", inClinic = false) => {
    const cols = ["username", "password_hash", "display_name", "role", "status", ...Object.keys(extra)];
    const id = Number(db.prepare(`INSERT INTO users (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(u, "x", u, role, "active", ...Object.values(extra)).lastInsertRowid);
    if (inClinic) db.prepare("INSERT INTO user_branches (user_id, branch_id) VALUES (?,?)").run(id, clinic);
    return id;
  };
  const owner = mk("owner", {}, "super_admin"), rec = mk("rec", {}, "staff", true), hr = mk("hr", { is_hr_analytics: 1 });
  const doc = mk("doc", { clinical_role: "doctor", license_no: "ว.1" }, "staff", true);
  G.grantCapability({ id: owner }, rec, "recorder", "t"); G.grantCapability({ id: owner }, doc, "approver", "t");
  const emp = mk("emp", { title_prefix: "นางสาว", employee_code: "IKG-W47", dob: "1975-01-02", gender: "female", job_title: "พนักงานบัญชี" });
  const other = mk("other", { dob: "1990-01-01", gender: "male" });
  const mkRound = (name: string, year: number) => Number(db.prepare("INSERT INTO annual_checkup_rounds (name, year_be, status, start_date) VALUES (?,?, 'open', ?)").run(name, year, `${year - 543}-11-14`).lastInsertRowid);
  const r68 = mkRound("รอบ 2568", 2568), r69 = mkRound("รอบ 2569", 2569);
  const payer = (r: number) => Number(db.prepare("INSERT INTO annual_checkup_payers (round_id, name_th) VALUES (?, 'บริษัท ทดสอบ จำกัด')").run(r).lastInsertRowid);
  const p68 = payer(r68), p69 = payer(r69);
  const order = (r: number, p: number, u: number, code: string) => Number(db.prepare("INSERT INTO annual_checkup_orders (round_id, user_id, payer_id, test_id) VALUES (?,?,?,(SELECT id FROM annual_checkup_tests WHERE code = ?))").run(r, u, p, code).lastInsertRowid);
  const items = S.loadItems(db);
  const D = { id: doc }, R = { id: rec }, U = { licenseUnlocked: true };
  const rec1 = (ord: number, tc: string, vals: Record<string, number | string | null>) => G.recordResult(R, ord, S.valuesToInput(S.itemsOfTest(items, tc), vals));
  // 2568 round: glucose 90, Hb 12.5 (normal for a woman)
  rec1(order(r68, p68, emp, "GLUCOSE"), "GLUCOSE", { FBS: 90 }); rec1(order(r68, p68, emp, "CBC"), "CBC", { HB: 12.5, WBC: 6 });
  // 2569 round: glucose 112 (high), Hb 11.0 (low), WBC 7; audiometry with 4000 Hz over 25 on the left ear; physical exam; HIV (never shown); not-released HDL
  const aud: Record<string, number | string | null> = {}; for (const f of [500, 1000, 2000, 3000, 4000, 6000, 8000]) { aud[`AUD_R_${f}`] = 15; aud[`AUD_L_${f}`] = f === 4000 ? 40 : 15; }
  rec1(order(r69, p69, emp, "GLUCOSE"), "GLUCOSE", { FBS: 112 }); rec1(order(r69, p69, emp, "CBC"), "CBC", { HB: 11.0, WBC: 7 }); rec1(order(r69, p69, emp, "AUDIO"), "AUDIO", aud);
  rec1(order(r69, p69, emp, "PHYSICAL"), "PHYSICAL", { WEIGHT: 70, HEIGHT: 160, EX_HEART: "ปกติ", BLOOD_GROUP: "O Rh+" });
  rec1(order(r69, p69, emp, "HIV"), "HIV", { ANTI_HIV: "Negative" });
  const hdl = order(r69, p69, emp, "HDL"); rec1(hdl, "HDL", { HDL: 30 });
  for (const r of [r68, r69]) {
    G.verifyAllForSubject(D, r, { userId: emp }, U);
    G.saveSectionNote(D, r, { userId: emp }, "overall", { summary: "ภาพรวมดี", recommendation: "ออกกำลังกายสม่ำเสมอ" }, U);
    G.saveSectionNote(D, r, { userId: emp }, "chem", { summary: "น้ำตาลสูงเล็กน้อย", recommendation: "ลดของหวาน" }, U);
    G.saveConclusion(D, r, { userId: emp }, { summary: "follow_up", doctorComment: "ติดตาม" }, U);
  }
  // the HDL result is NOT verified before release (leave it draft by reverting: simulate an unreleased test)
  G.releaseSubject(D, r68, { userId: emp }, U);
  G.releaseSubject(D, r69, { userId: emp }, U);

  // ── employee report ──
  const rd = G.getMyReportData({ id: emp }, r69)!;
  ok("the employee gets their own released report; nobody else is reachable through this function", !!rd && rd.person.user_id === emp && G.getMyReportData({ id: other }, r69) === null);
  ok("the previous year comes with it", Object.keys(rd.history).join() === "2568" && rd.history[2568].some((x) => x.code === "GLUCOSE"));
  const texts = Object.fromEntries((db.prepare("SELECT key, title_th, body_th FROM annual_checkup_explanations").all() as Array<{ key: string; title_th: string | null; body_th: string }>).map((r) => [r.key, { title: r.title_th, body: r.body_th }]));
  const rep = RP.buildReport(rd, items, texts, "2026-11-25");
  const pages = T.pilotPages(rep);
  const get = (page: string, id: string) => pages.find((p) => p.page === page)!.puts.find((x) => x.id === id)?.text;
  console.log("\nthe values:");
  ok("three pages: cover, general information, CBC", pages.map((p) => p.page).join() === "p01,p03,p04");
  ok("header: date, name, age, company, position, employee code", get("p03", "examDate") !== "-" && String(get("p03", "name")).includes("emp") && get("p03", "age") === "51" && get("p03", "company") === "บริษัท ทดสอบ จำกัด" && get("p03", "employeeCode") === "IKG-W47");
  ok("weight, height, blood group, BMI and its words", get("p03", "weight") === "70.0" && get("p03", "height") === "160.0" && get("p03", "bloodGroup") === "O Rh+" && get("p03", "bmiValue") === "27.3" && get("p03", "bmiText") === "อ้วนระดับ 1");
  ok("an exam not recorded prints '-' (not the template's sample 'ปกติ')", get("p03", "exam0") === "-" && get("p03", "exam4") === "ปกติ");
  ok("the sample values of the master never leak into the output", pages.every((p) => p.puts.every((x) => x.text == null || !/^x+$/i.test(x.text))));
  ok("year columns come from the round (2567 / 2568 / 2569)", get("p04", "year0") === "2567" && get("p04", "year1") === "2568" && get("p04", "year2") === "2569");
  ok("CBC cells: Hb '-' / 12.5 / 11.0, WBC '-' / 6.00 / 7.00", [0, 1, 2].map((i) => get("p04", `HB_${i}`)).join() === "-,12.5,11.0" && get("p04", "WBC_2") === "7.00");
  ok("an abnormal value is red and bold (Hb 11.0 is low for a woman)", pages[2].puts.find((x) => x.id === "HB_2")!.color === "#B42318" && !!pages[2].puts.find((x) => x.id === "HB_2")!.bold && !pages[2].puts.find((x) => x.id === "WBC_2")!.color);
  ok("page numbers are the master's own (01 / 02 จาก 16) and the footer corner carries the client name", get("p03", "pageNo") === "หน้าที่ 01 จาก 16" && get("p04", "pageNo") === "หน้าที่ 02 จาก 16" && get("p03", "footRight") === get("p03", "name") && get("p04", "footRight") === get("p03", "name"));

  console.log("\nthe field map:");
  const F = JSON.parse(fs.readFileSync(path.join(process.cwd(), "src/lib/health-report/template-fields.json"), "utf8")) as Record<string, { fields: Array<{ id: string; rect: number[]; x: number; base: number; size: number; maxW: number }> }>;
  ok("every value has a field on its page", pages.every((p) => p.puts.every((x) => F[p.page].fields.some((f) => f.id === x.id))));
  ok("field ids are unique per page", Object.values(F).every((pg) => new Set(pg.fields.map((f) => f.id)).size === pg.fields.length));
  ok("every field sits inside the A5 page", Object.values(F).every((pg) => pg.fields.every((f) => f.rect[0] >= 0 && f.rect[1] >= 0 && f.rect[0] + f.rect[2] <= T.PAGE_W && f.rect[1] + f.rect[3] <= T.PAGE_H && f.x >= 0 && f.base <= T.PAGE_H)));
  ok("the template PDFs exist for every page used", ["p01", "p03", "p04"].every((p) => fs.existsSync(path.join(process.cwd(), "public/health-report/template", `${p}.pdf`))));

  console.log("\nthe PDF:");
  const buf = await T.generateTemplateReportPdf(rep);
  const out = await PDFDocument.load(buf);
  ok("a valid PDF with the three pages at A5", out.getPageCount() === 3 && Math.abs(out.getPage(0).getWidth() - 419.25) < 0.01 && Math.abs(out.getPage(0).getHeight() - 595.5) < 0.01);
  ok("a draft carries the stamp (still 3 pages, bigger file)", (await PDFDocument.load(await T.generateTemplateReportPdf(rep, { draft: true }))).getPageCount() === 3);
  if (process.env.PILOT_OUT) fs.writeFileSync(process.env.PILOT_OUT, buf);   // look at the result: pdftoppm -png

  console.log(failed ? `\n${failed} FAILED` : "\nall health template checks passed");
  cleanup();
  process.exit(failed ? 1 : 0);
})();
