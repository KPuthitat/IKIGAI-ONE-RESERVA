// 50 ทวิ certificate on the original form. Run: node --import tsx scripts/test-wht-cert.ts
import { generateWhtCertPdf } from "../src/lib/wht-cert-pdf";
import { PDFDocument, PDFName } from "pdf-lib";

(async () => {
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const pdf = await generateWhtCertPdf({
    sample: true, payer: { name: "บริษัท ตัวอย่าง จำกัด", taxId: "0105500000000", address: "99/9 กรุงเทพ" },
    payee: { name: "นางสาวสมมติ", taxId: "1100000000000", address: "11/1 นนทบุรี" }, sequenceNo: "1", form: "pnd1a",
    rows: [{ code: "1", paidDates: "2569", paid: 252000, tax: 1250 }, { code: "6", label: "เซอร์วิสชาร์จ", paidDates: "2569", paid: 18400.5, tax: 552.02 }],
    funds: { gpf: 0, sso: 9000, provident: 0 }, payerMode: "withhold", issued: { day: "31", month: "ธันวาคม", year: "2569" }
  });
  const doc = await PDFDocument.load(pdf);
  ok("renders a PDF", pdf.subarray(0, 4).toString() === "%PDF");
  ok("two pages: ฉบับที่ 1 and ฉบับที่ 2", doc.getPageCount() === 2);
  ok("no editable fields, no document scripts (the original form's buttons/JS are stripped)", doc.getForm().getFields().length === 0 && !doc.catalog.has(PDFName.of("Names")) && !doc.catalog.has(PDFName.of("OpenAction")));
  process.exit(failed ? 1 : 0);
})();
