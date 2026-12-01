// หนังสือรับรองการหักภาษี ณ ที่จ่าย ตามมาตรา 50 ทวิ (owner 2026-12-01) — SAMPLE for the accountant to check.
// A4 portrait, laid out like the Revenue Department form: ฉบับที่ 1 (for the payee) + ฉบับที่ 2 (kept by the payer),
// one page each. pdfkit + TH Sarabun New (the font of the original form; public/fonts). Pure: the caller passes every figure.

import PDFDocument from "pdfkit";
import path from "node:path";
import { bahtText } from "./bahttext";

export type WhtCertForm = "pnd1a" | "pnd1a_special" | "pnd2" | "pnd3" | "pnd2a" | "pnd3a" | "pnd53";
export type WhtIncomeRow = { code: "1" | "2" | "3" | "4a" | "4b" | "5" | "6"; label?: string; paidDates: string; paid: number; tax: number };

export type WhtCertData = {
  bookNo?: string; runNo?: string;
  payer: { name: string; taxId: string; address: string; kind?: "person" | "company" };
  payee: { name: string; taxId: string; address: string };
  sequenceNo: string;            // ลำดับที่ ในแบบ
  form: WhtCertForm;
  rows: WhtIncomeRow[];
  funds: { gpf: number; sso: number; provident: number };   // เงินที่จ่ายเข้า กบข/กสจ · ประกันสังคม · กองทุนสำรองเลี้ยงชีพ
  payerMode: "withhold" | "forever" | "once" | "other";
  payerOther?: string;
  issuedDate: string;            // วัน เดือน ปี ที่ออกหนังสือรับรอง (text)
  signerName: string;
  sample?: boolean;
};

const FONT_REG = path.join(process.cwd(), "public", "fonts", "THSarabunNew-Regular.ttf");
const FONT_BOLD = path.join(process.cwd(), "public", "fonts", "THSarabunNew-Bold.ttf");
const INK = "#111111", MUTED = "#555555";
const money = (n: number) => { const [b, s] = n.toFixed(2).split("."); return { baht: Number(b).toLocaleString("en-US"), satang: s }; };

const FORMS: Array<[WhtCertForm, string]> = [["pnd1a", "(1) ภ.ง.ด.1ก"], ["pnd1a_special", "(2) ภ.ง.ด.1ก พิเศษ"], ["pnd2", "(3) ภ.ง.ด.2"], ["pnd3", "(4) ภ.ง.ด.3"], ["pnd2a", "(5) ภ.ง.ด.2ก"], ["pnd3a", "(6) ภ.ง.ด.3ก"], ["pnd53", "(7) ภ.ง.ด.53"]];
const ROWS: Array<{ code: WhtIncomeRow["code"]; text: string; indent: number }> = [
  { code: "1", text: "1. เงินเดือน ค่าจ้าง เบี้ยเลี้ยง โบนัส ฯลฯ ตามมาตรา 40 (1)", indent: 0 },
  { code: "2", text: "2. ค่าธรรมเนียม ค่านายหน้า ฯลฯ ตามมาตรา 40 (2)", indent: 0 },
  { code: "3", text: "3. ค่าแห่งลิขสิทธิ์ ฯลฯ ตามมาตรา 40 (3)", indent: 0 },
  { code: "4a", text: "4. (ก) ดอกเบี้ย ฯลฯ ตามมาตรา 40 (4) (ก)", indent: 0 },
  { code: "4b", text: "(ข) เงินปันผล เงินส่วนแบ่งกำไร ฯลฯ ตามมาตรา 40 (4) (ข)", indent: 12 },
  { code: "5", text: "5. การจ่ายเงินได้ที่ต้องหักภาษี ณ ที่จ่าย ตามคำสั่งกรมสรรพากรที่ออกตามมาตรา 3 เตรส เช่น รางวัล ส่วนลด ฯลฯ", indent: 0 },
  { code: "6", text: "6. อื่น ๆ (ระบุ)", indent: 0 }
];

function digitBoxes(doc: PDFKit.PDFDocument, id: string, x: number, y: number) {
  const d = id.replace(/\D/g, "").padEnd(13, " ").slice(0, 13).split("");
  const groups = [1, 4, 5, 2, 1];
  let cx = x, i = 0;
  doc.font("th-b").fontSize(10).fillColor(INK);
  for (const g of groups) {
    const w = g * 9 + 3;
    doc.lineWidth(0.6).rect(cx, y, w, 13).stroke();
    for (let k = 0; k < g; k++) doc.text(d[i++].trim(), cx + 1.5 + k * 9, y + 1.5, { width: 9, align: "center", lineBreak: false });
    cx += w + 3;
  }
}
const checkbox = (doc: PDFKit.PDFDocument, x: number, y: number, on: boolean) => {
  doc.lineWidth(0.6).rect(x, y, 10, 10).stroke();
  if (on) doc.lineWidth(1.2).moveTo(x + 2, y + 5.5).lineTo(x + 4.5, y + 8).lineTo(x + 8.5, y + 2).stroke().lineWidth(0.6);
};

export function generateWhtCertPdf(d: WhtCertData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: "A4", layout: "portrait", margin: 28 });
      const chunks: Buffer[] = [];
      doc.on("data", (c: Buffer) => chunks.push(c));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);
      doc.registerFont("th", FONT_REG); doc.registerFont("th-b", FONT_BOLD);
      // TH Sarabun New sets small for its point size — scale every size so it reads like the original form.
      const fs = doc.fontSize.bind(doc) as (n: number) => PDFKit.PDFDocument;
      (doc as unknown as { fontSize: (n: number) => PDFKit.PDFDocument }).fontSize = (n: number) => fs(n * 1.1);

      for (const copy of [1, 2] as const) {
        if (copy === 2) doc.addPage();
        const L = 28, R = doc.page.width - 28, W = R - L;
        doc.fillColor(INK);
        doc.font("th-b").fontSize(8.5).text(`ฉบับที่ ${copy}`, L, 22, { continued: true }).font("th").text(copy === 1 ? "  (สำหรับผู้ถูกหักภาษี ณ ที่จ่าย ใช้แนบพร้อมกับแบบแสดงรายการภาษี)" : "  (สำหรับผู้ถูกหักภาษี ณ ที่จ่าย เก็บไว้เป็นหลักฐาน)", { lineBreak: false });
        if (d.sample) doc.font("th-b").fontSize(8).fillColor("#b00020").text("ตัวอย่างสำหรับตรวจสอบ — ข้อมูลสมมติ ไม่ใช่เอกสารจริง", L, 10, { width: W, align: "center", lineBreak: false }).fillColor(INK);

        let y = 36;
        doc.lineWidth(0.8).rect(L, y, W, 760).stroke();
        doc.font("th-b").fontSize(14).text("หนังสือรับรองการหักภาษี ณ ที่จ่าย", L, y + 6, { width: W, align: "center", lineBreak: false });
        doc.font("th").fontSize(10).text("ตามมาตรา 50 ทวิ แห่งประมวลรัษฎากร", L, y + 24, { width: W, align: "center", lineBreak: false });
        doc.fontSize(9).text(`เล่มที่ ${d.bookNo ?? "......"}`, R - 90, y + 8, { lineBreak: false }).text(`เลขที่ ${d.runNo ?? "......"}`, R - 90, y + 22, { lineBreak: false });

        const party = (top: number, title: string, p: { name: string; taxId: string; address: string }) => {
          doc.lineWidth(0.6).rect(L + 6, top, W - 12, 78).stroke();
          doc.font("th-b").fontSize(9.5).text(title, L + 12, top + 5, { lineBreak: false });
          doc.font("th").fontSize(8.5).text("เลขประจำตัวประชาชน/ผู้เสียภาษีอากร (13 หลัก)*", R - 372, top + 5, { lineBreak: false });
          digitBoxes(doc, p.taxId, R - 205, top + 17);
          doc.font("th-b").fontSize(10).text(`ชื่อ  ${p.name}`, L + 12, top + 30, { width: W - 40, lineBreak: false, ellipsis: true });
          doc.font("th").fontSize(8).fillColor(MUTED).text("(ให้ระบุว่าเป็น บุคคล นิติบุคคล บริษัท สมาคม หรือคณะบุคคล)", L + 24, top + 43, { lineBreak: false }).fillColor(INK);
          doc.font("th").fontSize(9.5).text(`ที่อยู่  ${p.address}`, L + 12, top + 55, { width: W - 40, height: 20, ellipsis: true });
        };
        party(y + 44, "ผู้มีหน้าที่หักภาษี ณ ที่จ่าย : -", d.payer);
        party(y + 128, "ผู้ถูกหักภาษี ณ ที่จ่าย : -", d.payee);

        // ลำดับที่ + ประเภทแบบ
        const fy = y + 212;
        doc.font("th").fontSize(9.5).text("ลำดับที่", L + 12, fy + 2, { lineBreak: false });
        doc.lineWidth(0.6).rect(L + 52, fy, 60, 15).stroke();
        doc.font("th-b").text(d.sequenceNo, L + 52, fy + 2, { width: 60, align: "center", lineBreak: false });
        doc.font("th").fontSize(9.5).text("ในแบบ", L + 118, fy + 2, { lineBreak: false });
        FORMS.forEach(([k, label], i) => {
          const col = i < 4 ? i : i - 4, row = i < 4 ? 0 : 1;
          const x = L + 160 + col * 98, yy = fy - 1 + row * 17;
          checkbox(doc, x, yy + 1, d.form === k); doc.font("th").fontSize(8.5).text(label, x + 14, yy + 2, { lineBreak: false });
        });

        // income table
        const ty = fy + 40;
        const cx = [L + 6, L + 300, L + 392, L + 460, R - 6];   // type | date | paid | tax
        doc.lineWidth(0.6);
        doc.rect(cx[0], ty, cx[4] - cx[0], 30).stroke();
        doc.font("th-b").fontSize(9.5).text("ประเภทเงินได้พึงประเมินที่จ่าย", cx[0], ty + 9, { width: cx[1] - cx[0], align: "center", lineBreak: false });
        doc.font("th-b").fontSize(7.8).text("วัน เดือน หรือปีภาษี ที่จ่าย", cx[1], ty + 4, { width: cx[2] - cx[1], align: "center" });
        doc.fontSize(7.8).text("จำนวนเงินที่จ่าย", cx[2], ty + 9, { width: cx[3] - cx[2], align: "center", lineBreak: false });
        doc.fontSize(7).text("ภาษีที่หักและ\nนำส่งไว้", cx[3], ty + 4, { width: cx[4] - cx[3], align: "center" });
        for (const x of cx.slice(1, 4)) doc.moveTo(x, ty).lineTo(x, ty + 30 + 208 + 22).stroke();
        let ry = ty + 30;
        const rowH = [30, 30, 30, 22, 22, 44, 30];
        ROWS.forEach((r, i) => {
          const data = d.rows.find((x) => x.code === r.code);
          doc.moveTo(cx[0], ry).lineTo(cx[4], ry).stroke();
          doc.font("th").fontSize(8.5).fillColor(INK).text(r.code === "6" && data?.label ? `6. อื่น ๆ (ระบุ) ${data.label}` : r.text, cx[0] + 6 + r.indent, ry + 5, { width: cx[1] - cx[0] - 12 - r.indent, height: rowH[i] - 6 });
          if (data) {
            doc.font("th").fontSize(8.5).text(data.paidDates, cx[1] + 2, ry + 5, { width: cx[2] - cx[1] - 4, align: "center", height: rowH[i] - 6 });
            const p = money(data.paid), t = money(data.tax);
            doc.font("th-b").fontSize(9.5).text(`${p.baht}.${p.satang}`, cx[2] + 2, ry + 5, { width: cx[3] - cx[2] - 6, align: "right", lineBreak: false });
            doc.text(`${t.baht}.${t.satang}`, cx[3] + 2, ry + 5, { width: cx[4] - cx[3] - 6, align: "right", lineBreak: false });
          }
          ry += rowH[i];
        });
        doc.moveTo(cx[0], ry).lineTo(cx[4], ry).stroke();
        doc.rect(cx[0], ry, cx[4] - cx[0], 22).stroke();
        const totPaid = d.rows.reduce((s, r) => s + r.paid, 0), totTax = d.rows.reduce((s, r) => s + r.tax, 0);
        doc.font("th-b").fontSize(9.5).text("รวมเงินที่จ่ายและภาษีที่หักนำส่ง", cx[0], ry + 6, { width: cx[2] - cx[0] - 8, align: "right", lineBreak: false });
        const tp = money(totPaid), tt = money(totTax);
        doc.text(`${tp.baht}.${tp.satang}`, cx[2] + 2, ry + 6, { width: cx[3] - cx[2] - 6, align: "right", lineBreak: false });
        doc.text(`${tt.baht}.${tt.satang}`, cx[3] + 2, ry + 6, { width: cx[4] - cx[3] - 6, align: "right", lineBreak: false });
        ry += 22;
        doc.rect(cx[0], ry, cx[4] - cx[0], 20).stroke();
        doc.font("th-b").fontSize(9).text("รวมเงินภาษีที่หักนำส่ง (ตัวอักษร)", cx[0] + 6, ry + 5, { lineBreak: false });
        doc.font("th").fontSize(9.5).text(bahtText(totTax), cx[0] + 170, ry + 4, { width: cx[4] - cx[0] - 176, lineBreak: false, ellipsis: true });
        ry += 28;

        // funds
        doc.rect(cx[0], ry, cx[4] - cx[0], 20).stroke();
        const f = (n: number) => { const m = money(n); return `${m.baht}.${m.satang}`; };
        doc.font("th-b").fontSize(8).text("เงินที่จ่ายเข้า", cx[0] + 6, ry + 6, { continued: true }).font("th").fontSize(7.2).text(`  กบข./กสจ./ครูเอกชน ${f(d.funds.gpf)} บาท   กองทุนประกันสังคม ${f(d.funds.sso)} บาท   กองทุนสำรองเลี้ยงชีพ ${f(d.funds.provident)} บาท`, { lineBreak: false });
        ry += 28;

        // payer mode
        doc.rect(cx[0], ry, cx[4] - cx[0], 22).stroke();
        doc.font("th-b").fontSize(9).text("ผู้จ่ายเงิน", cx[0] + 6, ry + 6, { lineBreak: false });
        const modes: Array<[WhtCertData["payerMode"], string]> = [["withhold", "(1) หัก ณ ที่จ่าย"], ["forever", "(2) ออกให้ตลอดไป"], ["once", "(3) ออกให้ครั้งเดียว"], ["other", `(4) อื่น ๆ (ระบุ) ${d.payerOther ?? ""}`]];
        modes.forEach(([k, label], i) => { const x = cx[0] + 60 + i * 120; checkbox(doc, x, ry + 6, d.payerMode === k); doc.font("th").fontSize(8.5).text(label, x + 14, ry + 7, { lineBreak: false }); });
        ry += 30;

        // certification + signature
        doc.rect(cx[0], ry, 170, 70).stroke().rect(cx[0] + 176, ry, cx[4] - cx[0] - 176, 70).stroke();
        doc.font("th-b").fontSize(8).text("คำเตือน", cx[0] + 5, ry + 4, { lineBreak: false });
        doc.font("th").fontSize(6.5).text("ผู้มีหน้าที่ออกหนังสือรับรองการหักภาษี ณ ที่จ่าย ฝ่าฝืนไม่ปฏิบัติตามมาตรา 50 ทวิ แห่งประมวลรัษฎากร ต้องรับโทษทางอาญาตามมาตรา 35 แห่งประมวลรัษฎากร", cx[0] + 5, ry + 15, { width: 160 });
        const sx = cx[0] + 184;
        doc.font("th").fontSize(7.8).text("ขอรับรองว่าข้อความและตัวเลขดังกล่าวข้างต้นถูกต้องตรงกับความจริงทุกประการ", sx, ry + 4, { lineBreak: false });
        doc.font("th").fontSize(9).text(`ลงชื่อ ${d.signerName}  ผู้จ่ายเงิน`, sx, ry + 24, { lineBreak: false });
        doc.fontSize(8.5).text(`วันที่ ${d.issuedDate}`, sx, ry + 42, { lineBreak: false });
        doc.circle(cx[4] - 36, ry + 34, 24).dash(2, { space: 2 }).stroke().undash();
        doc.fontSize(7).text("ประทับตรา\nนิติบุคคล\n(ถ้ามี)", cx[4] - 60, ry + 24, { width: 48, align: "center" });
        ry += 80;
        doc.font("th").fontSize(6.8).fillColor(MUTED).text("หมายเหตุ  เลขประจำตัวผู้เสียภาษีอากร (13 หลัก)* หมายถึง  1. กรณีบุคคลธรรมดาไทย ให้ใช้เลขประจำตัวประชาชนของกรมการปกครอง  2. กรณีนิติบุคคล ให้ใช้เลขทะเบียนนิติบุคคลของกรมพัฒนาธุรกิจการค้า  3. กรณีอื่น ๆ นอกเหนือจาก 1. และ 2. ให้ใช้เลขประจำตัวผู้เสียภาษีอากร (13 หลัก) ของกรมสรรพากร", cx[0], ry, { width: cx[4] - cx[0] });
      }
      doc.end();
    } catch (e) { reject(e); }
  });
}
