// INVENTA purchase-order PDF generator (owner 2026-06-06).
//
// Replaces the old browser-print HTML preview (which overflowed the page)
// with a real, downloadable A4 PDF. Server-side via pdfkit + an embedded
// LINE Seed Sans TH TTF so Thai shapes correctly (fontkit applies the
// font's OpenType layout). Column widths are computed to fit the A4
// content box and the item column wraps, so the table can never run off
// the page. Multi-page orders repeat the table header on each page.
//
// pdfkit is marked external in next.config.js so its AFM data files load
// at runtime instead of being (incorrectly) bundled by webpack.

import PDFDocument from "pdfkit";
import path from "node:path";

export type PoPdfLine = {
  item_name: string;
  item_code: string | null;
  unit: string | null;
  qty_on_hand: number | null;
  order_qty: number;
  unit_cost_at_order: number;
};

export type PoPdfData = {
  orderId: number;
  /** The PO number to print (the new purchasing flow: PO-2026-0001); the old INVENTA orders printed PO-<orderId>. */
  poNo?: string;
  status: string;          // already-localised Thai status label
  createdAtIso: string;
  note: string | null;
  /** What was ordered, typed by hand (a lump-sum PO has no item lines) — printed in its own box under the table so the vendor can see it (owner 2027-01-02). */
  detail?: string | null;
  requesterName: string | null;
  approverName: string | null;
  /** When the PO was approved (ISO). Present → the approver box shows a red APPROVED stamp instead of a blank signature line (owner 2027-01-02). */
  approvedAtIso?: string | null;
  supplierName: string;
  buyerName: string;
  buyerAddress: string;
  buyerTaxId: string | null;
  buyerBranchCode: string | null;
  buyerPhone: string | null;
  lines: PoPdfLine[];
  /** Supplier-facing copy (owner 2026-06-08): hide on-hand + cost + total
   *  columns and the subtotal — show only รายการ / รหัส / จำนวน / หน่วย. */
  hideCost?: boolean;
};

const FONT_REG = path.join(process.cwd(), "public", "fonts", "LINESeedSansTH-Regular.ttf");
const FONT_BOLD = path.join(process.cwd(), "public", "fonts", "LINESeedSansTH-Bold.ttf");

const TH_MONTHS = [
  "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
  "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"
];

/** "6 มิถุนายน 2569" — full Thai month + Buddhist-era year. */
function thaiDate(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso.slice(0, 10);
  // Use Bangkok-local calendar date.
  const bkk = new Date(d.getTime() + 7 * 3600_000);
  return `${bkk.getUTCDate()} ${TH_MONTHS[bkk.getUTCMonth()]} พ.ศ. ${bkk.getUTCFullYear() + 543}`;
}

function baht(n: number): string {
  return "฿" + n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// House colours (the app's violet) so the document reads as part of the same system (owner 2026-12-24: the old layout looked plain).
const BRAND = "#6B4FD8", BRAND_D = "#4F36B0", TINT = "#F3F0FD", INK = "#1f2937", MUTED = "#6b7280", HAIR = "#e5e7eb", ZEBRA = "#faf9fe";

/** Generate the PO PDF and resolve to a Buffer. */
export function generatePoPdf(data: PoPdfData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: "A4", margin: 40, bufferPages: true });
      const chunks: Buffer[] = [];
      doc.on("data", (c: Buffer) => chunks.push(c));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);

      doc.registerFont("th", FONT_REG);
      doc.registerFont("th-b", FONT_BOLD);

      const pageW = doc.page.width;
      const left = doc.page.margins.left;
      const right = pageW - doc.page.margins.right;
      const contentW = right - left;
      const top = 40;
      const bottom = doc.page.height - 64;   // room for the footer
      const band = () => { doc.save(); doc.rect(0, 0, pageW, 8).fill(BRAND); doc.restore(); };
      band();
      doc.on("pageAdded", band);
      const label = (text: string, x: number, y: number, w: number, align: "left" | "right" | "center" = "left") =>
        doc.font("th").fontSize(8).fillColor(MUTED).text(text, x, y, { width: w, align, lineBreak: false });

      // ── Header: the buyer (left) and the document title (right) ──
      const halfW = contentW / 2 - 10;
      let ly = top;
      doc.font("th-b").fontSize(13).fillColor(INK).text(data.buyerName, left, ly, { width: halfW });
      ly = doc.y + 1;
      doc.font("th").fontSize(8.5).fillColor(MUTED);
      if (data.buyerAddress) { doc.text(data.buyerAddress, left, ly, { width: halfW }); ly = doc.y; }
      if (data.buyerTaxId) { doc.text(`เลขประจำตัวผู้เสียภาษี ${data.buyerTaxId}${data.buyerBranchCode ? ` (สาขา ${data.buyerBranchCode})` : ""}`, left, ly, { width: halfW }); ly = doc.y; }
      if (data.buyerPhone) { doc.text(`โทร. ${data.buyerPhone}`, left, ly, { width: halfW }); ly = doc.y; }
      doc.font("th-b").fontSize(26).fillColor(BRAND).text("ใบสั่งซื้อ", left + contentW / 2, top - 4, { width: contentW / 2, align: "right", lineBreak: false });
      doc.font("th").fontSize(8.5).fillColor(MUTED).text("PURCHASE ORDER", left + contentW / 2, top + 30, { width: contentW / 2, align: "right", characterSpacing: 1.6, lineBreak: false });
      let y = Math.max(ly, top + 48) + 14;

      // ── Document facts: number · date · (status | requester) ──
      const metaH = 44;
      doc.roundedRect(left, y, contentW, metaH, 10).fill(TINT);
      const facts: Array<[string, string, boolean]> = [
        ["เลขที่ใบสั่งซื้อ", data.poNo ?? `PO-${data.orderId}`, true],
        ["วันที่", thaiDate(data.createdAtIso), false],
        ...(data.hideCost ? [] : [["สถานะ", data.status, false] as [string, string, boolean]])   // the supplier copy has no internal status
      ];
      const fw = data.hideCost ? [contentW * 0.5, contentW * 0.5] : [contentW * 0.3, contentW * 0.4, contentW * 0.3];
      let fx = left;
      facts.forEach(([k, v, strong], i) => {
        label(k, fx + 16, y + 8, fw[i] - 20);
        doc.font("th-b").fontSize(strong ? 12 : 11).fillColor(strong ? BRAND_D : INK).text(v, fx + 16, y + 21, { width: fw[i] - 20, lineBreak: false, ellipsis: true });
        fx += fw[i];
      });
      y += metaH + 12;

      // ── Supplier ──
      doc.font("th-b").fontSize(12);
      const supH = doc.heightOfString(data.supplierName, { width: contentW - 32 });
      const supBoxH = 26 + supH + 8;
      doc.roundedRect(left, y, contentW, supBoxH, 10).lineWidth(0.8).strokeColor(HAIR).stroke();
      label("ผู้จำหน่าย", left + 16, y + 9, 200);
      doc.font("th-b").fontSize(12).fillColor(INK).text(data.supplierName, left + 16, y + 22, { width: contentW - 32 });
      y += supBoxH + 16;

      // ── Table ──
      // Column widths (sum = contentW = 515pt). Supplier copy (hideCost) drops คงเหลือ/ทุน/รวม and widens the rest.
      const cols = data.hideCost ? [
        { key: "no", label: "ลำดับ", w: 36, align: "center" as const },
        { key: "item", label: "รายการ", w: 243, align: "left" as const },
        { key: "code", label: "รหัส", w: 110, align: "left" as const },
        { key: "order", label: "จำนวน", w: 56, align: "right" as const },
        { key: "unit", label: "หน่วย", w: 70, align: "left" as const }
      ] : [
        { key: "no", label: "ลำดับ", w: 40, align: "center" as const },
        { key: "item", label: "รายการ", w: 130, align: "left" as const },
        { key: "code", label: "รหัส", w: 80, align: "left" as const },
        { key: "onhand", label: "คงเหลือ", w: 50, align: "right" as const },
        { key: "order", label: "จำนวน", w: 44, align: "right" as const },
        { key: "unit", label: "หน่วย", w: 48, align: "left" as const },
        { key: "cost", label: "ราคาต่อหน่วย", w: 62, align: "right" as const },
        { key: "total", label: "รวม", w: 61, align: "right" as const }
      ];
      const colX: number[] = [];
      { let x = left; for (const c of cols) { colX.push(x); x += c.w; } }
      const cellPad = 6;

      function drawHeaderRow(atY: number): number {
        doc.roundedRect(left, atY, contentW, 24, 7).fill(BRAND);
        doc.font("th-b").fontSize(9).fillColor("#ffffff");
        cols.forEach((c, i) => doc.text(c.label, colX[i] + cellPad, atY + 6, { width: c.w - cellPad * 2, align: c.align, lineBreak: false }));
        return atY + 24;
      }
      y = drawHeaderRow(y);

      let subtotal = 0;
      const numFmt = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const qtyFmt = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 3 });
      data.lines.forEach((l, idx) => {
        const lineTotal = l.order_qty * l.unit_cost_at_order;
        subtotal += lineTotal;
        const cellFor = (key: string): string => {
          switch (key) {
            case "no": return String(idx + 1);
            case "item": return l.item_name;
            case "code": return l.item_code ?? "—";
            case "onhand": return l.qty_on_hand != null ? qtyFmt(l.qty_on_hand) : "—";
            case "order": return qtyFmt(l.order_qty);
            case "unit": return l.unit ?? "—";
            case "cost": return numFmt(l.unit_cost_at_order);
            case "total": return numFmt(lineTotal);
            default: return "";
          }
        };
        const itemCol = cols.find((c) => c.key === "item")!;
        doc.font("th").fontSize(9.5);
        const rowH = Math.max(24, doc.heightOfString(l.item_name, { width: itemCol.w - cellPad * 2 }) + 12);
        if (y + rowH > bottom) { doc.addPage(); y = drawHeaderRow(top); }
        if (idx % 2 === 1) doc.rect(left, y, contentW, rowH).fill(ZEBRA);
        doc.font("th").fontSize(9.5).fillColor(INK);
        cols.forEach((c, i) => {
          doc.fillColor(c.key === "no" ? MUTED : INK).text(cellFor(c.key), colX[i] + cellPad, y + 6, {
            width: c.w - cellPad * 2, align: c.align,
            // Keep the รหัส (drug code) on a single line (owner 2026-06-07).
            lineBreak: c.key !== "code"
          });
        });
        y += rowH;
        doc.moveTo(left, y).lineTo(right, y).lineWidth(0.5).strokeColor(HAIR).stroke();
      });
      y += 10;

      // Total — internal copy only (hidden on the supplier PDF).
      if (!data.hideCost) {
        if (y + 40 > bottom) { doc.addPage(); y = top; }
        const bw = 230;
        doc.roundedRect(right - bw, y, bw, 34, 10).fill(TINT);
        doc.font("th").fontSize(9.5).fillColor(MUTED).text("รวมเป็นเงิน (ราคาทุน)", right - bw + 14, y + 10, { width: 110, lineBreak: false });
        doc.font("th-b").fontSize(14).fillColor(BRAND_D).text(baht(subtotal), right - 120, y + 8, { width: 106, align: "right", lineBreak: false });
        y += 34 + 14;
      } else y += 4;

      // Typed description of what is ordered (lump-sum PO): its own box, full width, so it is never lost in the small note
      if (data.detail && data.detail.trim()) {
        doc.font("th").fontSize(10);
        const dh = doc.heightOfString(data.detail, { width: contentW - 28 });
        if (y + dh + 44 > bottom) { doc.addPage(); y = top; }
        doc.roundedRect(left, y, contentW, dh + 40, 10).lineWidth(0.8).strokeColor(HAIR).stroke();
        label("รายละเอียดสิ่งที่สั่ง", left + 14, y + 8, 260);
        doc.font("th").fontSize(10).fillColor(INK).text(data.detail, left + 14, y + 24, { width: contentW - 28 });
        y += dh + 40 + 14;
      }

      // Note
      if (data.note) {
        doc.font("th").fontSize(9.5);
        const nh = doc.heightOfString(data.note, { width: contentW - 30 });
        if (y + nh + 30 > bottom) { doc.addPage(); y = top; }
        doc.roundedRect(left, y, 3, nh + 22, 1.5).fill(BRAND);
        label("หมายเหตุ", left + 14, y + 2, 200);
        doc.font("th").fontSize(9.5).fillColor(INK).text(data.note, left + 14, y + 15, { width: contentW - 30 });
        y += nh + 22 + 16;
      }

      // ── Signatures (right after the content, not pinned to the page bottom) ──
      if (y + 96 > bottom) { doc.addPage(); y = top; }
      const sigW = (contentW - 60) / 2;
      const sigTop = y + 40;
      const sig = (x: number, role: string, name: string | null) => {
        doc.moveTo(x, sigTop).lineTo(x + sigW, sigTop).lineWidth(0.8).strokeColor("#9ca3af").stroke();
        doc.font("th-b").fontSize(9.5).fillColor(INK).text(name ?? " ", x, sigTop + 6, { width: sigW, align: "center", lineBreak: false, ellipsis: true });
        doc.font("th").fontSize(8.5).fillColor(MUTED).text(role, x, sigTop + 20, { width: sigW, align: "center", lineBreak: false });
        doc.text("วันที่ ........ / ........ / ........", x, sigTop + 33, { width: sigW, align: "center", lineBreak: false });
      };
      sig(left, "ผู้ขอสั่งซื้อ", data.requesterName);
      if (data.approvedAtIso && data.approverName) {
        // Red rounded-rectangle stamp, slightly tilted, with the approver's name and the approval date (Bangkok time).
        const sx = right - sigW, cx = sx + sigW / 2, cy = sigTop - 16, w = 150, h = 50;
        const d = new Date(data.approvedAtIso);
        const dateTh = Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Bangkok", calendar: "buddhist" } as Intl.DateTimeFormatOptions);
        const RED = "#dc2626";
        doc.save();
        doc.rotate(-6, { origin: [cx, cy] });
        doc.roundedRect(cx - w / 2, cy - h / 2, w, h, 6).lineWidth(2).strokeColor(RED).stroke();
        doc.roundedRect(cx - w / 2 + 3, cy - h / 2 + 3, w - 6, h - 6, 4).lineWidth(0.6).strokeColor(RED).stroke();
        doc.font("th-b").fontSize(17).fillColor(RED).text("APPROVED", cx - w / 2, cy - h / 2 + 6, { width: w, align: "center", lineBreak: false, characterSpacing: 1.5 });
        doc.font("th").fontSize(8).fillColor(RED).text(`${data.approverName} · ${dateTh}`, cx - w / 2 + 6, cy + 8, { width: w - 12, align: "center", lineBreak: false, ellipsis: true });
        doc.restore();
        doc.moveTo(sx, sigTop + 16).lineTo(sx + sigW, sigTop + 16).lineWidth(0.8).strokeColor("#9ca3af").stroke();
        doc.font("th-b").fontSize(9.5).fillColor(INK).text(data.approverName, sx, sigTop + 22, { width: sigW, align: "center", lineBreak: false, ellipsis: true });
        doc.font("th").fontSize(8.5).fillColor(MUTED).text("ผู้อนุมัติ", sx, sigTop + 36, { width: sigW, align: "center", lineBreak: false });
      } else sig(right - sigW, "ผู้อนุมัติ", data.approverName);

      // ── Footer + page numbers on every page ──
      const range = doc.bufferedPageRange();
      for (let i = 0; i < range.count; i++) {
        doc.switchToPage(range.start + i);
        doc.page.margins.bottom = 0;   // writing below the bottom margin would otherwise open a new page
        const fy = doc.page.height - 36;
        doc.moveTo(left, fy - 8).lineTo(right, fy - 8).lineWidth(0.5).strokeColor(HAIR).stroke();
        doc.font("th").fontSize(8).fillColor(MUTED)
          .text(`${data.poNo ?? `PO-${data.orderId}`} · ${data.buyerName}`, left, fy, { width: contentW * 0.7, lineBreak: false, ellipsis: true })
          .text(`หน้า ${i + 1} / ${range.count}`, left + contentW * 0.7, fy, { width: contentW * 0.3, align: "right", lineBreak: false });
      }

      doc.end();
    } catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  });
}
