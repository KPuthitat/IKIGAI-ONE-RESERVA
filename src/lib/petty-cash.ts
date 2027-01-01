import { getDb } from "./db";
import { createExpense, deleteExpense } from "./accounta-db";
import { round2 } from "./accounta";
import { refRequired } from "./transfer-refs";
import { kbizMode } from "./petty-bank";

// เงินสดย่อย — imprest system (owner 2026-12-24, stage 1). One fund per branch with one holder, a fixed
// วงเงิน and an optional per-item cap. Spending is logged with a "จ่ายแล้ว" stamp (who recorded it) and
// cannot be edited — only voided with a reason by an admin. Each spend also posts a paid expense to ACCOUNTA.

export class PettyError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

export type PettyFund = {
  id: number; branchId: number; holderUserId: number | null; holderName: string | null;
  limitAmount: number; itemCap: number; cashAccountId: number | null; active: boolean;
};
export type PettyEntry = {
  id: number; kind: "topup" | "spend"; entryDate: string; amount: number; description: string | null;
  vendorName: string | null; category: string | null; expenseId: number | null; paidByName: string | null;
  createdAt: string; voided: boolean; voidReason: string | null; voidedByName: string | null;
};

const nameOf = (prefix: string | null, name: string | null) => (name ? `${prefix ?? ""}${name}` : null);

export function getFund(branchId: number): PettyFund | null {
  const r = getDb().prepare(`
    SELECT f.id, f.branch_id AS branchId, f.holder_user_id AS holderUserId, f.limit_amount AS limitAmount, f.item_cap AS itemCap,
           f.cash_account_id AS cashAccountId, f.active, u.display_name AS hn, u.title_prefix AS hp
    FROM petty_cash_funds f LEFT JOIN users u ON u.id = f.holder_user_id WHERE f.branch_id = ?`).get(branchId) as
    { id: number; branchId: number; holderUserId: number | null; limitAmount: number; itemCap: number; cashAccountId: number | null; active: number; hn: string | null; hp: string | null } | undefined;
  if (!r) return null;
  return { id: r.id, branchId: r.branchId, holderUserId: r.holderUserId, holderName: nameOf(r.hp, r.hn), limitAmount: r.limitAmount, itemCap: r.itemCap, cashAccountId: r.cashAccountId, active: !!r.active };
}

/** Money the holder should have now: top-ups minus spends (voided rows ignored). */
export function fundBalance(fundId: number): number {
  const r = getDb().prepare(`SELECT COALESCE(SUM(CASE WHEN kind='topup' THEN amount ELSE -amount END),0) AS b
    FROM petty_cash_entries WHERE fund_id = ? AND voided_at IS NULL`).get(fundId) as { b: number };
  return round2(r.b);
}

export function listEntries(fundId: number, limit = 200): PettyEntry[] {
  const rows = getDb().prepare(`
    SELECT e.id, e.kind, e.entry_date AS entryDate, e.amount, e.description, e.vendor_name AS vendorName, e.category,
           e.expense_id AS expenseId, e.created_at AS createdAt, e.voided_at AS voidedAt, e.void_reason AS voidReason,
           pu.display_name AS pn, pu.title_prefix AS pp, vu.display_name AS vn, vu.title_prefix AS vp
    FROM petty_cash_entries e
    LEFT JOIN users pu ON pu.id = e.paid_by LEFT JOIN users vu ON vu.id = e.voided_by
    WHERE e.fund_id = ? ORDER BY e.entry_date DESC, e.id DESC LIMIT ?`).all(fundId, limit) as Array<{
      id: number; kind: "topup" | "spend"; entryDate: string; amount: number; description: string | null; vendorName: string | null;
      category: string | null; expenseId: number | null; createdAt: string; voidedAt: string | null; voidReason: string | null;
      pn: string | null; pp: string | null; vn: string | null; vp: string | null }>;
  return rows.map((r) => ({ id: r.id, kind: r.kind, entryDate: r.entryDate, amount: r.amount, description: r.description, vendorName: r.vendorName,
    category: r.category, expenseId: r.expenseId, paidByName: nameOf(r.pp, r.pn), createdAt: r.createdAt, voided: !!r.voidedAt,
    voidReason: r.voidReason, voidedByName: nameOf(r.vp, r.vn) }));
}

/** Keep the fund's cash account balance snapshot equal to the money that should be in the box. */
function syncCashAccount(fund: PettyFund): void {
  if (fund.cashAccountId == null) return;
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  getDb().prepare("UPDATE accounta_cash_accounts SET balance = ?, balance_as_of = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
    .run(fundBalance(fund.id), today, fund.cashAccountId);
}

/** Set up or change a branch's fund. The cash account "เงินสดย่อย" is created the first time. */
export function saveFund(branchId: number, d: { holderUserId: number | null; limitAmount: number; itemCap: number; active: boolean }, byUserId: number): PettyFund {
  const db = getDb();
  if (!(d.limitAmount >= 0) || !(d.itemCap >= 0)) throw new PettyError("bad_amount", "จำนวนเงินไม่ถูกต้อง");
  if (d.itemCap > d.limitAmount && d.limitAmount > 0) throw new PettyError("cap_over_limit", "เพดานต่อรายการต้องไม่เกินวงเงิน");
  if (d.holderUserId != null) {
    const u = db.prepare("SELECT 1 FROM users WHERE id = ? AND status NOT IN ('disabled','resigned','terminated')").get(d.holderUserId);
    if (!u) throw new PettyError("bad_holder", "ผู้ถือเงินไม่ถูกต้อง");
  }
  const existing = getFund(branchId);
  if (existing) {
    db.prepare("UPDATE petty_cash_funds SET holder_user_id = ?, limit_amount = ?, item_cap = ?, active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(d.holderUserId, d.limitAmount, d.itemCap, d.active ? 1 : 0, existing.id);
  } else {
    const acc = db.prepare(`INSERT INTO accounta_cash_accounts (branch_id, name, type, balance, use_income, use_expense, created_by)
      VALUES (?, 'เงินสดย่อย', 'cash', 0, 0, 1, ?)`).run(branchId, byUserId);
    db.prepare("INSERT INTO petty_cash_funds (branch_id, holder_user_id, limit_amount, item_cap, cash_account_id, active) VALUES (?,?,?,?,?,?)")
      .run(branchId, d.holderUserId, d.limitAmount, d.itemCap, Number(acc.lastInsertRowid), d.active ? 1 : 0);
  }
  return getFund(branchId)!;
}

function activeFund(branchId: number): PettyFund {
  const f = getFund(branchId);
  if (!f || !f.active) throw new PettyError("no_fund", "สาขานี้ยังไม่ได้ตั้งเงินสดย่อย");
  return f;
}

/** Add money to the box — only up to the วงเงิน (imprest: top back up to the limit, never above). */
export function topUp(branchId: number, d: { amount: number; date: string; note: string | null }, byUserId: number): number {
  // Owner 2027-01-02: while transfer codes are required the box is only filled through a top-up request (petty-topup.ts).
  if (kbizMode()) throw new PettyError("use_kbiz", "เงินสดย่อยจ่ายผ่าน KBiz ไม่มีกล่องเงินสดให้เติม");
  if (refRequired()) throw new PettyError("use_request", "เติมเงินสดย่อยต้องขอเติมเงินและใช้รหัสโอนก่อน");
  const f = activeFund(branchId);
  const amount = round2(d.amount);
  if (!(amount > 0)) throw new PettyError("bad_amount", "จำนวนเงินไม่ถูกต้อง");
  const room = round2(f.limitAmount - fundBalance(f.id));
  if (amount > room + 0.001) throw new PettyError("over_limit", `เติมเกินวงเงินไม่ได้ เติมได้อีกไม่เกิน ${room.toLocaleString("th-TH")} บาท`);
  const info = getDb().prepare("INSERT INTO petty_cash_entries (fund_id, kind, entry_date, amount, description, paid_by) VALUES (?, 'topup', ?, ?, ?, ?)")
    .run(f.id, d.date, amount, d.note?.trim() || "เติมเงินสดย่อย", byUserId);
  syncCashAccount(f);
  return Number(info.lastInsertRowid);
}

/** Pay out of the box: enforces balance and per-item cap, stamps who paid, and posts a paid expense. */
export function spend(branchId: number, d: { amount: number; date: string; description: string; vendorName: string | null; category: string | null }, byUserId: number): number {
  if (kbizMode()) throw new PettyError("use_kbiz", "เงินสดย่อยจ่ายผ่าน KBiz เท่านั้น ใช้ฟอร์มจ่ายผ่าน KBiz");
  const db = getDb();
  const f = activeFund(branchId);
  const amount = round2(d.amount);
  if (!(amount > 0)) throw new PettyError("bad_amount", "จำนวนเงินไม่ถูกต้อง");
  if (!d.description.trim()) throw new PettyError("need_description", "ต้องระบุรายการที่จ่าย");
  if (f.itemCap > 0 && amount > f.itemCap) throw new PettyError("over_cap", `เกินเพดานต่อรายการ ${f.itemCap.toLocaleString("th-TH")} บาท`);
  const bal = fundBalance(f.id);
  if (amount > bal + 0.001) throw new PettyError("over_balance", `เงินสดย่อยคงเหลือ ${bal.toLocaleString("th-TH")} บาท ไม่พอจ่าย`);
  const company = db.prepare("SELECT company_id FROM branches WHERE id = ?").get(branchId) as { company_id: number | null } | undefined;
  const acc = f.cashAccountId != null ? (db.prepare("SELECT name FROM accounta_cash_accounts WHERE id = ?").get(f.cashAccountId) as { name: string } | undefined) : undefined;
  const expenseId = createExpense(byUserId, {
    branch_id: branchId, company_id: company?.company_id ?? null, bill_date: d.date, vendor_id: null,
    vendor_name: d.vendorName?.trim() || null, doc_type: null, category: d.category?.trim() || null,
    description: d.description.trim(), amount_total: amount, has_tax_invoice: false, vat_amount: 0, base_amount: amount,
    payment_status: "paid", payment_method: acc?.name ?? "เงินสดย่อย", paid_date: d.date, due_date: null,
    note: "จ่ายจากเงินสดย่อย", awaiting_doc: true
  });
  const info = db.prepare(`INSERT INTO petty_cash_entries (fund_id, kind, entry_date, amount, description, vendor_name, category, expense_id, paid_by)
    VALUES (?, 'spend', ?, ?, ?, ?, ?, ?, ?)`).run(f.id, d.date, amount, d.description.trim(), d.vendorName?.trim() || null, d.category?.trim() || null, expenseId, byUserId);
  syncCashAccount(f);
  return Number(info.lastInsertRowid);
}

/** Cancel an entry (never edit): the linked expense is removed, the money returns to the box. Reason is required. */
export function voidEntry(branchId: number, entryId: number, reason: string, byUserId: number): void {
  const db = getDb();
  const f = getFund(branchId);
  if (!f) throw new PettyError("no_fund", "สาขานี้ยังไม่ได้ตั้งเงินสดย่อย");
  const e = db.prepare("SELECT id, kind, expense_id, voided_at FROM petty_cash_entries WHERE id = ? AND fund_id = ?").get(entryId, f.id) as
    { id: number; kind: string; expense_id: number | null; voided_at: string | null } | undefined;
  if (!e) throw new PettyError("not_found", "ไม่พบรายการ");
  if (e.voided_at) throw new PettyError("already_void", "รายการนี้ถูกยกเลิกแล้ว");
  if (reason.trim().length < 3) throw new PettyError("need_reason", "ต้องระบุเหตุผลที่ยกเลิก");
  db.transaction(() => {
    db.prepare("UPDATE petty_cash_entries SET voided_at = CURRENT_TIMESTAMP, voided_by = ?, void_reason = ? WHERE id = ?").run(byUserId, reason.trim(), e.id);
    if (e.expense_id != null) deleteExpense(e.expense_id);
  })();
  // a voided top-up must not leave the box negative
  if (fundBalance(f.id) < -0.001) {
    db.prepare("UPDATE petty_cash_entries SET voided_at = NULL, voided_by = NULL, void_reason = NULL WHERE id = ?").run(e.id);
    throw new PettyError("would_negative", "ยกเลิกไม่ได้ เพราะเงินสดย่อยจะติดลบ ให้ยกเลิกรายการจ่ายก่อน");
  }
  syncCashAccount(f);
}
