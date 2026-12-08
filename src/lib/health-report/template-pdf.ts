// The health check-up booklet built ON the Canva master (owner 2026-12-08: "เล่มผลตรวจสุขภาพมันเคลื่อน … ใช้ไฟล์ SVG เป็นตัวพื้นฐาน แล้วเติมค่าแทน xx").
// The master pages are blank vector templates (public/health-report/template/pNN.pdf — the fixed art only; scripts/health-template/build.js removes the
// placeholders and sample values from the Canva SVG). This file writes the real values at the places listed in template-fields.json with the master's own
// font (LINE Seed Sans TH) and merges them onto the template pages, so nothing of the layout is re-drawn and nothing can drift.
// PILOT: cover, general information and CBC. Other sections still come from report-pdf.ts.
import PDFDocument from "pdfkit";
import { PDFDocument as PdfLib } from "pdf-lib";
import path from "node:path";
import fs from "node:fs";
import type { Report, RRow } from "./report";
import fieldsJson from "./template-fields.json";
import { bmi, bmiCategory } from "./interpret";

type Field = { id: string; rect: number[]; x: number; base: number; size: number; align: "left" | "center" | "right"; maxW: number; lines?: number; leading?: number };
const FIELDS = fieldsJson as unknown as Record<string, { fields: Field[] }>;
const ROOT = process.cwd();
const TPL = (page: string) => path.join(ROOT, "public", "health-report", "template", `${page}.pdf`);
const FONT_REG = path.join(ROOT, "public", "fonts", "LINESeedSansTH-Regular.ttf");
const FONT_BOLD = path.join(ROOT, "public", "fonts", "LINESeedSansTH-Bold.ttf");
const INK = "#0A2342", RED = "#B42318";
export const PAGE_W = 419.25, PAGE_H = 595.5;
const TH_MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const longDate = (iso: string | null) => { if (!iso) return "-"; const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return `${d} ${TH_MONTHS[m - 1]} ${y + 543}`; };
const san = (t: string): string => t.replace(/³/g, "^3").replace(/⁶/g, "^6").replace(/²/g, "^2").replace(/≥/g, ">=").replace(/≤/g, "<=").replace(/µ/g, "u").replace(/→/g, "->").replace(/[▪]/g, "•").replace(/◦/g, "o");

/** One value to write at one field of the master. `text` null = leave the field empty. */
export type Put = { id: string; text: string | null; bold?: boolean; color?: string };
export type TemplatePage = { page: "p01" | "p03" | "p04"; puts: Put[]; draft?: boolean };

/** The values of the pilot pages, from the same Report the web page and the old PDF read. Exported so the test can check them without drawing. */
export function pilotPages(report: Report): TemplatePage[] {
  const pages: TemplatePage[] = [{ page: "p01", puts: [] }];
  const hd = report.header, g = report.sections.find((s) => s.key === "general"), cbc = report.sections.find((s) => s.key === "cbc");
  // The master numbers its content pages itself: svg 3..18 = "หน้าที่ 01..16 จาก 16" (owner 2026-12-08: keep the master's own page numbers).
  const MASTER_PAGES = 16;
  const pageNo = (svg: number) => ({ id: "pageNo", text: `หน้าที่ ${String(svg - 2).padStart(2, "0")} จาก ${MASTER_PAGES}` } as Put);
  // the footer's right corner is the client's name (the master's "xxxxxxx")
  const footRight = () => ({ id: "footRight", text: hd.name ? String(hd.name) : null } as Put);
  const dash = (s: string | null | undefined) => (s == null || String(s).trim() === "" ? "-" : String(s));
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
      puts.push({ id: `exam${i}`, text: c?.text ?? "-", color: c && c.flag && c.flag !== "normal" && c.flag !== "info" ? RED : undefined });
    });
    puts.push({ id: "bmiValue", text: bmiVal != null ? bmiVal.toFixed(1) : "-" }, { id: "bmiText", text: bmiVal != null ? bmiCategory(bmiVal) : "-" });
    puts.push({ id: "summary", text: g.lines.length ? g.lines.map((l) => `\u0000${l}`).join("") : null });
    puts.push(pageNo(3), footRight());
    pages.push({ page: "p03", puts });
  }
  if (cbc) {
    const puts: Put[] = report.years.map((y, i) => ({ id: `year${i}`, text: String(y), bold: true }));
    const code = (c: string) => cbc.rows.find((r) => r.code === c);
    const cellsOf = (r: RRow | undefined) => report.years.map((_, i) => r?.cells[i] ?? null);
    for (const c of ["WBC", "NEUT", "LYMPH", "MONO", "EOS", "BASO", "RBC", "HB", "HCT", "MCV", "MCH", "MCHC", "RDW", "PLT", "ESR"]) {
      cellsOf(code(c)).forEach((cell, i) => puts.push({ id: `${c}_${i}`, text: cell?.text ?? "-", color: cell && cell.flag && cell.flag !== "normal" && cell.flag !== "info" ? RED : undefined, bold: !!(cell && cell.flag && cell.flag !== "normal" && cell.flag !== "info") }));
    }
    const m = cellsOf(code("RBC_MORPH")).pop();
    puts.push({ id: "RBC_MORPH", text: m?.text ?? "-", color: m && m.flag && m.flag !== "normal" && m.flag !== "info" ? RED : undefined });
    puts.push({ id: "summary", text: cbc.note?.summary ? `\u0000${cbc.note.summary}` : cbc.lines.length ? cbc.lines.map((l) => `\u0000${l}`).join("") : null });
    puts.push(pageNo(4), footRight());
    pages.push({ page: "p04", puts });
  }
  return pages;
}

export async function generateTemplateReportPdf(report: Report, o: { draft?: boolean; pages?: TemplatePage[] } = {}): Promise<Buffer> {
  const pages = o.pages ?? pilotPages(report);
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
    const wrap = (s: string, maxW: number, size: number, maxLines: number): string[] => {
      doc.font("th").fontSize(size);
      const words = [...SEG.segment(s)].map((x) => x.segment); const lines: string[] = []; let cur = "";
      for (const w of words) { if (cur && doc.widthOfString(cur + w) > maxW) { lines.push(cur.trimEnd()); cur = w.trimStart(); } else cur += w; }
      if (cur.trim()) lines.push(cur.trimEnd());
      if (lines.length > maxLines) { const keep = lines.slice(0, maxLines); keep[maxLines - 1] += "…"; return keep; }
      return lines;
    };
    try {
      for (const pg of pages) {
        doc.addPage();
        const F = new Map((FIELDS[pg.page]?.fields ?? []).map((f) => [f.id, f]));
        for (const p of pg.puts) {
          const f = F.get(p.id); if (!f || p.text == null || p.text === "") continue;
          if (p.text.startsWith("\u0000")) {   // paragraph: each "\0" starts a bullet line; wrapped to the field's lines
            const items = p.text.split("\u0000").filter(Boolean); const out: string[] = [];
            for (const it of items) out.push(...wrap(san(it), f.maxW, f.size, (f.lines ?? 1) - out.length > 0 ? (f.lines ?? 1) - out.length : 1));
            out.slice(0, f.lines ?? 1).forEach((ln, i) => baseline(ln, f.x, f.base + i * (f.leading ?? f.size * 1.5), f.size, { bold: p.bold, color: p.color, align: f.align, maxW: f.maxW }));
            continue;
          }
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
    const tplDoc = await PdfLib.load(fs.readFileSync(TPL(pages[i].page)));
    const [tpl] = await out.embedPdf(tplDoc, [0]);
    const [top] = await out.embedPdf(ov, [i]);
    const pgOut = out.addPage([PAGE_W, PAGE_H]);
    pgOut.drawPage(tpl, { x: 0, y: 0, width: PAGE_W, height: PAGE_H });
    pgOut.drawPage(top, { x: 0, y: 0, width: PAGE_W, height: PAGE_H });
  }
  out.setTitle("Health Check up report"); out.setAuthor("AT HOME CLINIC · OMNIA HEALTH");
  return Buffer.from(await out.save());
}
