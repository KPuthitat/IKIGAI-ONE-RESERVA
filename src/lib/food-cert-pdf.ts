// The สณ.๑๑ medical certificate as an A4 PDF, laid out like the official form (owner 2026-12-09), filled in and stamped with the clinic
// (name, licence, address) and signed with the doctor's signature. Built only from the stored certificate row, so a reprint is identical.
import PDFDocument from "pdfkit";
import path from "node:path";
import fs from "node:fs";
import { certNo, dateParts, thaiDigits, validUntil, longThaiDate, type Cert } from "./food-cert";

const ROOT = process.cwd();
const F_REG = path.join(ROOT, "public", "fonts", "THSarabunNew-Regular.ttf");
const F_BOLD = path.join(ROOT, "public", "fonts", "THSarabunNew-Bold.ttf");
const LOGO_AHC = path.join(ROOT, "public", "health-report", "logo-athome.png");
const LOGO_OMH = path.join(ROOT, "public", "health-report", "logo-omnia.png");
const INK = "#111827", BLUE = "#1d4ed8";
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

const DISEASES = ["วัณโรค", "อหิวาตกโรค", "ไข้รากสาดน้อย (ไทฟอยด์)", "โรคบิด", "ไข้สุกใส", "โรคคางทูม", "โรคเรื้อน", "โรคผิวหนังที่น่ารังเกียจ", "โรคตับอักเสบที่เกิดจากไวรัส"];

export function generateFoodCertPdf(c: Cert): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: "A4", margin: 0, info: { Title: `ใบรับรองแพทย์ แบบ สณ.๑๑ ${certNo(c.id)}`, Author: c.facility_name } });
      const chunks: Buffer[] = [];
      doc.on("data", (b: Buffer) => chunks.push(b)); doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject);
      doc.registerFont("th", F_REG); doc.registerFont("th-b", F_BOLD);
      const W = 595.28, LM = 40, RM = 40, CW = W - LM - RM, S = 15;     // body size
      const put = (s: string, x: number, y: number, o: { bold?: boolean; size?: number; w?: number; align?: "left" | "center" | "right"; color?: string } = {}) => {
        doc.font(o.bold ? "th-b" : "th").fontSize(o.size ?? S).fillColor(o.color ?? INK).text(s, x, y, { width: o.w ?? CW, align: o.align ?? "left", lineBreak: false });
      };
      const wOf = (s: string, o: { bold?: boolean; size?: number } = {}) => { doc.font(o.bold ? "th-b" : "th").fontSize(o.size ?? S); return doc.widthOfString(s); };
      /** A filled blank: the value sits on a dotted line `w` wide. Returns the x after it. */
      const blank = (value: string, x: number, y: number, w: number): number => {
        const v = value || " ";
        let size = S, vw = wOf(v);
        if (vw > w - 4) { size = Math.max(11, S * (w - 4) / vw); vw = wOf(v, { size }); }   // a long value shrinks to fit its dotted line
        put(v, x + Math.max(0, (w - vw) / 2), y - 1 + (S - size) / 2, { size });
        doc.save().lineWidth(0.7).dash(1, { space: 2 }).strokeColor("#6b7280").moveTo(x, y + S - 2).lineTo(x + w, y + S - 2).stroke().restore();
        return x + w;
      };
      /** Runs of text and blanks on one line. */
      const line = (y: number, x0: number, parts: Array<string | { v: string; w: number }>): void => {
        let x = x0;
        for (const p of parts) {
          if (typeof p === "string") { put(p, x, y); x += wOf(p); } else x = blank(p.v, x, y, p.w < 0 ? Math.max(30, W - RM - x) : p.w);   // w < 0 = to the right margin
        }
      };

      // letterhead: the clinic and Omnia logos, small, top left
      try { if (fs.existsSync(LOGO_AHC)) doc.image(LOGO_AHC, LM, 34, { height: 30 }); if (fs.existsSync(LOGO_OMH)) doc.image(LOGO_OMH, LM + 76, 34, { height: 30 }); } catch { /* the logos are decoration */ }

      put("แบบ สณ.๑๑", LM, 52, { align: "right" });
      put("ใบรับรองแพทย์", LM, 88, { bold: true, size: 22, align: "center", w: CW });
      const ip = dateParts(c.issued_on), ep = dateParts(c.exam_date);
      line(122, LM + 200, ["สถานพยาบาล (๑)", { v: c.facility_name, w: -1 }]);
      line(144, LM + 200, ["วันที่", { v: thaiDigits(ip.d), w: 44 }, "เดือน", { v: ip.month, w: 78 }, "พ.ศ.", { v: thaiDigits(ip.y), w: 46 }]);

      let y = 186;
      line(y, LM + 26, ["ข้าพเจ้า  นายแพทย์/แพทย์หญิง (๒)", { v: c.doctor_name, w: -1 }]); y += 22;
      line(y, LM, ["เป็นแพทย์ที่ได้ขึ้นทะเบียนและได้รับใบอนุญาตประกอบวิชาชีพเวชกรรม เลขที่", { v: thaiDigits(c.doctor_license), w: -1 }]); y += 22;
      line(y, LM, ["ตำแหน่งหน้าที่", { v: c.doctor_position, w: 120 }, "ประจำสถานพยาบาล", { v: c.facility_name, w: -1 }]); y += 22;
      line(y, LM, ["ได้ทำการตรวจร่างกาย (นาย/นาง/น.ส.)", { v: c.person_name, w: 190 }, "อายุ", { v: c.person_age != null ? thaiDigits(c.person_age) : "", w: -1 }]); y += 22;
      line(y, LM, ["เมื่อวันที่", { v: thaiDigits(ep.d), w: 34 }, "เดือน", { v: ep.month, w: 70 }, "พ.ศ.", { v: thaiDigits(ep.y), w: 42 }, "แล้ว ปรากฏว่าไม่เป็นโรคหรือพาหะของโรคติดต่อ"]); y += 22;
      put("ดังต่อไปนี้", LM, y); y += 26;

      DISEASES.forEach((d, i) => { put(`(${thaiDigits(i + 1)})  ${d}`, LM + 56, y); y += 19; });
      line(y, LM + 56, [`(${thaiDigits(10)})  โรคอื่น ๆ`, { v: c.other_disease, w: 200 }]); y += 36;

      // summary of the doctor's opinion on ruled lines
      put("สรุปความเห็นและข้อแนะนำของแพทย์ (๓)", LM + 24, y);
      const opinionX = LM + 24 + wOf("สรุปความเห็นและข้อแนะนำของแพทย์ (๓)") + 6;
      const first = Math.max(60, W - RM - opinionX);
      doc.font("th").fontSize(S);
      const rows = wrapThai((t) => doc.widthOfString(t), c.opinion, first - 6, CW - 6);
      for (let r = 0; r < Math.max(5, rows.length); r++) {
        const lx = r === 0 ? opinionX : LM, lw = r === 0 ? first : CW, ly = y + r * 22;
        if (rows[r]) put(rows[r], lx + 2, ly - 1);
        doc.save().lineWidth(0.7).dash(1, { space: 2 }).strokeColor("#6b7280").moveTo(lx, ly + S - 2).lineTo(lx + lw, ly + S - 2).stroke().restore();
      }
      y += Math.max(5, rows.length) * 22 + 30;

      // signature: the doctor's saved signature sits on the line, the clinic stamp beside it
      const sigX = LM + 270, sigW = 150;
      if (c.signature_png?.startsWith("data:image/png;base64,")) {
        try { doc.image(Buffer.from(c.signature_png.slice(22), "base64"), sigX + 8, y - 44, { fit: [sigW - 16, 50], align: "center", valign: "bottom" }); } catch { /* an unreadable image leaves the line empty */ }
      }
      line(y + 8, LM + 225, ["(ลงชื่อ)", { v: "", w: sigW }, "แพทย์ผู้ตรวจร่างกาย"]);
      put(`(${c.doctor_name})`, sigX - 20, y + 30, { w: sigW + 40, align: "center" });
      put(`ใบอนุญาตประกอบวิชาชีพเวชกรรม เลขที่ ${thaiDigits(c.doctor_license)}`, sigX - 90, y + 49, { w: sigW + 180, align: "center", size: 13 });

      // clinic stamp (round, blue, a little tilted): name · licence · address
      const cx = LM + 168, cy = y + 4, R = 66;
      doc.save(); doc.translate(cx, cy); doc.rotate(-9); doc.opacity(0.82);
      doc.lineWidth(2.2).strokeColor(BLUE).circle(0, 0, R).stroke(); doc.lineWidth(0.8).circle(0, 0, R - 5).stroke();
      const st = (s: string, yy: number, size: number, bold = false): number => {
        doc.font(bold ? "th-b" : "th").fontSize(size).fillColor(BLUE);
        let y2 = yy;
        for (const ln of wrapThai((t) => doc.widthOfString(t), s, 2 * R - 34)) { doc.text(ln, -R + 17, y2, { width: 2 * R - 34, align: "center", lineBreak: false }); y2 += size * 0.82; }
        return y2;
      };
      let sy = -R + 20;
      sy = st(c.facility_name, sy, 14, true) + 2;
      if (c.facility_license) sy = st(`ใบอนุญาตเลขที่ ${thaiDigits(c.facility_license)}`, sy, 11.5) + 2;
      if (c.facility_address) st(c.facility_address, sy, 10.5);
      doc.restore();

      // footnotes of the form
      let fy = 746;
      put("หมายเหตุ", LM, fy, { size: 15 });
      [["(๑) ให้ประทับตราสถานพยาบาลพร้อมทั้งระบุที่อยู่"], ["(๒) ต้องเป็นแพทย์ซึ่งได้ขึ้นทะเบียนรับใบอนุญาตประกอบวิชาชีพเวชกรรม"], ["(๓) ใบรับรองแพทย์ฉบับนี้ ให้ใช้ได้ ๑ เดือน นับตั้งแต่วันที่ตรวจร่างกาย"], ["(๔) ให้แนบผลการตรวจทางห้องปฏิบัติการมาพร้อมใบรับรองแพทย์ด้วย"]]
        .forEach(([t], i) => { put(t, LM + 70, fy + i * 17, { size: 14.5 }); });
      fy += 4 * 17 + 8;
      put(`เลขที่ใบรับรอง ${certNo(c.id)}${c.voided_at ? " · ยกเลิกแล้ว" : ""} · ใช้ได้ถึงวันที่ ${thaiDigits(longThaiDate(validUntil(c.exam_date)))}`, LM, fy, { size: 12.5, color: c.voided_at ? "#b91c1c" : "#6b7280", w: CW });
      if (c.voided_at) { doc.save().rotate(-30, { origin: [W / 2, 420] }).font("th-b").fontSize(70).fillColor("#b91c1c").opacity(0.16).text("ยกเลิก", 0, 380, { width: W, align: "center" }).restore(); }
      doc.end();
    } catch (e) { reject(e); }
  });
}
