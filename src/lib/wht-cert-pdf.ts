// หนังสือรับรองการหักภาษี ณ ที่จ่าย ตามมาตรา 50 ทวิ (owner 2026-12-01).
// The ORIGINAL Revenue Department form (public/forms/wht50-template.pdf) is used as the page; its editable fields are
// removed and the data is typed into the blanks with TH Sarabun New (pdfkit shapes Thai correctly), then laid onto the
// template with pdf-lib. Two pages: ฉบับที่ 1 (payee) and ฉบับที่ 2 (payer's copy) — the form itself lists both.
// Pure: the caller passes every figure.

import PDFDocument from "pdfkit";
import { PDFDocument as PdfLib, PDFName } from "pdf-lib";
import fs from "node:fs";
import path from "node:path";
import { bahtText } from "./bahttext";

export type WhtCertForm = "pnd1a" | "pnd1a_special" | "pnd2" | "pnd3" | "pnd2a" | "pnd3a" | "pnd53";
/** 1 เงินเดือน 40(1) · 2 ค่าธรรมเนียม 40(2) · 3 ลิขสิทธิ์ 40(3) · 4a ดอกเบี้ย · 5 ตามคำสั่งกรมฯ · 6 อื่น ๆ (ระบุ) */
export type WhtIncomeRow = { code: "1" | "2" | "3" | "4a" | "5" | "6"; label?: string; paidDates: string; paid: number; tax: number };

export type WhtCertData = {
  bookNo?: string; runNo?: string;
  payer: { name: string; taxId: string; address: string };
  payee: { name: string; taxId: string; address: string };
  sequenceNo: string;
  form: WhtCertForm;
  rows: WhtIncomeRow[];
  funds: { gpf: number; sso: number; provident: number };
  payerMode: "withhold" | "forever" | "once" | "other";
  payerOther?: string;
  issued: { day: string; month: string; year: string };   // วันที่ออกหนังสือรับรอง
  sample?: boolean;
};

const TEMPLATE = path.join(process.cwd(), "public", "forms", "wht50-template.pdf");
const FONT_REG = path.join(process.cwd(), "public", "fonts", "THSarabunNew-Regular.ttf");
const FONT_BOLD = path.join(process.cwd(), "public", "fonts", "THSarabunNew-Bold.ttf");
const PAGE_H = 842;

// Blank rectangles of the original form (PDF points, origin bottom-left): [x, y, w, h].
type Box = [number, number, number, number];
const ROW: Record<WhtIncomeRow["code"], { date: Box; pay: Box; tax: Box }> = {
  "1": { date: [327, 533, 75, 13], pay: [411, 533, 79, 14], tax: [496, 534, 65, 13] },
  "2": { date: [328, 519, 75, 14], pay: [410, 520, 79, 14], tax: [496, 519, 65, 13] },
  "3": { date: [328, 504, 76, 14], pay: [411, 504, 79, 14], tax: [496, 504, 65, 13] },
  "4a": { date: [328, 490, 75, 14], pay: [412, 490, 79, 14], tax: [496, 490, 65, 13] },
  "5": { date: [327, 216, 76, 14], pay: [409, 216, 80, 14], tax: [496, 215, 65, 15] },
  "6": { date: [327, 199, 76, 14], pay: [409, 199, 80, 14], tax: [496, 198, 65, 15] }
};
const FORM_BOX: Record<WhtCertForm, Box> = { pnd1a: [209, 603, 13, 13], pnd1a_special: [288, 603, 13, 13], pnd3: [471, 602, 13, 13], pnd2: [395, 602, 13, 13], pnd2a: [209, 584, 13, 13], pnd3a: [287, 584, 13, 13], pnd53: [395, 584, 13, 13] };
const MODE_BOX: Record<WhtCertData["payerMode"], Box> = { withhold: [83, 119, 12, 12], forever: [177, 120, 11, 12], once: [282, 120, 12, 12], other: [394, 119, 12, 12] };
// 13 boxes grouped 1-4-5-2-1; first x of each group and cell width (measured from the template)
const ID_GROUPS: Array<[number, number]> = [[1, 374.4], [4, 392.4], [5, 446.9], [2, 512.9], [1, 544.4]];

const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function overlay(d: WhtCertData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: "A4", margin: 0 });
      const chunks: Buffer[] = [];
      doc.on("data", (c: Buffer) => chunks.push(c)); doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject);
      doc.registerFont("th", FONT_REG); doc.registerFont("th-b", FONT_BOLD);
      doc.fillColor("#000000");
      const put = (text: string, [x, y, w, h]: Box, o: { align?: "left" | "center" | "right"; size?: number; bold?: boolean; padX?: number } = {}) => {
        if (!text) return;
        const size = o.size ?? 11;
        doc.font(o.bold ? "th-b" : "th").fontSize(size);
        const pad = o.padX ?? 2;
        doc.text(text, x + pad, PAGE_H - y - h / 2 - size * 0.5 - 2.2, { width: w - pad * 2, align: o.align ?? "left", lineBreak: false, ellipsis: true, height: size * 1.4 });
      };
      const tick = ([x, y, w, h]: Box) => doc.lineWidth(1.4).moveTo(x + w * 0.2, PAGE_H - y - h * 0.5).lineTo(x + w * 0.42, PAGE_H - y - h * 0.78).lineTo(x + w * 0.85, PAGE_H - y - h * 0.18).stroke();
      const digits = (id: string, y: number) => {
        const s = id.replace(/\D/g, "").padEnd(13, " ").slice(0, 13).split("");
        let i = 0;
        for (const [n, x0] of ID_GROUPS) {
          const cell = n === 2 ? 12.25 : 12;
          for (let k = 0; k < n; k++) { const ch = s[i++].trim(); if (ch) put(ch, [x0 + k * cell, y, cell, 15], { align: "center", size: 12.5, padX: 0 }); }
        }
      };

      // amounts: baht right-aligned against the column divider, satang in the narrow column beside it
      const amount = (n: number, b: Box, divX: number, o: { bold?: boolean } = {}) => {
        const [whole, sat] = n.toFixed(2).split(".");
        put(Number(whole).toLocaleString("en-US"), [b[0], b[1], divX - b[0], b[3]], { align: "right", padX: 2, ...o });
        put(sat, [divX, b[1], b[0] + b[2] - divX, b[3]], { align: "center", padX: 0, ...o });
      };
      put(d.bookNo ?? "", [519, 781, 40, 16], { align: "center" });
      put(d.runNo ?? "", [519, 765, 41, 16], { align: "center" });
      digits(d.payer.taxId, 744);
      put(d.payer.name, [54, 729, 262, 16], { bold: true, size: 12 });
      put(d.payer.address, [61, 708, 490, 16], { size: 11 });
      digits(d.payee.taxId, 676);
      put(d.payee.name, [53, 658, 262, 14], { bold: true, size: 12 });
      put(d.payee.address, [59, 629, 490, 16], { size: 11 });
      put(d.sequenceNo, [77, 601, 62, 15], { align: "center" });
      tick(FORM_BOX[d.form]);

      for (const r of d.rows) {
        const b = ROW[r.code];
        put(r.paidDates, b.date, { align: "center", size: 8.5, padX: 0 });
        amount(r.paid, b.pay, 474.9);
        amount(r.tax, b.tax, 546.3);
        if (r.code === "6" && r.label) put(r.label, [96, 197, 229, 17], { size: 10.5 });
      }
      const totPaid = d.rows.reduce((s, r) => s + r.paid, 0), totTax = d.rows.reduce((s, r) => s + r.tax, 0);
      amount(totPaid, [409, 180, 80, 15], 474.9, { bold: true });
      amount(totTax, [496, 180, 65, 16], 546.3, { bold: true });
      put(bahtText(Math.round(totTax * 100) / 100), [185, 158, 373, 19], { bold: true, size: 12 });
      put(money(d.funds.gpf), [216, 141, 57, 15], { align: "right", size: 10 });
      put(money(d.funds.sso), [357, 141, 51, 15], { align: "right", size: 10 });
      put(money(d.funds.provident), [484, 139, 62, 15], { align: "right", size: 10 });
      tick(MODE_BOX[d.payerMode]);
      if (d.payerMode === "other") put(d.payerOther ?? "", [468, 118, 90, 14], { size: 11 });
      put(d.issued.day, [342, 72, 24, 15], { align: "center", size: 11 });
      put(d.issued.month, [364, 71, 65, 17], { align: "center", size: 11 });
      put(d.issued.year, [429, 72, 41, 14], { align: "center", size: 11 });
      if (d.sample) { doc.font("th-b").fontSize(9).fillColor("#b00020").text("ตัวอย่างสำหรับตรวจสอบ — ข้อมูลสมมติ ไม่ใช่เอกสารจริง", 330, 4, { width: 260, lineBreak: false }); }
      doc.end();
    } catch (e) { reject(e); }
  });
}

/** The blank original form with its editable fields, buttons and scripts removed. */
async function cleanTemplate(): Promise<Uint8Array> {
  const t = await PdfLib.load(fs.readFileSync(TEMPLATE));
  t.catalog.delete(PDFName.of("AcroForm"));
  t.catalog.delete(PDFName.of("Names"));       // document-level JavaScript
  t.catalog.delete(PDFName.of("OpenAction"));
  t.catalog.delete(PDFName.of("AA"));
  for (const p of t.getPages()) p.node.delete(PDFName.of("Annots"));
  return t.save();
}

export async function generateWhtCertPdf(d: WhtCertData): Promise<Buffer> {
  const [tpl, ov] = await Promise.all([cleanTemplate(), overlay(d)]);
  const out = await PdfLib.create();
  out.setTitle("หนังสือรับรองการหักภาษี ณ ที่จ่าย (50 ทวิ)");
  const [tplPage] = await out.embedPdf(tpl, [0]);
  const [ovPage] = await out.embedPdf(ov, [0]);
  for (let i = 0; i < 2; i++) {
    const page = out.addPage([595, 842]);
    page.drawPage(tplPage, { x: 0, y: 0, width: 595, height: 842 });
    page.drawPage(ovPage, { x: 0, y: 0, width: 595, height: 842 });
  }
  return Buffer.from(await out.save());
}
