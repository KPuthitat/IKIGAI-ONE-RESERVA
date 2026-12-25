// The printed / previewed memorandum (owner 2026-12-18): a letterhead, a From / To box, the ticked purposes, CC, subject, body and the signatures —
// every name is a person in the system (From = the author, To = the people asked to sign, CC = people copied). One pure function builds the whole page,
// so the on-screen preview and the print window show exactly the same thing.
import type { MemoDetail } from "./memos";
import { MEMO_PURPOSES } from "./memo-purposes";

const esc = (s: string) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const baht = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** "2026-12-18 09:30:00" or ISO → "18/12/2569" */
export function memoDate(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? `${m[3]}/${m[2]}/${Number(m[1]) + 543}` : "";
}
const person = (name: string, position: string) => `<div class="pn">${esc(name)}</div>${position ? `<div class="pp">${esc(position)}</div>` : ""}`;

export type MemoDocOpts = { origin?: string; company?: string; autoPrint?: boolean };

export function memoDocumentHtml(m: MemoDetail, o: MemoDocOpts = {}): string {
  const origin = o.origin ?? "";
  const company = o.company || "NOKHOOK OS";
  const purposes = new Set(m.purposes);
  const box = (on: boolean) => `<span class="cb${on ? " on" : ""}">${on ? "&#10003;" : ""}</span>`;
  const purposeCell = (key: string) => {
    const p = MEMO_PURPOSES.find((x) => x.key === key)!;
    const extra = key === "other" && m.purposeOther ? ` : ${esc(m.purposeOther)}` : "";
    return `<div class="pu">${box(purposes.has(p.key))}<span><b>${esc(p.th)}</b><span class="en"> / ${esc(p.en)}</span>${extra}</span></div>`;
  };
  const rows = m.items.map((i) => `<tr><td class="c">${i.lineNo}</td><td>${esc(i.description)}</td><td class="r">${i.qty} ${esc(i.unit)}</td><td class="r">${baht(i.unitPrice)}</td><td class="r">${baht(i.amount)}</td></tr>`).join("");
  const detail = m.kind === "funding"
    ? `<p>ขอเบิกเงินโอนจาก <b>${esc(m.fromAccountName ?? "—")}</b> ไปยัง <b>${esc(m.toAccountName ?? "—")}</b>${m.weekStart ? ` สำหรับสัปดาห์ที่เริ่มวันที่ ${esc(memoDate(m.weekStart))}` : ""} จำนวนเงิน <b>${baht(m.total)} บาท</b></p>`
    : `<p class="meta">หมวด ${esc(m.category)} · ผู้จำหน่าย ${esc(m.vendorName || "—")}${m.neededDate ? ` · วันที่ต้องการ ${esc(memoDate(m.neededDate))}` : ""}${m.payAccountName ? ` · จ่ายจาก ${esc(m.payAccountName)}` : ""}</p>
       <table class="items"><thead><tr><th class="c">ลำดับ</th><th>รายการ</th><th class="r">จำนวน</th><th class="r">ราคาต่อหน่วย</th><th class="r">จำนวนเงิน</th></tr></thead><tbody>${rows}
       ${m.vatRate ? `<tr><td colspan="4" class="r">รวมก่อนภาษี</td><td class="r">${baht(m.subtotal)}</td></tr><tr><td colspan="4" class="r">ภาษีมูลค่าเพิ่ม ${m.vatRate}%</td><td class="r">${baht(m.vatAmount)}</td></tr>` : ""}
       <tr class="tot"><td colspan="4" class="r">รวมทั้งสิ้น</td><td class="r">${baht(m.total)}</td></tr></tbody></table>`;
  const sign = (s: MemoDetail["signers"][number]) => `<div class="sig"><div class="img">${s.signature ? `<img src="${s.signature}" alt="">` : ""}</div>
      <div class="dots"></div><div class="sn">( ${esc(s.name)} )</div>${s.position ? `<div class="sp">${esc(s.position)}</div>` : ""}
      <div class="ss">${s.status === "signed" ? `ลงนามเมื่อ ${esc(memoDate(s.signedAt))}` : s.status === "rejected" ? `ไม่เห็นชอบ${s.comment ? `: ${esc(s.comment)}` : ""}` : "รอลงนาม"}</div></div>`;
  const authorPos = [m.author.position, m.branchName].filter(Boolean).join(" · ");
  return `<!doctype html><html lang="th"><head><meta charset="utf-8"><title>${esc(m.memoNo)}</title><style>
  @font-face{font-family:"LINE Seed Sans TH";src:url("${origin}/fonts/LINESeedSansTH-Regular.woff2") format("woff2");font-weight:400}
  @font-face{font-family:"LINE Seed Sans TH";src:url("${origin}/fonts/LINESeedSansTH-Bold.woff2") format("woff2");font-weight:700}
  @page{size:A4;margin:12mm}
  *{box-sizing:border-box} body{margin:0;background:#fff;color:#111827;font-family:"LINE Seed Sans TH","Sarabun",system-ui,sans-serif;font-size:13.5px;line-height:1.6}
  .page{width:186mm;margin:0 auto;padding:4mm 0}
  .head{display:flex;align-items:center;justify-content:center;gap:12px;position:relative;min-height:74px}
  .logo{display:flex;align-items:center;gap:10px}.logo img{height:64px;width:64px;object-fit:contain}.logo .t{font-size:22px;font-weight:700;color:#1e3a5f;letter-spacing:.02em;line-height:1.1}.logo .s{font-size:11px;color:#8a6d2f;letter-spacing:.18em}
  .tag{position:absolute;right:0;bottom:0;background:#1e3a5f;color:#fff;border-radius:8px 8px 0 0;padding:3px 12px;font-size:11px;letter-spacing:.06em}
  .date{font-weight:700;margin:2px 0 0;padding-bottom:3px;position:relative}
  .rule{height:5px;background:linear-gradient(90deg,#1e3a5f 0 66%,#b8964e 66% 100%);border-radius:1px}
  table.fromto{width:100%;border-collapse:collapse;border-bottom:1px solid #1e3a5f}
  table.fromto td{vertical-align:top;padding:8px 10px;width:50%}table.fromto td+td{border-left:1px solid #1e3a5f}
  .lab{font-weight:700;margin-bottom:2px}.pn{font-weight:700}.pp{color:#475569;font-size:12.5px;margin-bottom:3px}.k{color:#475569}
  .purposes{display:grid;grid-template-columns:1fr 1fr;border-bottom:1px solid #1e3a5f}.purposes>div{padding:7px 10px}.purposes>div+div{border-left:1px solid #1e3a5f}
  .pu{display:flex;gap:7px;align-items:flex-start;margin:2px 0}.en{color:#475569;font-size:12px}
  .cb{display:inline-flex;align-items:center;justify-content:center;flex:none;width:15px;height:15px;border:1.4px solid #111827;margin-top:4px;font-size:13px;font-weight:700;line-height:1}
  .cc{padding:8px 10px;border-bottom:1px solid #1e3a5f}
  .subject{margin:16px 0 6px;font-size:15px}.subject b{font-weight:700}
  .bodytext{white-space:pre-line;margin:0 0 8px;text-indent:2em}.meta{color:#475569;font-size:12.5px;margin:6px 0}
  table.items{width:100%;border-collapse:collapse;margin:8px 0}table.items th,table.items td{border:1px solid #94a3b8;padding:4px 8px;text-align:left}table.items th{background:#f1f5f9}
  .r{text-align:right}.c{text-align:center;width:48px}.tot td{font-weight:700;background:#f8fafc}
  .sigs{display:flex;flex-wrap:wrap;justify-content:space-around;gap:26px 18px;margin-top:34px}
  .sig{width:230px;text-align:center;break-inside:avoid}.sig .img{height:74px;display:flex;align-items:flex-end;justify-content:center}.sig .img img{max-height:70px;max-width:210px}
  .sig .dots{border-bottom:1.5px dotted #334155;margin:0 6px}.sn{margin-top:4px}.sp{font-weight:700}.ss{font-size:11px;color:#64748b;margin-top:2px}
  .foot{margin-top:34px}.foot .lines{display:flex;justify-content:space-between;gap:10px;font-size:12px;margin-top:8px}.foot .lines span{flex:1;white-space:nowrap;overflow:hidden}
  </style></head><body><div class="page">
  <div class="head"><div class="logo"><img src="${origin}/app-icon.png" alt=""><div><div class="t">${esc(company)}</div><div class="s">M E M O R A N D U M</div></div></div></div>
  <div class="date">วันที่ / Date : ${esc(memoDate(m.submittedAt ?? m.createdAt))}<div class="tag">MEMORANDUM</div></div><div class="rule"></div>
  <table class="fromto"><tr>
    <td><div class="lab">จาก / From :</div><div><span class="k">ชื่อ / Name :</span> <span class="pn">${esc(m.author.name || m.authorName)}</span></div><div><span class="k">สังกัด / Dept :</span> ${esc(authorPos || "—")}</div></td>
    <td><div class="lab">ถึง / To :</div>${m.signers.length ? m.signers.map((s) => `<div>${person(s.name, s.position ?? "")}</div>`).join("") : '<div class="pp">ยังไม่ได้เลือกผู้ลงนาม</div>'}</td>
  </tr></table>
  <div class="purposes"><div>${purposeCell("approve")}${purposeCell("info")}</div><div>${purposeCell("comment")}${purposeCell("other")}</div></div>
  <div class="cc"><b>CC :</b> ${m.cc.length ? m.cc.map((c) => `${esc(c.name)}${c.position ? ` (${esc(c.position)})` : ""}`).join(", ") : "—"}</div>
  <div class="subject"><b>เรื่อง</b> ${esc(m.subject)}</div>
  ${m.body ? `<p class="bodytext">${esc(m.body)}</p>` : ""}
  ${detail}
  <div class="sigs">${m.signers.map(sign).join("")}</div>
  <div class="foot"><div class="rule"></div><div class="lines"><span>เลขที่เอกสาร ${esc(m.memoNo)}</span><span>วัน/เดือน/ปี ${esc(memoDate(m.submittedAt ?? m.createdAt))}</span><span>ผู้ลงทะเบียน ........................</span><span>ผู้รับเอกสาร ........................</span></div></div>
  </div>${o.autoPrint ? "<script>window.onload=()=>setTimeout(()=>window.print(),400)<\/script>" : ""}</body></html>`;
}
