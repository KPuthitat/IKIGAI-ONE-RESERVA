// ทะเบียน vendor + Check list ก่อนทำงานด้วยกัน (owner 2026-12-03).
// Eight questions kept on the shared vendor master (inventa_suppliers — also read by INVENTA / ACCOUNTA / Memo / PR / PO):
//   1 มี VAT ไหม · 2 เครดิตไหม · 3 ชำระยังไง · 4 ออกบิลแบบไหน · 5 ส่งบิลพร้อมสินค้ามาไหม · 6 เอกสารออนไลน์ไหม · 7 ส่งวันไหนบ้าง · 8 ถึงในกี่วัน
// Purchasing staff (accounta.manage) fill it in; an admin approves. A vendor waiting for approval is usable meanwhile (nothing is blocked).

import { getDb } from "./db";

import {
  CHECKLIST_QUESTIONS, answeredCount, normalizeChecklist,
  type Checklist, type RegStatus, type VendorRegistration
} from "./vendor-checklist-shared";
export * from "./vendor-checklist-shared";

const csv = (v: string | null | undefined) => (v ? v.split(",").map((x) => x.trim()).filter(Boolean) : []);

type Row = {
  id: number; name: string; tax_id: string | null; category: string | null; contact: string | null; needs_review: number;
  v_vat: string | null; v_credit_days: number | null; v_pay_methods: string | null; v_invoice_type: string | null; v_bill_with_goods: string | null;
  v_docs_online: string | null; v_docs_channel: string | null; v_delivery_days: string | null; v_lead_days: number | null;
  reg_status: string | null; reg_at: string | null; reg_by_name: string | null; reg_approved_at: string | null; reg_approved_by_name: string | null;
};
const COLS = `s.id, s.name, s.tax_id, s.category, s.contact, COALESCE(s.needs_review, 0) AS needs_review, s.v_vat, s.v_credit_days, s.v_pay_methods, s.v_invoice_type,
  s.v_bill_with_goods, s.v_docs_online, s.v_docs_channel, s.v_delivery_days, s.v_lead_days, s.reg_status, s.reg_at,
  (SELECT display_name FROM users WHERE id = s.reg_by) AS reg_by_name, s.reg_approved_at, (SELECT display_name FROM users WHERE id = s.reg_approved_by) AS reg_approved_by_name`;

function toRegistration(r: Row): VendorRegistration {
  const checklist = normalizeChecklist({
    vat: r.v_vat, creditDays: r.v_credit_days, payMethods: csv(r.v_pay_methods), invoiceType: r.v_invoice_type, billWithGoods: r.v_bill_with_goods,
    docsOnline: r.v_docs_online, docsChannel: r.v_docs_channel ?? "", deliveryDays: csv(r.v_delivery_days).map(Number), leadDays: r.v_lead_days
  });
  const status: RegStatus | null = r.reg_status === "draft" || r.reg_status === "pending" || r.reg_status === "approved" ? r.reg_status : null;
  return { id: r.id, name: r.name, taxId: r.tax_id, category: r.category, contact: r.contact, needsReview: !!r.needs_review, checklist, answered: answeredCount(checklist), status,
    regAt: r.reg_at, regByName: r.reg_by_name, approvedAt: r.reg_approved_at, approvedByName: r.reg_approved_by_name };
}

export function listRegistrations(branchId: number): VendorRegistration[] {
  return (getDb().prepare(`SELECT ${COLS} FROM inventa_suppliers s WHERE s.active = 1 AND s.branch_id = ? ORDER BY s.name COLLATE NOCASE`).all(branchId) as Row[]).map(toRegistration);
}
export function getRegistration(vendorId: number, branchId: number): VendorRegistration | null {
  const r = getDb().prepare(`SELECT ${COLS} FROM inventa_suppliers s WHERE s.id = ? AND s.branch_id = ?`).get(vendorId, branchId) as Row | undefined;
  return r ? toRegistration(r) : null;
}

export class VendorRegError extends Error {
  constructor(public code: "not_found" | "name_required" | "duplicate_name" | "forbidden" | "not_complete" | "nothing_to_approve") { super(code); }
}
export const VENDOR_REG_ERROR_TH: Record<VendorRegError["code"], string> = {
  not_found: "ไม่พบ vendor", name_required: "กรุณาใส่ชื่อ vendor", duplicate_name: "มี vendor ชื่อนี้ในสาขาแล้ว", forbidden: "เฉพาะผู้ดูแลระบบที่อนุมัติได้",
  not_complete: "ตอบรายการตรวจสอบยังไม่ครบ 8 ข้อ จึงยังอนุมัติไม่ได้", nothing_to_approve: "รายการนี้ไม่ได้อยู่ในสถานะรออนุมัติ"
};

export type SaveInput = { vendorId?: number | null; name: string; taxId?: string | null; category?: string | null; contact?: string | null; checklist: Checklist };
/** Register a new vendor or update the checklist of an existing one. All eight answered → 'pending' (an approver saving it → 'approved'); fewer → 'draft'. */
export function saveRegistration(branchId: number, actor: { id: number; canApprove: boolean }, i: SaveInput): number {
  const db = getDb();
  const name = i.name.trim();
  if (!name) throw new VendorRegError("name_required");
  const c = normalizeChecklist(i.checklist as unknown as Partial<Record<keyof Checklist, unknown>>);
  const complete = answeredCount(c) === CHECKLIST_QUESTIONS;
  const status: RegStatus = !complete ? "draft" : actor.canApprove ? "approved" : "pending";
  const now = new Date().toISOString();
  const taxId = i.taxId?.trim() || null, category = i.category?.trim() || null, contact = i.contact?.trim() || null;
  let id = i.vendorId ?? null;
  db.transaction(() => {
    if (id != null) {
      const cur = db.prepare("SELECT id FROM inventa_suppliers WHERE id = ? AND branch_id = ?").get(id, branchId);
      if (!cur) throw new VendorRegError("not_found");
      if (db.prepare("SELECT 1 FROM inventa_suppliers WHERE branch_id = ? AND active = 1 AND id <> ? AND name = ? COLLATE NOCASE").get(branchId, id, name)) throw new VendorRegError("duplicate_name");
      db.prepare("UPDATE inventa_suppliers SET name = ?, tax_id = ?, category = ?, contact = ?, needs_review = 0 WHERE id = ?").run(name, taxId, category, contact, id);
    } else {
      if (db.prepare("SELECT 1 FROM inventa_suppliers WHERE branch_id = ? AND active = 1 AND name = ? COLLATE NOCASE").get(branchId, name)) throw new VendorRegError("duplicate_name");
      id = Number(db.prepare("INSERT INTO inventa_suppliers (branch_id, name, tax_id, category, contact, created_by, display_order, active, needs_review) VALUES (?, ?, ?, ?, ?, ?, 100, 1, 0)")
        .run(branchId, name, taxId, category, contact, actor.id).lastInsertRowid);
    }
    db.prepare(`UPDATE inventa_suppliers SET v_vat = ?, v_credit_days = ?, v_pay_methods = ?, v_invoice_type = ?, v_bill_with_goods = ?, v_docs_online = ?, v_docs_channel = ?,
        v_delivery_days = ?, v_lead_days = ?, reg_status = ?, reg_by = ?, reg_at = ?, reg_approved_by = ?, reg_approved_at = ? WHERE id = ?`)
      .run(c.vat, c.creditDays, c.payMethods.join(",") || null, c.invoiceType, c.billWithGoods, c.docsOnline, c.docsChannel || null, c.deliveryDays.join(",") || null, c.leadDays,
        status, actor.id, now, status === "approved" ? actor.id : null, status === "approved" ? now : null, id);
  })();
  return id as number;
}

/** An approver confirms a vendor whose eight answers are in. */
export function approveRegistration(vendorId: number, branchId: number, actor: { id: number; canApprove: boolean }): void {
  if (!actor.canApprove) throw new VendorRegError("forbidden");
  const r = getRegistration(vendorId, branchId);
  if (!r) throw new VendorRegError("not_found");
  if (r.answered < CHECKLIST_QUESTIONS) throw new VendorRegError("not_complete");
  if (r.status !== "pending") throw new VendorRegError("nothing_to_approve");
  getDb().prepare("UPDATE inventa_suppliers SET reg_status = 'approved', reg_approved_by = ?, reg_approved_at = ? WHERE id = ? AND branch_id = ?").run(actor.id, new Date().toISOString(), vendorId, branchId);
}

