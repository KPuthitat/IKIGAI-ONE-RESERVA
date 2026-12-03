// Pure part of the vendor registration checklist (owner 2026-12-03) — no database access, safe for the browser bundle.

export const VAT_OPTIONS = { yes: "มี VAT (ราคาแยก/รวม VAT 7%)", no: "ไม่มี VAT" } as const;
export const PAY_METHODS = { cash: "เงินสด", transfer: "โอนเงิน", promptpay: "พร้อมเพย์/QR", cheque: "เช็ค", card: "บัตรเครดิต", cod: "เก็บเงินปลายทาง", other: "อื่นๆ" } as const;
export const INVOICE_TYPES = { tax_invoice: "ใบกำกับภาษีเต็มรูป", receipt: "ใบเสร็จรับเงิน", cash_bill: "บิลเงินสด", delivery_note: "ใบส่งของ / ใบแจ้งหนี้", none: "ไม่ออกบิล" } as const;
export const DAY_NAMES = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
export const DAY_SHORT = ["อา", "จ", "อ", "พ", "พฤ", "ศ", "ส"];
export type YesNo = "yes" | "no";
export type PayMethod = keyof typeof PAY_METHODS;
export type InvoiceType = keyof typeof INVOICE_TYPES;
export type RegStatus = "draft" | "pending" | "approved";

export type Checklist = {
  vat: YesNo | null;
  creditDays: number | null;            // 0 = no credit
  payMethods: PayMethod[];
  invoiceType: InvoiceType | null;
  billWithGoods: YesNo | null;
  docsOnline: YesNo | null;
  docsChannel: string;
  deliveryDays: number[];               // 0..6, 0 = Sunday
  leadDays: number | null;              // 0 = same day
};
export const EMPTY_CHECKLIST: Checklist = { vat: null, creditDays: null, payMethods: [], invoiceType: null, billWithGoods: null, docsOnline: null, docsChannel: "", deliveryDays: [], leadDays: null };

export type VendorRegistration = {
  id: number; name: string; taxId: string | null; category: string | null; contact: string | null; needsReview: boolean;
  checklist: Checklist; answered: number; status: RegStatus | null;
  regAt: string | null; regByName: string | null; approvedAt: string | null; approvedByName: string | null;
};
export const CHECKLIST_QUESTIONS = 8;

const isYesNo = (v: unknown): v is YesNo => v === "yes" || v === "no";
const csv = (v: string | null | undefined) => (v ? v.split(",").map((x) => x.trim()).filter(Boolean) : []);

/** Clean untrusted input into a valid checklist (unknown values become "not answered"). */
export function normalizeChecklist(i: Partial<Record<keyof Checklist, unknown>>): Checklist {
  const int = (v: unknown, max: number): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : null);
  return {
    vat: isYesNo(i.vat) ? i.vat : null,
    creditDays: int(i.creditDays, 365),
    payMethods: Array.isArray(i.payMethods) ? [...new Set(i.payMethods.filter((m): m is PayMethod => typeof m === "string" && m in PAY_METHODS))] : [],
    invoiceType: typeof i.invoiceType === "string" && i.invoiceType in INVOICE_TYPES ? (i.invoiceType as InvoiceType) : null,
    billWithGoods: isYesNo(i.billWithGoods) ? i.billWithGoods : null,
    docsOnline: isYesNo(i.docsOnline) ? i.docsOnline : null,
    docsChannel: typeof i.docsChannel === "string" ? i.docsChannel.trim().slice(0, 100) : "",
    deliveryDays: Array.isArray(i.deliveryDays) ? [...new Set(i.deliveryDays.filter((d): d is number => typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [],
    leadDays: int(i.leadDays, 90)
  };
}

/** How many of the eight questions are answered. "ส่งวันไหนบ้าง" needs at least one day. */
export function answeredCount(c: Checklist): number {
  return [c.vat != null, c.creditDays != null, c.payMethods.length > 0, c.invoiceType != null, c.billWithGoods != null, c.docsOnline != null, c.deliveryDays.length > 0, c.leadDays != null].filter(Boolean).length;
}

/** One line for pickers: "VAT · เครดิต 30 วัน · โอน · ส่ง จ,พ,ศ · ถึงใน 2 วัน". */
export function checklistSummary(c: Checklist): string {
  const parts: string[] = [];
  if (c.vat) parts.push(c.vat === "yes" ? "มี VAT" : "ไม่มี VAT");
  if (c.creditDays != null) parts.push(c.creditDays === 0 ? "ไม่มีเครดิต" : `เครดิต ${c.creditDays} วัน`);
  if (c.payMethods.length) parts.push(c.payMethods.map((m) => PAY_METHODS[m]).join("/"));
  if (c.invoiceType) parts.push(INVOICE_TYPES[c.invoiceType]);
  if (c.billWithGoods) parts.push(c.billWithGoods === "yes" ? "ส่งบิลพร้อมของ" : "ไม่ส่งบิลพร้อมของ");
  if (c.docsOnline) parts.push(c.docsOnline === "yes" ? `เอกสารออนไลน์${c.docsChannel ? ` (${c.docsChannel})` : ""}` : "เอกสารกระดาษ");
  if (c.deliveryDays.length) parts.push(`ส่งวัน ${c.deliveryDays.map((d) => DAY_SHORT[d]).join(", ")}`);
  if (c.leadDays != null) parts.push(c.leadDays === 0 ? "ถึงภายในวันเดียวกัน" : `ถึงใน ${c.leadDays} วัน`);
  return parts.join(" · ");
}
