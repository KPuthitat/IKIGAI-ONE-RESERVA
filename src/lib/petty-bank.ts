import { getDb } from "./db";
import { createExpense, deleteExpense } from "./accounta-db";
import { round2 } from "./accounta";
import { PettyError, getFund } from "./petty-cash";
import { listRules } from "./account-sweep";
import { issueStandaloneRef, releaseRefOfExpense, voidRef } from "./transfer-refs";

// Petty cash through KBiz (owner 2027-01-02). The company keeps a float in the collection bank account instead of a cash box; every small payment is a transfer from
// that account with a PT transfer code in the memo. The paid expense is created when the form is saved and tied to the code (status "booked"), so the bank
// reconciliation matches the statement line carrying the code to it automatically. The cash box, its top-up requests and direct spending are switched off.

const bkkToday = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

/** The bank account the petty cash is paid from — the collection account of the daily sweep. Null = box mode (no sweep set up). */
export function kbizAccount(): { id: number; name: string } | null {
  const rule = listRules().find((r) => r.role === "collection");
  if (!rule) return null;
  const a = getDb().prepare("SELECT id, name FROM accounta_cash_accounts WHERE id = ? AND active = 1").get(rule.accountId) as { id: number; name: string } | undefined;
  return a ?? null;
}
export const kbizMode = (): boolean => kbizAccount() != null;

export type KbizPayment = {
  id: number; payDate: string; amount: number; description: string; vendorName: string | null; category: string | null; code: string; refStatus: string;
  paidByName: string | null; voided: boolean; voidReason: string | null; matched: boolean;
};
export function listKbizPayments(branchId: number, limit = 40): KbizPayment[] {
  return (getDb().prepare(`SELECT p.id, p.pay_date, p.amount, p.description, p.vendor_name, p.category, p.voided_at, p.void_reason, r.code, r.status, r.bank_line_id, u.display_name AS paid_by_name
      FROM petty_bank_payments p JOIN transfer_refs r ON r.id = p.ref_id LEFT JOIN users u ON u.id = p.paid_by WHERE p.branch_id = ? ORDER BY p.id DESC LIMIT ?`).all(branchId, limit) as Array<{
    id: number; pay_date: string; amount: number; description: string; vendor_name: string | null; category: string | null; voided_at: string | null; void_reason: string | null; code: string; status: string; bank_line_id: number | null; paid_by_name: string | null }>)
    .map((r) => ({ id: r.id, payDate: r.pay_date, amount: r.amount, description: r.description, vendorName: r.vendor_name, category: r.category, code: r.code, refStatus: r.status, paidByName: r.paid_by_name, voided: r.voided_at != null, voidReason: r.void_reason, matched: r.status === "cleared" }));
}

/** Records the payment and issues its PT code in one step: the paid expense (awaiting the receipt) is tied to the code. Returns the code to paste in KBiz. */
export function payViaKbiz(branchId: number, d: { amount: number; date: string; description: string; vendorName: string | null; category: string | null }, userId: number): string {
  const acc = kbizAccount();
  if (!acc) throw new PettyError("no_kbiz", "ยังไม่ได้ตั้งบัญชีรับเงินขายรายวัน (หน้าตัดยอดรายวัน)");
  const f = getFund(branchId);
  if (!f || !f.active) throw new PettyError("no_fund", "สาขานี้ยังไม่ได้ตั้งผู้ถือเงินสดย่อย");
  const amount = round2(d.amount);
  if (!(amount > 0) || !Number.isFinite(amount)) throw new PettyError("bad_amount", "จำนวนเงินไม่ถูกต้อง");
  if (!d.description.trim()) throw new PettyError("need_description", "ต้องระบุรายการที่จ่าย");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date) || d.date > bkkToday()) throw new PettyError("bad_date", "วันที่จ่ายไม่ถูกต้อง");
  if (f.itemCap > 0 && amount > f.itemCap) throw new PettyError("over_cap", `เกินเพดานต่อรายการ ${f.itemCap.toLocaleString("th-TH")} บาท`);
  const db = getDb();
  const company = db.prepare("SELECT company_id FROM branches WHERE id = ?").get(branchId) as { company_id: number | null } | undefined;
  return db.transaction(() => {
    const ref = issueStandaloneRef({ prefix: "PT", branchId, payee: d.vendorName?.trim() || d.description.trim().slice(0, 60), amount, note: d.description.trim(), userId });
    const expenseId = createExpense(userId, {
      branch_id: branchId, company_id: company?.company_id ?? null, bill_date: d.date, vendor_id: null,
      vendor_name: d.vendorName?.trim() || null, doc_type: null, category: d.category?.trim() || null,
      description: d.description.trim(), amount_total: amount, has_tax_invoice: false, vat_amount: 0, base_amount: amount,
      payment_status: "paid", payment_method: "transfer", paid_date: d.date, due_date: null,
      note: `จ่ายเงินสดย่อยผ่าน KBiz · รหัสโอน ${ref.code}`, awaiting_doc: true
    });
    db.prepare("UPDATE accounta_expenses SET cash_account_id = ? WHERE id = ?").run(acc.id, expenseId);
    db.prepare("UPDATE transfer_refs SET status = 'booked', expense_id = ? WHERE id = ? AND status = 'issued'").run(expenseId, ref.id);
    db.prepare("INSERT INTO petty_bank_payments (branch_id, account_id, pay_date, amount, description, vendor_name, category, expense_id, ref_id, paid_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(branchId, acc.id, d.date, amount, d.description.trim(), d.vendorName?.trim() || null, d.category?.trim() || null, expenseId, ref.id, userId);
    return ref.code;
  })();
}

/** Cancel a payment that was never transferred (or was keyed wrong): the expense is removed and the code voided. Not allowed once the statement line is matched. */
export function voidKbizPayment(branchId: number, id: number, reason: string, userId: number): void {
  const db = getDb();
  const p = db.prepare("SELECT p.id, p.expense_id, p.ref_id, p.voided_at, r.status FROM petty_bank_payments p JOIN transfer_refs r ON r.id = p.ref_id WHERE p.id = ? AND p.branch_id = ?").get(id, branchId) as
    { id: number; expense_id: number | null; ref_id: number; voided_at: string | null; status: string } | undefined;
  if (!p) throw new PettyError("not_found", "ไม่พบรายการ");
  if (p.voided_at) throw new PettyError("already_void", "รายการนี้ถูกยกเลิกแล้ว");
  if (p.status === "cleared") throw new PettyError("already_matched", "รายการนี้จับคู่กับสเตทเมนต์แล้ว ยกเลิกไม่ได้ ให้ถอนการจับคู่ก่อน");
  if (reason.trim().length < 5) throw new PettyError("need_reason", "ต้องระบุเหตุผลที่ยกเลิก (อย่างน้อย 5 ตัวอักษร)");
  db.transaction(() => {
    if (p.expense_id != null) { releaseRefOfExpense(p.expense_id); deleteExpense(p.expense_id); }
    voidRef(p.ref_id, reason.trim(), userId);
    db.prepare("UPDATE petty_bank_payments SET voided_at = datetime('now'), voided_by = ?, void_reason = ? WHERE id = ?").run(userId, reason.trim(), id);
  })();
}
