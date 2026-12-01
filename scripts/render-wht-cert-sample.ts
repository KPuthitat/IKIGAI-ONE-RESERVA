// Renders ONE sample 50 ทวิ certificate with made-up data, for the accountant to check the layout / classification.
// Run: node --import tsx scripts/render-wht-cert-sample.ts [out.pdf]
import fs from "node:fs";
import { generateWhtCertPdf } from "../src/lib/wht-cert-pdf";

(async () => {
  const out = process.argv[2] ?? "wht-cert-sample.pdf";
  const pdf = await generateWhtCertPdf({
    sample: true, bookNo: "1", runNo: "0001/2569",
    payer: { name: "บริษัท ตัวอย่าง จำกัด (สมมติ)", taxId: "0105500000000", address: "99/9 ถนนตัวอย่าง แขวงตัวอย่าง เขตตัวอย่าง กรุงเทพมหานคร 10110" },
    payee: { name: "นางสาวสมมติ ตัวอย่างดี", taxId: "1100000000000", address: "11/1 หมู่ 1 ตำบลตัวอย่าง อำเภอเมือง จังหวัดนนทบุรี 11000" },
    sequenceNo: "1", form: "pnd1a",
    rows: [
      { code: "1", paidDates: "ม.ค. – ธ.ค. 2569", paid: 252000, tax: 1250 },
      { code: "6", label: "เซอร์วิสชาร์จ (หัก 3%)", paidDates: "ม.ค. – ธ.ค. 2569", paid: 18400, tax: 552 }
    ],
    funds: { gpf: 0, sso: 9000, provident: 0 },
    payerMode: "withhold", issuedDate: "31 ธันวาคม 2569", signerName: "(ผู้มีอำนาจลงนาม)"
  });
  fs.writeFileSync(out, pdf);
  console.log(`wrote ${out} (${pdf.length} bytes)`);
})();
