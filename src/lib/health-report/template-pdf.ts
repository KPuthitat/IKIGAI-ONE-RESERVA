// The health check-up booklet built ON the Canva master (owner 2026-12-08: "เล่มผลตรวจสุขภาพมันเคลื่อน … ใช้ไฟล์ SVG เป็นตัวพื้นฐาน แล้วเติมค่าแทน xx").
// The master pages are blank vector templates (public/health-report/template/pNN.pdf — the fixed art only; scripts/health-template/build.js removes the
// placeholders and sample values from the Canva SVG). This file writes the real values at the places listed in template-fields.json with the master's own
// font (LINE Seed Sans TH) and merges them onto the template pages, so nothing of the layout is re-drawn and nothing can drift.
// Every page of the master that carries the person's results is here (cover … other laboratory, back cover); static pages (explanations) are the master as is.
import PDFDocument from "pdfkit";
import { PDFDocument as PdfLib } from "pdf-lib";
import path from "node:path";
import fs from "node:fs";
import type { Report, RRow, RSection } from "./report";
import fieldsJson from "./template-fields.json";
import { bmi, bmiCategory } from "./interpret";
import { plainCulture, adviceIfAny } from "./doctor-text";

type Field = { id: string; rect: number[]; x: number; base: number; size: number; align: "left" | "center" | "right"; maxW: number; lines?: number; leading?: number; bx?: number; baseMax?: number; bullet?: boolean; image?: boolean };
const FIELDS = fieldsJson as unknown as Record<string, { fields: Field[] }>;
/** The ids of a page's fields (for the test: every value must have a place). */
export const fieldIds = (page: string): Set<string> | null => (FIELDS[page] ? new Set(FIELDS[page].fields.map((f) => f.id)) : null);
const ROOT = process.cwd();
const TPL = (page: string) => path.join(ROOT, "public", "health-report", "template", `${page}.pdf`);
// The same master pages as 400-dpi pictures (owner 2026-12-14: the vector master — 1.4 MB of paths a page — drew half-finished with odd
// colours in Safari / Preview). The picture is used when present; the vector page stays as the fallback. Regenerate after a master change:
// pdftoppm -r 400 -jpeg -jpegopt quality=90 -singlefile public/health-report/template/pNN.pdf public/health-report/template-img/pNN
const TPL_IMG = (page: string) => path.join(ROOT, "public", "health-report", "template-img", `${page}.jpg`);
const FONT_REG = path.join(ROOT, "public", "fonts", "LINESeedSansTH-Regular.ttf");
const FONT_BOLD = path.join(ROOT, "public", "fonts", "LINESeedSansTH-Bold.ttf");
const INK = "#0A2342", RED = "#B42318";
export const PAGE_W = 419.25, PAGE_H = 595.5;
const TH_MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const longDate = (iso: string | null) => { if (!iso) return "-"; const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return `${d} ${TH_MONTHS[m - 1]} ${y + 543}`; };
const san = (t: string): string => t.replace(/³/g, "^3").replace(/⁶/g, "^6").replace(/²/g, "^2").replace(/≥/g, ">=").replace(/≤/g, "<=").replace(/µ/g, "u").replace(/→/g, "->").replace(/[▪]/g, "•").replace(/◦/g, "o");

/** One value to write at one field of the master. `text` null = leave the field empty. */
export type Put = { id: string; text: string | null; bold?: boolean; color?: string; image?: Buffer };
export type TemplatePage = { page: string; puts: Put[]; draft?: boolean };
/** Pictures attached to the results (chest x-ray / ECG), already read from disk (PNG or JPEG). */
export type TemplateImages = { cxr?: Buffer | null; ecg?: Buffer | null };

const abnormal = (c: { flag: string | null } | null | undefined) => !!(c && c.flag && c.flag !== "normal" && c.flag !== "info");
/** Marks a line of a bulleted paragraph as a heading: bold, no bullet, at the bullet's place. */
const HEAD = "\u0001";
/** Items of a bulleted paragraph: every non-empty line of every string is one bullet. */
const bullets = (...texts: Array<string | null | undefined>): string | null => {
  const items = texts.flatMap((t) => (t ?? "").split(/\r?\n/)).map((x) => x.trim()).filter(Boolean);
  return items.length ? items.map((x) => `\u0000${x}`).join("") : null;
};
// svg number of each master page → its place in the master's own numbering ("หน้าที่ 01 จาก 16": svg 3..18 = 01..16)
const MASTER_PAGES = 16;

/** The values of every page, from the same Report the web page and the old PDF read. Exported so the test can check them without drawing. */
export function templatePages(report: Report, images: TemplateImages = {}): TemplatePage[] {
  const pages: TemplatePage[] = [{ page: "p01", puts: [] }, { page: "p02", puts: [] }];   // cover, then the blank inside-cover page
  const hd = report.header;
  const sec = (k: string) => report.sections.find((x) => x.key === k);
  const g = sec("general"), cbc = sec("cbc"), ua = sec("ua"), chem = sec("chem"), audio = sec("audio"), vision = sec("vision"), pft = sec("pft"), cxr = sec("cxr"), ecg = sec("ecg");
  const other = sec("other"), stool = sec("stool"), cervical = sec("cervical"), drug = sec("drug");
  // the footer: the master's own page number, the client's name in the right corner (the master's "xxxxxxx")
  const foot = (svg: number): Put[] => [{ id: "pageNo", text: `หน้าที่ ${String(svg - 2).padStart(2, "0")} จาก ${MASTER_PAGES}` }, { id: "footRight", text: hd.name ? String(hd.name) : null }];
  const add = (svg: number, puts: Put[]) => pages.push({ page: `p${String(svg).padStart(2, "0")}`, puts: [...puts, ...foot(svg)] });
  const dash = (s: string | null | undefined) => (s == null || String(s).trim() === "" ? "-" : String(s));
  const last = (r: RRow | undefined) => (r ? r.cells[r.cells.length - 1] ?? null : null);
  const years = (): Put[] => report.years.map((y, i) => ({ id: `year${i}`, text: String(y), bold: true }));
  // value cells of a table section: one cell per year (oldest first) per row code
  const cells = (s: RSection | undefined, codes: string[]): Put[] => {
    const out: Put[] = [];
    for (const c of codes) {
      const r = s?.rows.find((x) => x.code === c);
      report.years.forEach((_, i) => { const cell = r?.cells[i] ?? null; out.push({ id: `${c}_${i}`, text: cell?.text ?? "-", color: abnormal(cell) ? RED : undefined, bold: abnormal(cell) }); });
    }
    return out;
  };
  // single-column pages (other laboratory, stool, drug): this round's value
  const current = (s: RSection | undefined, codes: string[]): Put[] => codes.flatMap((c) => {
    const r = s?.rows.find((x) => x.code === c); if (!r) return [];
    const cell = last(r); return [{ id: `${c}_0`, text: cell?.text ?? "-", color: abnormal(cell) ? RED : undefined, bold: abnormal(cell) }];
  });
  // a section whose test is marked "รอผล" and has no result yet says so in its summary box (owner 2026-12-20: release the rest first)
  const WAIT_TEXT = "รอผลตรวจ จะแจ้งผลให้ทราบอีกครั้งเมื่อผลออก";
  const isWaiting = (k: string) => (report.pending ?? []).some((p) => p.key === k);
  const wait = (k: string, id = "summary"): Put[] => (isWaiting(k) ? [{ id, text: bullets(WAIT_TEXT) }] : []);
  const textOf = (s: RSection | undefined, code: string): string | null => { const t = last(s?.rows.find((x) => x.code === code))?.text; return t && t !== "-" ? t : null; };

  if (g) {
    const row = (code: string): RRow | undefined => g.rows.find((r) => r.code === code);
    const cur = (code: string) => { const r = row(code); return r ? r.cells[r.cells.length - 1]?.text ?? "-" : "-"; };
    const bmiVal = (() => { const w = parseFloat(cur("WEIGHT")), h = parseFloat(cur("HEIGHT")); return Number.isFinite(w) && Number.isFinite(h) ? bmi(w, h) : null; })();
    const puts: Put[] = [
      { id: "examDate", text: longDate(hd.examDate) }, { id: "name", text: dash(hd.name) }, { id: "age", text: hd.age != null ? String(hd.age) : "-" },
      { id: "company", text: dash(hd.company) }, { id: "employeeCode", text: dash(hd.employeeCode) }, { id: "position", text: dash(hd.position) }, { id: "department", text: dash(hd.department) },
      { id: "weight", text: cur("WEIGHT") }, { id: "height", text: cur("HEIGHT") }, { id: "bloodGroup", text: cur("BLOOD_GROUP") },
      { id: "bp", text: cur("BP_SYS") === "-" && cur("BP_DIA") === "-" ? "-" : `${cur("BP_SYS")}/${cur("BP_DIA")}` }, { id: "pulse", text: cur("PULSE") },
      { id: "smoking", text: cur("SMOKING") }, { id: "alcohol", text: cur("ALCOHOL") }, { id: "allergy", text: cur("ALLERGY") }, { id: "underlying", text: cur("UNDERLYING") }
    ];
    ["HEAD", "ENT", "ORAL", "CHEST", "HEART", "ABDOMEN", "MSK", "NERVOUS", "SKIN", "LYMPH"].forEach((k, i) => {
      const r = row(`EX_${k}`); const c = r?.cells[r.cells.length - 1];
      puts.push({ id: `exam${i}`, text: c?.text ?? "-", color: abnormal(c) ? RED : undefined });
    });
    puts.push({ id: "bmiValue", text: bmiVal != null ? bmiVal.toFixed(1) : "-" }, { id: "bmiText", text: bmiVal != null ? bmiCategory(bmiVal) : "-" });
    puts.push({ id: "summary", text: bullets(...(g.note?.summary ? [g.note.summary] : g.lines)) });   // the doctor's wording when written, like every other section
    add(3, puts);
  } else add(3, []);
  if (cbc) {
    const puts: Put[] = [...years(), ...cells(cbc, ["WBC", "NEUT", "LYMPH", "MONO", "EOS", "BASO", "RBC", "HB", "HCT", "MCV", "MCH", "MCHC", "RDW", "PLT", "ESR"])];
    const m = last(cbc.rows.find((r) => r.code === "RBC_MORPH"));
    puts.push({ id: "RBC_MORPH", text: m?.text ?? "-", color: abnormal(m) ? RED : undefined });
    puts.push({ id: "summary", text: bullets(cbc.note?.summary || cbc.lines.join("\n")) });
    add(4, puts);
  } else add(4, [...years(), ...wait("cbc")]);
  add(5, []);                                     // "what is each CBC item" — the master's own text
  if (ua) {
    add(6, [...years(), ...cells(ua, ["UA_COLOR", "UA_APPEAR", "UA_SG", "UA_PH", "UA_URO", "UA_BIL", "UA_NIT", "UA_LE", "UA_ERY", "UA_PRO", "UA_GLU", "UA_KET", "UA_RBC", "UA_WBC", "UA_EPI", "UA_CAST", "UA_CRYSTAL", "UA_MUCOUS", "UA_BACT"])]);
    add(7, [{ id: "summary", text: bullets(...(ua.note?.summary ? [ua.note.summary] : ua.lines)) }]);
  } else { add(6, years()); add(7, wait("ua")); }
  if (chem) {
    add(8, [...years(), ...cells(chem, ["FBS", "HBA1C", "CHOL", "TG", "HDL", "LDL", "BUN", "CREAT", "EGFR", "URIC", "AST", "ALT", "ALP", "TP", "ALB", "GLOB", "TBIL", "DBIL", "IBIL"])]);
    add(9, [{ id: "summary", text: bullets(...(chem.note?.summary ? [chem.note.summary] : chem.lines)) }]);
  } else { add(8, years()); add(9, wait("chem")); }
  if (audio) {
    // the report keeps right / left of one frequency in one cell ("20 / 25"); the master has a column for each ear
    const puts: Put[] = [...years()];
    for (const f of [500, 1000, 2000, 3000, 4000, 6000, 8000]) {
      const r = audio.rows.find((x) => x.code === `AUD_${f}`);
      report.years.forEach((_, i) => {
        const cell = r?.cells[i] ?? null; const [rt, lt] = (cell?.text ?? "- / -").split(" / ");
        const bad = abnormal(cell);
        puts.push({ id: `AUD_${f}_${i * 2}`, text: rt || "-", color: bad ? RED : undefined, bold: bad }, { id: `AUD_${f}_${i * 2 + 1}`, text: lt || "-", color: bad ? RED : undefined, bold: bad });
      });
    }
    puts.push({ id: "summary", text: bullets(...(audio.note?.summary ? [audio.note.summary] : audio.lines)) }, { id: "recommend", text: bullets(audio.note?.recommendation) });
    add(10, puts);
  } else add(10, [...years(), ...wait("audio")]);
  if (vision) {
    add(11, [...years(), ...cells(vision, ["BINOC", "FAR_BOTH", "FAR_R", "FAR_L", "STEREO", "COLOR", "FAR_VPH", "FAR_LPH", "NEAR_BOTH", "NEAR_R", "NEAR_L", "NEAR_LPH", "VFIELD"].map((k) => `EYE_${k}`)),
      { id: "summary", text: bullets(...(vision.note?.summary ? [vision.note.summary] : vision.lines)) }, { id: "recommend", text: bullets(vision.note?.recommendation) }]);
  } else add(11, [...years(), ...wait("vision")]);
  if (pft) {
    add(12, [...years(), ...cells(pft, ["FVC", "FEV1", "FEV1FVC", "FEF"].flatMap((k) => ["MEAS", "PRED", "PCT"].map((m) => `${k}_${m}`))),
      { id: "summary", text: bullets(...(pft.note?.summary ? [pft.note.summary] : pft.lines)) }, { id: "recommend", text: bullets(pft.note?.recommendation) }]);
  } else add(12, [...years(), ...wait("pft")]);
  add(13, []);                                    // "understanding the vision / lung-function results" — the master's own text
  {
    add(14, [
      { id: "cxrImage", text: null, image: cxr ? images.cxr ?? undefined : undefined },
      { id: "cxrSummary", text: !cxr && isWaiting("cxr") ? bullets(WAIT_TEXT) : bullets(cxr?.note?.summary || textOf(cxr, "CXR_RESULT"), adviceIfAny(cxr?.note?.recommendation)) },
      { id: "ecgImage", text: null, image: ecg ? images.ecg ?? undefined : undefined },
      { id: "ecgSummary", text: !ecg && isWaiting("ecg") ? bullets(WAIT_TEXT) : bullets(ecg?.note?.summary || textOf(ecg, "ECG_RESULT"), adviceIfAny(ecg?.note?.recommendation)) }
    ]);
  }
  // HIV is never printed: its row keeps the master's own note "( รายงานผลการตรวจ ออกไว้ให้ในเอกสารอีกฉบับหนึ่ง … )" (owner 2026-12-15: the field map no longer
  // has a value box there, so the template build keeps the note whole)
  add(15, current(other, ["HAV_IGM", "HAV_IGG", "HAV_TOTAL", "HBSAG", "ANTI_HBS", "ANTI_HBC", "ANTI_HCV", "VDRL", "TSH", "FT3", "FT4", "CORTISOL", "AFP", "CEA", "PSA", "CA125", "CA153", "CA199"]));
  {
    add(16, [...current(stool, ["ST_COLOR", "ST_APPEAR", "ST_WBC", "ST_RBC", "ST_PARASITE", "ST_FUNGUS", "ST_FOB"]),
      { id: "culture", text: bullets(plainCulture(stool?.note?.summary || textOf(stool, "ST_CULTURE"))) }, { id: "stoolRecommend", text: bullets(stool?.note?.recommendation) },
      { id: "lbc", text: bullets(textOf(cervical, "PAP_LBC"), cervical?.note?.summary) }, { id: "hpv", text: bullets(textOf(cervical, "PAP_HPV")) },
      { id: "cervRecommend", text: bullets(cervical?.note?.recommendation) }]);
  }
  // owner 2026-12-15: every page of the SVG master is in every booklet, in the master's order; a test not done keeps its page with the value cells left empty
  // owner 2026-12-11: master pages 15 and 16 are in every booklet, as in the master (never left out, never changed)
  {
    add(17, [...current(drug, ["DRUG_AMPH"]), { id: "otherSummary", text: bullets(...(other?.note?.summary ? [other.note.summary] : (other?.lines ?? [])), other?.note?.recommendation ? `คำแนะนำโดยแพทย์: ${other.note.recommendation}` : null) }]);
  }
  // page 16 of the master (an empty box): the doctor's interpretation and the occupational-medicine advice go here (owner 2026-12-09: no other page has room)
  const ov = report.summary.overall;
  const doctorNotes = ov.verdict || ov.summary.trim() || ov.recommendation.trim()
    ? [HEAD + "แปลผลโดยแพทย์", ov.verdict ? `ผลการตรวจสุขภาพโดยรวม: ${ov.verdict}` : null, ov.summary, HEAD + "คำแนะนำทางอาชีวเวชศาสตร์", ov.recommendation.trim() || "-"]
    : null;
  add(18, doctorNotes ? [{ id: "doctorNotes", text: bullets(...doctorNotes) }] : []);
  // owner 2026-12-15: one blank page inside the front cover (p02) and one inside the back cover (p19), no more: cover + blank + 16 + blank + back = 20 pages
  pages.push({ page: "p19", puts: [] });
  pages.push({ page: "p20", puts: [] });
  return pages;
}
/** @deprecated name kept for the pilot test. */
export const pilotPages = templatePages;

export async function generateTemplateReportPdf(report: Report, o: { draft?: boolean; pages?: TemplatePage[]; images?: TemplateImages } = {}): Promise<Buffer> {
  const pages = o.pages ?? templatePages(report, o.images);
  // 1) the overlay: only the values, one page per template page (pdfkit shapes Thai correctly)
  const overlay: Buffer = await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: [PAGE_W, PAGE_H], margin: 0, autoFirstPage: false, bufferPages: false });
    const chunks: Buffer[] = []; doc.on("data", (c: Buffer) => chunks.push(c)); doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject);
    doc.registerFont("th", FONT_REG); doc.registerFont("th-b", FONT_BOLD);
    const SEG = new Intl.Segmenter("th", { granularity: "word" });
    // The master tracks Latin text at -0.0375 em; Thai is never tracked (pdfkit spaces every glyph and would pull vowel / tone marks off their letters).
    const THAI = /[\u0E00-\u0E7F]/;
    const baseline = (s: string, x: number, base: number, size: number, o2: { bold?: boolean; color?: string; align: string; maxW: number }) => {
      doc.font(o2.bold ? "th-b" : "th");
      const cs = (sz: number) => (THAI.test(s) ? 0 : -0.0375 * sz);
      let sz = size; doc.fontSize(sz);
      const w = doc.widthOfString(s, { characterSpacing: cs(sz) });
      if (w > o2.maxW) { sz = Math.max(size * (o2.maxW / w), size * 0.6); doc.fontSize(sz); }
      const width = doc.widthOfString(s, { characterSpacing: cs(sz) });
      const x0 = o2.align === "center" ? x - width / 2 : o2.align === "right" ? x - width : x;
      const asc = (doc as unknown as { _font: { ascender: number } })._font.ascender / 1000 * sz;
      doc.fillColor(o2.color ?? INK).text(s, x0, base - asc, { lineBreak: false, characterSpacing: cs(sz) });
    };
    const wrap = (s: string, maxW: number, size: number): string[] => {
      doc.font("th").fontSize(size);
      const words = [...SEG.segment(s)].map((x) => x.segment); const lines: string[] = []; let cur = "";
      for (const w of words) { if (cur && doc.widthOfString(cur + w) > maxW) { lines.push(cur.trimEnd()); cur = w.trimStart(); } else cur += w; }
      if (cur.trim()) lines.push(cur.trimEnd());
      return lines;
    };
    // A bulleted paragraph: every item is one bullet (drawn at bx when the field has one, else the master's own bullet stays). The text is wrapped to the
    // box; when it does not fit the size comes down (never below 62 %) before anything is cut — a doctor's sentence is never silently dropped.
    const paragraph = (f: Field, text: string, o2: { bold?: boolean; color?: string }) => {
      const items = text.split("\u0000").filter(Boolean).map(san);
      const maxLines = f.lines ?? 1, lead0 = f.leading ?? f.size * 1.5, baseMax = f.baseMax ?? f.base + (maxLines - 1) * lead0 + 0.01;
      let chosen: { out: Array<{ t: string; first: boolean }>; sz: number; lead: number } | null = null;
      for (let sz = f.size; sz >= f.size * 0.62 - 0.01; sz -= 0.5) {
        const lead = Math.min(lead0, sz * 1.45);
        const out: Array<{ t: string; first: boolean }> = [];
        for (const it of items) wrap(it, f.maxW, sz).forEach((t, i) => out.push({ t, first: i === 0 }));
        if (out.length <= maxLines && f.base + (out.length - 1) * lead <= baseMax) { chosen = { out, sz, lead }; break; }
        if (sz - 0.5 < f.size * 0.62 - 0.01) {   // last resort: keep what fits and mark the cut
          const sz2 = Math.max(sz, f.size * 0.62), lead2 = Math.min(lead0, sz2 * 1.45);
          const fit = Math.max(1, Math.min(maxLines, Math.floor((baseMax - f.base) / lead2) + 1));
          const keep = out.slice(0, fit); if (out.length > fit) keep[fit - 1].t += "…";
          chosen = { out: keep, sz: sz2, lead: lead2 };
        }
      }
      if (!chosen) return;
      chosen.out.forEach((ln, i) => {
        const b = f.base + i * chosen!.lead;
        if (ln.t.startsWith(HEAD)) { baseline(ln.t.slice(HEAD.length), f.bx ?? f.x, b, chosen!.sz, { bold: true, color: o2.color, align: "left", maxW: f.maxW }); return; }
        // a doctor's numbered problem list ("1. …") carries its own number, so no dash in front of it
        if (f.bullet && f.bx != null && ln.first && !/^\d+[.)]\s/.test(ln.t)) baseline("-", f.bx, b, chosen!.sz, { bold: o2.bold, color: o2.color, align: "left", maxW: 10 });
        baseline(ln.t, f.x, b, chosen!.sz, { bold: o2.bold, color: o2.color, align: f.align, maxW: f.maxW });
      });
    };
    try {
      for (const pg of pages) {
        doc.addPage();
        const F = new Map((FIELDS[pg.page]?.fields ?? []).map((f) => [f.id, f]));
        for (const p of pg.puts) {
          const f = F.get(p.id); if (!f) continue;
          if (f.image) {   // a picture goes into the box of the master's sample picture, whole (contain), centred
            if (p.image) { try { doc.image(p.image, f.rect[0], f.rect[1], { fit: [f.rect[2], f.rect[3]], align: "center", valign: "center" }); } catch { /* an unreadable file leaves the box empty */ } }
            continue;
          }
          if (p.text == null || p.text === "") continue;
          if (p.text.startsWith("\u0000")) { paragraph(f, p.text, { bold: p.bold, color: p.color }); continue; }
          baseline(san(p.text), f.x, f.base, f.size, { bold: p.bold, color: p.color, align: f.align, maxW: f.maxW });
        }
        if (o.draft || pg.draft) {
          doc.save().rotate(-35, { origin: [PAGE_W / 2, PAGE_H / 2] }).opacity(0.12).font("th-b").fontSize(60).fillColor("#B42318").text("ฉบับร่าง", 0, PAGE_H / 2 - 40, { width: PAGE_W, align: "center", lineBreak: false }).restore();
        }
      }
      doc.end();
    } catch (e) { reject(e); }
  });
  // 2) merge: template page underneath, overlay on top
  const out = await PdfLib.create();
  const ov = await PdfLib.load(overlay);
  for (let i = 0; i < pages.length; i++) {
    const [top] = await out.embedPdf(ov, [i]);
    const pgOut = out.addPage([PAGE_W, PAGE_H]);
    const img = TPL_IMG(pages[i].page);
    if (fs.existsSync(img)) pgOut.drawImage(await out.embedJpg(fs.readFileSync(img)), { x: 0, y: 0, width: PAGE_W, height: PAGE_H });
    else {
      const [tpl] = await out.embedPdf(await PdfLib.load(fs.readFileSync(TPL(pages[i].page))), [0]);
      pgOut.drawPage(tpl, { x: 0, y: 0, width: PAGE_W, height: PAGE_H });
    }
    pgOut.drawPage(top, { x: 0, y: 0, width: PAGE_W, height: PAGE_H });
  }
  out.setTitle("Health Check up report"); out.setAuthor("AT HOME CLINIC · OMNIA HEALTH");
  return Buffer.from(await out.save());
}
