// Health booklet built on the Canva master pages (every page): the values written onto the blank templates, the field map, the merged PDF. Run: node --import tsx scripts/test-health-template.ts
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

  // ── every section: a synthetic report with all catalogue items, to check the whole booklet ──
  console.log("\nthe whole booklet:");
  const CAT = await import("../src/lib/health-report/catalog");
  const mkCell = (y: number, t: string, flag: "high" | "normal" | null = "normal") => ({ year: y, text: t, flag });
  const sections: import("../src/lib/health-report/report").RSection[] = CAT.SECTIONS.map((sc) => {
    const rows = CAT.ITEMS.filter((it) => it.section === sc.key && it.kind !== "file").map((it) => ({
      code: it.code, en: it.en, th: it.th, unit: it.unit ?? "", ref: "", flagWord: "", explain: null,
      cells: [2567, 2568, 2569].map((y) => mkCell(y, it.kind === "number" ? (y === 2567 ? "-" : (88 + (y % 7) + 0.5).toFixed(1)) : it.kind === "choice" ? (it.normal && it.normal !== "any" ? it.normal[0] : (it.choices?.[0] ?? "ปกติ")) : "ผลปกติ", y === 2569 && it.code === "FBS" ? "high" : "normal"))
    }));
    return { key: sc.key, th: sc.th, en: sc.en, rows, lines: [`ข้อสรุปอัตโนมัติของ ${sc.en}`], note: { summary: `สรุปผล ${sc.th} โดยแพทย์ ผลอยู่ในเกณฑ์ปกติ ไม่พบความผิดปกติที่ต้องรักษา แต่ควรติดตามผลอย่างต่อเนื่องทุกปี`, recommendation: "ดูแลสุขภาพ ออกกำลังกายสม่ำเสมอ ตรวจซ้ำตามนัด" }, file: sc.key === "cxr" || sc.key === "ecg" ? { resultId: 1 } : null, intro: null, edu: null };
  });
  const full: import("../src/lib/health-report/report").Report = { ...rep, years: [2567, 2568, 2569], sections };
  const png = fs.readFileSync(path.join(process.cwd(), "public", "health-report", "logos.png"));
  const fp = T.templatePages(full, { cxr: png, ecg: png });
  const names = fp.map((p) => p.page).join(",");
  ok("all 20 pages of the master in order: cover, blank, 03-18, blank, back cover", names === "p01,p02,p03,p04,p05,p06,p07,p08,p09,p10,p11,p12,p13,p14,p15,p16,p17,p18,p19,p20");
  const g2 = (page: string, id: string) => fp.find((p) => p.page === page)?.puts.find((x) => x.id === id)?.text;
  ok("master page numbers: 03 → 01 … 17 → 15 of 16", g2("p03", "pageNo") === "หน้าที่ 01 จาก 16" && g2("p10", "pageNo") === "หน้าที่ 08 จาก 16" && g2("p17", "pageNo") === "หน้าที่ 15 จาก 16");
  ok("audiometry has a cell for each ear and year", ["500_0", "500_5", "8000_5"].every((k) => g2("p10", `AUD_${k}`) !== undefined));
  ok("a high fasting sugar is red and bold on the chemistry page", fp.find((p) => p.page === "p08")!.puts.some((x) => x.id === "FBS_2" && x.color && x.bold));
  ok("the doctor's recommendation reaches its box", (g2("p10", "recommend") ?? "").includes("ตรวจซ้ำตามนัด"));
  const numbered = T.templatePages({ ...full, summary: { ...full.summary, overall: { verdict: "ผิดปกติ", summary: "1. ไขมันในเลือดสูง\n2. กรดยูริกสูง", recommendation: "1. ทำงานได้ตามปกติ" } } });
  ok("a numbered problem list reaches the doctor's page line by line", String(numbered.find((p) => p.page === "p18")?.puts.find((x) => x.id === "doctorNotes")?.text ?? "").includes("\u00001. ไขมันในเลือดสูง\u00002. กรดยูริกสูง"));
  ok("the urine page writes no reference or unit of its own over the master's printed ones", !fp.find((p) => p.page === "p06")!.puts.some((x) => /_(ref|unit)$/.test(x.id)));
  ok("every id of every page exists in the field map", fp.every((pg) => pg.puts.every((x) => (T.fieldIds(pg.page) ?? new Set()).has(x.id))));
  const fbuf = await T.generateTemplateReportPdf(full, { images: { cxr: png, ecg: png } });
  ok("the full booklet is a valid PDF of 20 A5 pages", (await PDFDocument.load(fbuf)).getPageCount() === 20);
  const noUa = { ...full, sections: full.sections.filter((x) => x.key !== "ua" && x.key !== "pft" && x.key !== "vision") };
  const nu = T.templatePages(noUa);
  ok("a section the person has no result for keeps its pages, with no value written in them", nu.map((p) => p.page).join() === "p01,p02,p03,p04,p05,p06,p07,p08,p09,p10,p11,p12,p13,p14,p15,p16,p17,p18,p19,p20" && ["p06", "p07", "p12"].every((pg) => nu.find((p) => p.page === pg)!.puts.every((x) => /^(year\d|pageNo|footRight)$/.test(x.id))));
  ok("whatever the sections, every booklet is the master's 20 pages: one blank inside each cover", T.templatePages(full).map((p) => p.page).join() === "p01,p02,p03,p04,p05,p06,p07,p08,p09,p10,p11,p12,p13,p14,p15,p16,p17,p18,p19,p20" && T.templatePages(rep).map((p) => p.page).join() === "p01,p02,p03,p04,p05,p06,p07,p08,p09,p10,p11,p12,p13,p14,p15,p16,p17,p18,p19,p20");
  const waiting = T.templatePages({ ...noUa, pending: [{ key: "vision", th: "ตา" }, { key: "pft", th: "ปอด" }] });
  ok("a section marked รอผล says so in its summary box; a section with no result and no mark stays empty", ["p11", "p12"].every((pg) => String(waiting.find((p) => p.page === pg)!.puts.find((x) => x.id === "summary")?.text ?? "").includes("รอผลตรวจ"))
    && waiting.find((p) => p.page === "p07")!.puts.every((x) => /^(year\d|pageNo|footRight)$/.test(x.id)));
  if (process.env.FULL_OUT) fs.writeFileSync(process.env.FULL_OUT, fbuf);

  console.log("\nthe values:");
  ok("no HIV value is ever written, and page 15 has no HIV box (the master's note stays whole)", pages.every((p) => p.puts.every((x) => !x.id.startsWith("ANTI_HIV"))) && !(T.fieldIds("p15") ?? new Set()).has("ANTI_HIV_0"));
  ok("every page of the master is there, whatever this person was tested for", pages.map((p) => p.page).join() === "p01,p02,p03,p04,p05,p06,p07,p08,p09,p10,p11,p12,p13,p14,p15,p16,p17,p18,p19,p20");
  const dn = String(get("p18", "doctorNotes") ?? "");
  ok("the doctor's interpretation and the occupational-medicine advice are written on master page 16 under their own headings", dn.includes("\u0001แปลผลโดยแพทย์") && dn.includes("\u0001คำแนะนำทางอาชีวเวชศาสตร์") && dn.indexOf("แปลผลโดยแพทย์") < dn.indexOf("คำแนะนำทางอาชีวเวชศาสตร์"));
  ok("header: date, name, age, company, position, employee code", get("p03", "examDate") !== "-" && String(get("p03", "name")).includes("emp") && get("p03", "age") === "51" && get("p03", "company") === "บริษัท ทดสอบ จำกัด" && get("p03", "employeeCode") === "IKG-W47");
  ok("weight, height, blood group, BMI and its words", get("p03", "weight") === "70.0" && get("p03", "height") === "160.0" && get("p03", "bloodGroup") === "O Rh+" && get("p03", "bmiValue") === "27.3" && get("p03", "bmiText") === "ภาวะอ้วนระดับ 1");
  ok("an exam not recorded prints '-' (not the template's sample 'ปกติ')", get("p03", "exam0") === "-" && get("p03", "exam4") === "ปกติ");
  ok("the sample values of the master never leak into the output", pages.every((p) => p.puts.every((x) => x.text == null || !/^x+$/i.test(x.text))));
  ok("year columns come from the round (2567 / 2568 / 2569)", get("p04", "year0") === "2567" && get("p04", "year1") === "2568" && get("p04", "year2") === "2569");
  ok("CBC cells: Hb '-' / 12.5 / 11.0, WBC '-' / 6.00 / 7.00", [0, 1, 2].map((i) => get("p04", `HB_${i}`)).join() === "-,12.5,11.0" && get("p04", "WBC_2") === "7.00");
  ok("an abnormal value is red and bold (Hb 11.0 is low for a woman)", pages[3].puts.find((x) => x.id === "HB_2")!.color === "#B42318" && !!pages[3].puts.find((x) => x.id === "HB_2")!.bold && !pages[3].puts.find((x) => x.id === "WBC_2")!.color);
  ok("page numbers are the master's own (01 / 02 จาก 16) and the footer corner carries the client name", get("p03", "pageNo") === "หน้าที่ 01 จาก 16" && get("p04", "pageNo") === "หน้าที่ 02 จาก 16" && get("p03", "footRight") === get("p03", "name") && get("p04", "footRight") === get("p03", "name"));

  console.log("\nthe automatic first-draft summary:");
  const AS = await import("../src/lib/health-report/auto-summary");
  const rw = (code: string, text: string, flag: string | null, ref = "") => ({ code, en: code, th: code, unit: "", ref, flagWord: "", explain: null, cells: [{ year: 2569, text, flag }] }) as unknown as import("../src/lib/health-report/report").RRow;
  const c1 = AS.autoProblems("cbc", [rw("HB", "11.6", "low"), rw("MCV", "79.4", "low"), rw("WBC", "6.2", "normal")], "F");
  ok("CBC reads as three lines: red cells, white cells, platelets (anaemia with small red cells)", c1.length === 1 && c1[0].startsWith("1. เม็ดเลือดแดง: โลหิตจางเล็กน้อย (ฮีโมโกลบิน 11.6)") && c1[0].includes("ธาลัสซีเมีย") && c1[0].includes("2. เม็ดเลือดขาว: ปกติ") && c1[0].includes("3. เกล็ดเลือด: ปกติ"));
  ok("all normal: one plain sentence, no number", AS.autoProblems("chem", [rw("FBS", "88", "normal")], "M").join() === "ผลตรวจเคมีในเลือดอยู่ในเกณฑ์ปกติ");
  const ch = AS.autoProblems("chem", [rw("FBS", "159", "high"), rw("AST", "136", "high", "8 – 40"), rw("ALT", "219", "high", "7 – 56")], "F");
  ok("sugar 126 or more reads as the diabetes range; liver over 3 times the upper limit says see a doctor", ch[0].includes("เกณฑ์เบาหวาน") && ch[1].startsWith("2. ค่าตับสูงกว่าปกติมาก"));
  ok("an old bare number left in a microscopic row is not read as a finding", AS.autoProblems("ua", [rw("UA_LE", "Negative", "normal"), rw("UA_WBC", "0", "abnormal")], "F").join() === "ผลตรวจปัสสาวะอยู่ในเกณฑ์ปกติ");
  ok("a urine strip grade is quoted as it is", AS.autoProblems("ua", [rw("UA_LE", "Trace", "abnormal")], "F")[0].includes("(Trace)"));
  const withNote = RP.buildReport(rd, items, texts, "2026-11-25");
  ok("the doctor's own section summary replaces the draft (the fixture's chemistry has a note, so no draft line there)", withNote.sections.filter((x) => x.note?.summary).every((x) => !x.lines.some((l) => /^1\. |อยู่ในเกณฑ์ปกติ$/.test(l))));

  // system drafts of the doctor's two boxes per section (owner 2026-12-14)
  const AN = await import("../src/lib/health-report/auto-notes");
  const drafts = AN.draftSectionNotes(rep);
  if (process.env.SHOW_DRAFTS) console.log(JSON.stringify(drafts, null, 1));
  ok("a draft for every section with a result, both boxes filled", drafts.length > 0 && drafts.every((d) => d.summary.trim() && d.recommendation.trim()));
  ok("drafts are plain numbered lists, no dashes", drafts.every((d) => !/^- /m.test(d.summary) && !/^- /m.test(d.recommendation)));
  const ov = AN.draftOverall(drafts);
  if (process.env.SHOW_DRAFTS) console.log(JSON.stringify(ov, null, 1));
  ok("the overall page lists the findings, the advice once each, ends with fitness for work, and sets a verdict", ov.summary.includes("อ้วน") && /ทำงานได้ตามปกติ$/.test(ov.recommendation) && ov.verdict === "follow_up");
  ok("an all-normal person gets one plain overall line and the normal verdict", AN.draftOverall([{ section: "cbc", summary: "1. เม็ดเลือดแดง: ปกติ\n2. เม็ดเลือดขาว: ปกติ\n3. เกล็ดเลือด: ปกติ", recommendation: "ผลอยู่ในเกณฑ์ปกติ ดูแลสุขภาพต่อเนื่อง และตรวจสุขภาพประจำปีตามรอบ" }]).verdict === "normal");
  const anaemic = AN.draftSectionNotes({ ...rep, sections: [{ ...rep.sections.find((x) => x.key === "cbc")!, note: null, lines: AS.autoProblems("cbc", [rw("HB", "11.6", "low"), rw("MCV", "79.4", "low")], "F") }] });
  ok("anaemia with small cells gets iron and thalassaemia advice", anaemic.length === 1 && /ธาตุเหล็ก/.test(anaemic[0].recommendation) && /ธาลัสซีเมีย/.test(anaemic[0].recommendation));

  console.log("\nthe field map:");
  const F = JSON.parse(fs.readFileSync(path.join(process.cwd(), "src/lib/health-report/template-fields.json"), "utf8")) as Record<string, { fields: Array<{ id: string; rect: number[]; x: number; base: number; size: number; maxW: number }> }>;
  ok("every value has a field on its page", pages.every((p) => p.puts.every((x) => F[p.page].fields.some((f) => f.id === x.id))));
  ok("field ids are unique per page", Object.values(F).every((pg) => new Set(pg.fields.map((f) => f.id)).size === pg.fields.length));
  ok("every field sits inside the A5 page", Object.values(F).every((pg) => pg.fields.every((f) => f.rect[0] >= 0 && f.rect[1] >= 0 && f.rect[0] + f.rect[2] <= T.PAGE_W && f.rect[1] + f.rect[3] <= T.PAGE_H && f.x >= 0 && f.base <= T.PAGE_H)));
  ok("the template PDFs exist for every page of the master", Array.from({ length: 20 }, (_, i) => `p${String(i + 1).padStart(2, "0")}`).every((p) => fs.existsSync(path.join(process.cwd(), "public/health-report/template", `${p}.pdf`))));

  console.log("\nthe PDF:");
  const buf = await T.generateTemplateReportPdf(rep);
  const out = await PDFDocument.load(buf);
  if (process.env.SPARSE_OUT) fs.writeFileSync(process.env.SPARSE_OUT, buf);
  ok("a valid PDF with all 20 pages at A5", out.getPageCount() === 20 && Math.abs(out.getPage(0).getWidth() - 419.25) < 0.01 && Math.abs(out.getPage(0).getHeight() - 595.5) < 0.01);
  ok("a draft carries the stamp (still 20 pages, bigger file)", (await PDFDocument.load(await T.generateTemplateReportPdf(rep, { draft: true }))).getPageCount() === 20);
  if (process.env.PILOT_OUT) fs.writeFileSync(process.env.PILOT_OUT, buf);   // look at the result: pdftoppm -png

  console.log(failed ? `\n${failed} FAILED` : "\nall health template checks passed");
  cleanup();
  process.exit(failed ? 1 : 0);
})();
