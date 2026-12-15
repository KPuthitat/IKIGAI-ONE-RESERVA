// The สณ.๑๑ medical certificate on the ORIGINAL form (public/forms/sn11-template.pdf, owner 2026-12-16: the form itself is never
// redrawn or altered). The data is typed onto its dotted blanks, the clinic stamp and the doctor's signature are laid over it.
// Built only from the stored certificate row, so a reprint is identical.
import PDFDocument from "pdfkit";
import { PDFDocument as PdfLib, PDFName } from "pdf-lib";
import path from "node:path";
import fs from "node:fs";
import { certNo, dateParts, thaiDigits, validUntil, longThaiDate, type Cert } from "./food-cert";

const ROOT = process.cwd();
const F_REG = path.join(ROOT, "public", "fonts", "THSarabunNew-Regular.ttf");
const F_BOLD = path.join(ROOT, "public", "fonts", "THSarabunNew-Bold.ttf");
const TEMPLATE = path.join(ROOT, "public", "forms", "sn11-template.pdf");
const INK = "#0b1b4d", BLUE = "#1d4ed8";
const SEG = new Intl.Segmenter("th", { granularity: "word" });
const THAI = /[฀-๿]/;
/** Thai has no spaces between words: break lines at word boundaries (Intl segmentation) by measuring the text ourselves. */
function wrapThai(measure: (t: string) => number, text: string, widthFirst: number, widthRest = widthFirst): string[] {
  const out: string[] = []; let cur = "", limit = widthFirst;
  for (const { segment } of SEG.segment(text)) {
    if (cur && measure(cur + segment) > limit) { out.push(cur.trimEnd()); cur = segment.trimStart(); limit = widthRest; } else cur += segment;
  }
  if (cur.trim()) out.push(cur.trimEnd());
  return out;
}

// Blank dotted runs of the original form, PDF points from the top-left: [x0, x1, top of the line]. (Measured from the template.)
type Blank = [number, number, number];
const B = {
  facility: [452, 521, 112.3], day: [370, 401, 130.3], month: [423, 477, 130.3], year: [493, 524, 130.3],
  doctor: [258, 522, 159.8], license: [393.5, 521.5, 177.8], position: [133, 274, 196.1], atFacility: [367.6, 521.3, 196.1],
  person: [235.8, 443.2, 214.1], age: [462.9, 519.4, 214.1], eDay: [110, 141, 232.1], eMonth: [166, 220, 232.1], eYear: [238, 269, 232.1],
  other: [176.7, 276.6, 413.1], sign: [337, 437, 550.9]
} satisfies Record<string, Blank>;
const OPINION_TOPS = [442.4, 460.4, 478.6, 496.6, 514.6];
const OPINION_FIRST: [number, number] = [286.2, 516.2], OPINION_REST: [number, number] = [72, 517];

/** The original form with its editable fields, buttons and scripts removed. */
async function cleanTemplate(): Promise<Uint8Array> {
  const t = await PdfLib.load(fs.readFileSync(TEMPLATE));
  for (const k of ["AcroForm", "Names", "OpenAction", "AA"]) t.catalog.delete(PDFName.of(k));
  for (const p of t.getPages()) p.node.delete(PDFName.of("Annots"));
  return t.save();
}

function overlay(c: Cert): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: [595.44, 841.92], margin: 0 });
      const chunks: Buffer[] = [];
      doc.on("data", (b: Buffer) => chunks.push(b)); doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject);
      doc.registerFont("th", F_REG); doc.registerFont("th-b", F_BOLD);
      const S = 13, DY = -6.5;                                          // value size (Sarabun runs larger than the form's own face); nudge onto the dotted line
      const wOf = (s: string, size = S) => { doc.font("th").fontSize(size); return doc.widthOfString(s); };
      const put = (s: string, x: number, top: number, size = S, color = INK, font = "th") => { doc.font(font).fontSize(size).fillColor(color).text(s, x, top + DY + (S - size) / 2, { lineBreak: false }); };
      const wrapMeasure = (size: number) => (t: string) => wOf(t, size);
      /** A value typed onto its blank, centred; a long one shrinks (down to 9.5pt) to stay within the dots. */
      const fill = (value: string, [x0, x1, top]: Blank) => {
        const v = (value ?? "").trim(); if (!v) return;
        const w = x1 - x0 - 2; let size = S; let vw = wOf(v, size);
        if (vw > w) { size = Math.max(9.5, S * w / vw); vw = wOf(v, size); }
        put(v, x0 + 1 + Math.max(0, (w - vw) / 2), top, size);
      };
      const ip = dateParts(c.issued_on), ep = dateParts(c.exam_date);
      // the (๑) blank is short: a long clinic name goes on two lines, the first in the free space above, right-aligned to the dots
      {
        const [x0, x1, top] = B.facility, name = c.facility_name.trim();
        if (wOf(name) <= x1 - x0 - 2) fill(name, B.facility);
        else {
          const sp = [...name.matchAll(/ /g)].map((m) => m.index ?? 0).sort((a, b) => Math.abs(a - name.length / 2) - Math.abs(b - name.length / 2))[0];
          const rows = sp ? [name.slice(0, sp), name.slice(sp + 1)] : wrapThai(wrapMeasure(12), name, wOf(name, 12) / 2 + 6, wOf(name, 12) / 2 + 6).slice(0, 2);
          if (rows.length === 2 && wOf(rows[1], 12) <= x1 - x0) { put(rows[0], x1 - wOf(rows[0], 12), top - 13, 12); put(rows[1], x1 - wOf(rows[1], 12) - 1, top, 12); }
          else fill(name, B.facility);
        }
      }
      fill(thaiDigits(ip.d), B.day); fill(ip.month, B.month); fill(thaiDigits(ip.y), B.year);
      fill(c.doctor_name, B.doctor); fill(thaiDigits(c.doctor_license), B.license);
      fill(c.doctor_position, B.position); fill(c.facility_name, B.atFacility);
      fill(c.person_name, B.person); fill(c.person_age != null ? thaiDigits(c.person_age) : "", B.age);
      fill(thaiDigits(ep.d), B.eDay); fill(ep.month, B.eMonth); fill(thaiDigits(ep.y), B.eYear);
      fill(c.other_disease, B.other);

      // the doctor's opinion across the ruled lines of the form (a long one shrinks a little rather than overflow)
      let size = S, rows: string[] = [];
      for (; size >= 12; size -= 1) {
        rows = wrapThai((t) => wOf(t, size), c.opinion, OPINION_FIRST[1] - OPINION_FIRST[0] - 4, OPINION_REST[1] - OPINION_REST[0] - 4);
        if (rows.length <= OPINION_TOPS.length) break;
      }
      rows.slice(0, OPINION_TOPS.length).forEach((t, r) => put(t, (r === 0 ? OPINION_FIRST[0] : OPINION_REST[0]) + 3, OPINION_TOPS[r], size));

      // signature: the doctor's saved signature sits on the signing line
      const [sx0, sx1, sTop] = B.sign;
      if (c.signature_png?.startsWith("data:image/png;base64,")) {
        try { doc.image(Buffer.from(c.signature_png.slice(22), "base64"), sx0 + 4, sTop - 18, { fit: [sx1 - sx0 - 8, 38], align: "center", valign: "bottom" }); } catch { /* an unreadable image leaves the line empty */ }
      }
      { const nm = `(${c.doctor_name})`; put(nm, (sx0 + sx1) / 2 - wOf(nm) / 2, sTop + 16); }

      // clinic stamp (round, blue, a little tilted): name · licence · address — note (๑) of the form
      const cx = 468, cy = 662, R = 62;
      doc.save(); doc.translate(cx, cy); doc.rotate(-9); doc.opacity(0.82);
      doc.lineWidth(2).strokeColor(BLUE).circle(0, 0, R).stroke(); doc.lineWidth(0.8).circle(0, 0, R - 5).stroke();
      const st = (s: string, yy: number, sz: number, bold = false): number => {
        doc.font(bold ? "th-b" : "th").fontSize(sz).fillColor(BLUE);
        let y2 = yy;
        for (const ln of wrapThai((t) => doc.widthOfString(t), s, 2 * R - 34)) { doc.text(ln, -R + 17, y2, { width: 2 * R - 34, align: "center", lineBreak: false }); y2 += sz * 0.95; }
        return y2;
      };
      let sy = -R + 16;
      sy = st(c.facility_name, sy, 9.5, true) + 1;
      if (c.facility_license) sy = st(`ใบอนุญาตเลขที่ ${thaiDigits(c.facility_license)}`, sy, 9.5) + 1;
      if (c.facility_address) st(c.facility_address, sy, 8.5);
      doc.restore();

      // certificate number and expiry, small, in the bottom margin (outside the form itself)
      doc.font("th").fontSize(11).fillColor(c.voided_at ? "#b91c1c" : "#6b7280")
        .text(`เลขที่ใบรับรอง ${certNo(c.id)}${c.voided_at ? " · ยกเลิกแล้ว" : ""} · ใช้ได้ถึงวันที่ ${thaiDigits(longThaiDate(validUntil(c.exam_date)))}`, 72, 800, { lineBreak: false });
      if (c.voided_at) { doc.save().rotate(-30, { origin: [298, 420] }).font("th-b").fontSize(70).fillColor("#b91c1c").opacity(0.16).text("ยกเลิก", 0, 380, { width: 595, align: "center" }).restore(); }
      doc.end();
    } catch (e) { reject(e); }
  });
}

export async function generateFoodCertPdf(c: Cert): Promise<Buffer> {
  const [tpl, ov] = await Promise.all([cleanTemplate(), overlay(c)]);
  const out = await PdfLib.create();
  out.setTitle(`ใบรับรองแพทย์ แบบ สณ.๑๑ ${certNo(c.id)}`); out.setAuthor(c.facility_name);
  const [tplPage] = await out.embedPdf(tpl, [0]);
  const [ovPage] = await out.embedPdf(ov, [0]);
  const page = out.addPage([595.44, 841.92]);
  page.drawPage(tplPage, { x: 0, y: 0, width: 595.44, height: 841.92 });
  page.drawPage(ovPage, { x: 0, y: 0, width: 595.44, height: 841.92 });
  return Buffer.from(await out.save());
}
