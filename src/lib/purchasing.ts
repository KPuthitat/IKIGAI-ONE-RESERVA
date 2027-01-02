// งบประมาณ OPEX/CAPEX + ใบขอซื้อ (PR) → อนุมัติ → ใบสั่งซื้อ (PO) → รับของ → ผูกกับบิลใน ACCOUNTA (owner 2026-10-27).
//
//  • Budget: one amount per (year, branch, ACCOUNTA category). A category is CAPEX when it is the CapEx category,
//    otherwise OPEX. Budget vs. real spend vs. what is already committed by open PRs is shown side by side.
//  • A PR that would exceed the remaining budget is flagged and cannot be submitted without a reason.
//  • Requester = a branch admin (or super_admin); approver = a C-level user (or super_admin — never one's own PR,
//    except super_admin). PO / receiving / bill-linking are done by the branch's admins or an approver.
//  • Spend commitments: submitted / approved / ordered / received PRs count against the budget until their bills are
//    linked (closed) — from then on the ACCOUNTA bills are the actual spend, so nothing is counted twice.
import { isPayTerms, type PayTerms } from "./pay-terms";
import { getDb } from "./db";
import { RefError, bookRef, checkRefFor, issueRef, refRequired, refsOfPr, releaseRefOfExpense, voidRef, type TransferRef } from "./transfer-refs";
import { PR_SHARE_SQL, prCategoryParts, prCommitmentsOnDay } from "./purchase-quota";
import { setPoPayment } from "./purchase-po-doc";
import { addStockQty, onHandQty } from "./inventa-stock";
import { compareProblems } from "./quotes";
import { approvalState, autoCapacity, canApprove, capacitiesFor, departmentsOf, rolesFor, ruleForPr, type Position } from "./pr-authority";
import { CAPEX_CATEGORY_NAME } from "./accounta";
import { ledgerDashboard, COL_CODES, createExpense, createCashAccount, categoryAllowedFor } from "./accounta-db";
import { actualByKey, annualBudgetOfKey, getPlanPcts, hasExplicitPct, pctFor, planKeyOfCategory, planLines, salesBasis } from "./budget-plan";
import { delegatedBranchIds, activeDelegation } from "./pr-delegation";
import { materialQuotaFor } from "./material-budget";

export type Kind = "opex" | "capex";
export type PrStatus = "draft" | "submitted" | "approved" | "rejected" | "ordered" | "received" | "closed" | "cancelled";

export type PurchasingErrorCode =
  | "transfer_ref" | "po_paid_superadmin" | "cancel_reason_required" | "po_bank_matched"
  | "not_found" | "forbidden" | "bad_status" | "po_in_use" | "no_items" | "invalid_item" | "invalid_category" | "invalid_vendor" | "invalid_amount"
  | "over_budget_reason_required" | "memo_skip_reason_required" | "reject_note_required" | "own_request" | "not_authorised" | "over_limit" | "bad_capacity" | "invalid_department" | "bill_invalid" | "edit_note_required" | "edit_locked" | "raise_needs_approver" | "already_paid" | "pay_match_invalid" | "invalid_vat" | "invalid_terms" | "invalid_account" | "bill_taken" | "no_bills" | "invalid_branch" | "compare_required" | "receive_diff_reason_required" | "invoice_invalid" | "invoice_duplicate" | "already_imported" | "po_not_paid" | "receive_empty" | "lump_invalid";
export class PurchasingError extends Error { constructor(public code: PurchasingErrorCode, public detail?: string) { super(code); } }
export const PURCHASING_ERROR_TH: Record<PurchasingErrorCode, string> = {
  transfer_ref: "รหัสอ้างอิงโอนไม่ถูกต้อง",
  not_found: "ไม่พบรายการ",
  receive_diff_reason_required: "จำนวนที่รับหรือยอดตามใบกำกับไม่ตรงกับใบขอซื้อ ต้องเขียนเหตุผลก่อนบันทึก",
  invoice_invalid: "ข้อมูลใบกำกับภาษีไม่ถูกต้อง (ต้องมีเลขที่เอกสารถ้าเป็นใบกำกับภาษี วันที่ต้องเป็นวันที่มีอยู่จริง)",
  already_imported: "ใบสั่งซื้อนี้นำเข้า ACCOUNTA ไปแล้ว",
  already_paid: "ใบสั่งซื้อนี้บันทึกการชำระล่วงหน้าไว้ใน ACCOUNTA แล้ว ให้เลือกวิธีชำระแบบ ชำระล่วงหน้า",
  pay_match_invalid: "รายการ ACCOUNTA ที่เลือกจับคู่ไม่ได้ (ต้องเป็นรายการของสาขานี้ ชำระแล้วในวันที่ระบุ และยังไม่ผูกกับใบสั่งซื้อใด)",
  po_not_paid: "ใบสั่งซื้อนี้ยังไม่ได้บันทึกว่าชำระล่วงหน้า — บันทึกการชำระเงินที่ใบสั่งซื้อก่อน หรือเลือกวิธีชำระอื่น",
  invoice_duplicate: "มีบิลเลขที่นี้ของผู้ขายรายนี้ในบัญชีแล้ว (กันบันทึกซ้ำ)",
  invalid_account: "บัญชีที่เลือกไม่ถูกต้อง",
  invalid_terms: "เงื่อนไขการชำระเงินไม่ถูกต้อง (เครดิตต้องระบุ 1-365 วัน)",
  invalid_vat: "ยอด VAT ต้องไม่ติดลบ และไม่เกินยอดก่อน VAT",
  lump_invalid: "ใบขอซื้อแบบใส่ยอดรวมต้องเลือก/ระบุผู้ขาย ใส่ยอดเงินมากกว่า 0 และพิมพ์รายละเอียดอย่างน้อย 5 ตัวอักษร",
  receive_empty: "ยอดรวมที่รับเป็นศูนย์ — ถ้าไม่ได้รับของให้ยกเลิกใบขอซื้อแทน",
  forbidden: "ไม่มีสิทธิ์ทำรายการนี้",
  bad_status: "สถานะปัจจุบันทำรายการนี้ไม่ได้",
  po_in_use: "ยกเลิกใบสั่งซื้อไม่ได้ เพราะรับสินค้าหรือผูกบิลแล้ว",
  po_paid_superadmin: "ใบสั่งซื้อนี้โอนเงินหรือบันทึกการชำระแล้ว ต้องให้ super admin เป็นผู้ยกเลิกเท่านั้น",
  cancel_reason_required: "ระบุเหตุผลที่ยกเลิก (อย่างน้อย 5 ตัวอักษร)",
  po_bank_matched: "รายการโอนนี้จับคู่กับ statement ธนาคารแล้ว ต้องยกเลิกการจับคู่ที่หน้ากระทบยอดธนาคารก่อน",
  no_items: "ต้องมีรายการสินค้า/บริการอย่างน้อย 1 รายการ",
  invalid_item: "รายการสินค้าไม่ถูกต้อง (ต้องมีชื่อรายการ จำนวนมากกว่า 0 และราคาไม่ติดลบ)",
  invalid_category: "เลือกหมวดค่าใช้จ่ายไม่ถูกต้อง",
  invalid_vendor: "ผู้ขายไม่ถูกต้อง",
  invalid_amount: "จำนวนเงินไม่ถูกต้อง",
  memo_skip_reason_required: "ใบขอซื้อที่ไม่ผ่านบันทึกข้อความต้องระบุเหตุผลที่ข้ามบันทึกข้อความก่อนส่งอนุมัติ",
  over_budget_reason_required: "ยอดนี้เกินงบคงเหลือของหมวดหรือเกินโควตาวัตถุดิบประจำเดือน — ต้องใส่เหตุผลขอเกินงบก่อนส่งอนุมัติ",
  reject_note_required: "ต้องใส่เหตุผลที่ไม่อนุมัติ",
  invalid_department: "เลือกแผนกที่มีในผังองค์กรของสาขานี้",
  over_limit: "ยอดใบนี้เกินวงเงินอนุมัติของตำแหน่งท่าน — ต้องให้ตำแหน่งที่สูงกว่าอนุมัติ",
  bad_capacity: "ท่านไม่สามารถอนุมัติในฐานะนี้ได้กับใบนี้",
  own_request: "ไม่สามารถอนุมัติใบขอซื้อของตัวเองได้",
  not_authorised: "ท่านไม่อยู่ในผู้มีอำนาจอนุมัติใบขอซื้อนี้ (ตามบัญชีที่จ่ายและยอดเงิน)",
  edit_locked: "แก้ไขไม่ได้แล้ว",
  raise_needs_approver: "ยอดที่เพิ่มขึ้นหลังอนุมัติแล้ว ต้องให้ผู้ที่มีอำนาจอนุมัติยอดใหม่เป็นผู้แก้ไข",
  edit_note_required: "กรุณาระบุเหตุผลที่แก้ไข (อย่างน้อย 5 ตัวอักษร)",
  bill_invalid: "บิลนี้ผูกไม่ได้ (ต้องเป็นบิลที่ลงบัญชีแล้วของสาขาเดียวกัน)",
  bill_taken: "บิลนี้ผูกกับใบสั่งซื้ออื่นแล้ว",
  no_bills: "ยังไม่ได้ผูกบิล",
  invalid_branch: "สาขาไม่ถูกต้อง",
  compare_required: "ต้องเทียบใบเสนอราคาก่อนส่ง"
};

export type Viewer = {
  userId: number; role: "staff" | "admin" | "super_admin"; adminBranchIds: number[]; isCLevel: boolean;
  /** Branches this person may key PRs for TODAY because a supervisor acknowledged it (owner 2026-12-05). */
  delegatedBranchIds?: number[];
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10000) / 10000;
const nowSql = () => new Date().toISOString().slice(0, 19).replace("T", " ");
export const kindOfCategory = (category: string): Kind => (category === CAPEX_CATEGORY_NAME ? "capex" : "opex");
/** PR statuses whose value is still only a promise (the ACCOUNTA bill does not exist yet or is not linked). */
const COMMITTED: PrStatus[] = ["submitted", "approved", "ordered", "received"];

export function viewerOf(user: { id: number; role: Viewer["role"]; adminBranchIds: number[] }): Viewer {
  const c = getDb().prepare("SELECT COALESCE(is_c_level, 0) AS c FROM users WHERE id = ?").get(user.id) as { c: number } | undefined;
  return { userId: user.id, role: user.role, adminBranchIds: user.adminBranchIds, isCLevel: c?.c === 1, delegatedBranchIds: delegatedBranchIds(user.id) };
}
export const isApprover = (v: Viewer) => v.role === "super_admin" || v.isCLevel;
export const canActOnBranch = (v: Viewer, branchId: number) => isApprover(v) || (v.role === "admin" && v.adminBranchIds.includes(branchId));
/** May key / edit / submit PRs for the branch: an admin of it, or a staff member holding today's supervisor acknowledgement. Nothing else
 *  (PO, receiving, bills, approving) is opened by a delegation. */
export const canKeyPr = (v: Viewer, branchId: number) => canActOnBranch(v, branchId) || (v.delegatedBranchIds ?? []).includes(branchId);

// ── budget ───────────────────────────────────────────────────────────────

export type BudgetUsage = { branchId: number; category: string; kind: Kind; budget: number; actual: number; committed: number; remaining: number; /** true = the budget is computed from the plan percent × sales (see lib/budget-plan.ts), not typed */ derived?: boolean;
  /** "month" = the budget is this month's (COG / COL: forecast sales × goal % − month to date); default is the whole year. */ scope?: "year" | "month"; ym?: string;
  /** How a month's budget was worked out (shown on the PR). */ calc?: { forecast: number; forecastSource: string; pct: number; mtd: number } };

/** A branch may not put NEW documents under a category it hides or another branch owns (owner 2026-12-19). */
function categoryOkForBranch(category: string, branchId: number): boolean {
  return categoryAllowedFor(branchId, category);
}
function categoryExists(category: string): boolean {
  return !!getDb().prepare("SELECT 1 FROM accounta_categories WHERE name = ? AND active = 1").get(category);
}

/** Set (amount > 0) or clear (amount 0) the budget of one category for a branch and year. Approvers only. */
export function setBudget(args: { year: number; branchId: number; category: string; amount: number; note?: string; viewer: Viewer }): void {
  if (!isApprover(args.viewer)) throw new PurchasingError("forbidden");
  if (!Number.isFinite(args.amount) || args.amount < 0) throw new PurchasingError("invalid_amount");
  if (!categoryExists(args.category)) throw new PurchasingError("invalid_category");
  const db = getDb();
  if (!db.prepare("SELECT 1 FROM branches WHERE id = ?").get(args.branchId)) throw new PurchasingError("invalid_branch");
  if (args.amount === 0) { db.prepare("DELETE FROM budget_lines WHERE year = ? AND branch_id = ? AND category = ?").run(args.year, args.branchId, args.category); return; }
  db.prepare(`INSERT INTO budget_lines (year, branch_id, kind, category, amount, note, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
              ON CONFLICT(year, branch_id, category) DO UPDATE SET amount = excluded.amount, note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(args.year, args.branchId, kindOfCategory(args.category), args.category, round2(args.amount), args.note?.trim() || null, args.viewer.userId);
}

/** Budget, real spend (confirmed ACCOUNTA bills) and open commitments, for every (branch, category) that has any of them. */
export function usageTable(year: number, branchIds: number[]): BudgetUsage[] {
  if (branchIds.length === 0) return [];
  const db = getDb();
  const q = branchIds.map(() => "?").join(",");
  const map = new Map<string, BudgetUsage>();
  const slot = (branchId: number, category: string) => {
    const k = `${branchId}|${category}`;
    let u = map.get(k);
    if (!u) { u = { branchId, category, kind: kindOfCategory(category), budget: 0, actual: 0, committed: 0, remaining: 0 }; map.set(k, u); }
    return u;
  };
  for (const r of db.prepare(`SELECT branch_id AS b, category AS c, amount AS a FROM budget_lines WHERE year = ? AND branch_id IN (${q})`).all(year, ...branchIds) as Array<{ b: number; c: string; a: number }>) slot(r.b, r.c).budget = r.a;
  for (const r of db.prepare(`SELECT branch_id AS b, category AS c, SUM(amount_total) AS a FROM accounta_expenses
                               WHERE branch_id IN (${q}) AND substr(bill_date, 1, 4) = ? AND review_status = 'confirmed' AND category IS NOT NULL AND category != ''
                               GROUP BY branch_id, category`).all(...branchIds, String(year)) as Array<{ b: number; c: string; a: number }>) slot(r.b, r.c).actual = round2(r.a);
  // by the LINES' categories, not the PR header (owner 2026-12-19): a PR can mix COG and office supplies
  for (const r of db.prepare(`SELECT branch_id AS b, category AS c, SUM(share) AS a FROM (${PR_SHARE_SQL})
                               WHERE branch_id IN (${q}) AND status IN (${COMMITTED.map(() => "?").join(",")}) AND substr(COALESCE(needed_date, created_at), 1, 4) = ?
                               GROUP BY branch_id, category`).all(...branchIds, ...COMMITTED, String(year)) as Array<{ b: number; c: string; a: number }>) slot(r.b, r.c).committed = round2(r.a);
  // The plan percent drives the budget of COG, COL and every line given a percent of its own (owner 2026-12-09): budget = Σ of the
  // 12 months' percent × sales. The three payroll categories are one line, "ค่าแรง (COL)".
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const cats = db.prepare("SELECT code, name FROM accounta_categories WHERE active = 1").all() as Array<{ code: string | null; name: string }>;
  for (const b of branchIds) {
    const colNames = cats.filter((c) => c.code && COL_CODES.has(c.code)).map((c) => c.name);
    const colRows = colNames.map((n) => map.get(`${b}|${n}`)).filter((u): u is BudgetUsage => !!u);
    const colBudget = annualBudgetOfKey(b, year, "COL", today);
    if (colBudget != null && colNames.length) {
      const merged: BudgetUsage = { branchId: b, category: "ค่าแรง (COL)", kind: "opex", budget: colBudget, actual: round2(colRows.reduce((s, u) => s + u.actual, 0)), committed: round2(colRows.reduce((s, u) => s + u.committed, 0)), remaining: 0, derived: true };
      for (const n of colNames) map.delete(`${b}|${n}`);
      map.set(`${b}|${merged.category}`, merged);
    }
    for (const l of planLines()) {
      if (l.kind === "col") continue;
      if (l.kind === "other" && !hasExplicitPct(b, year, l.key)) continue;
      const budget = annualBudgetOfKey(b, year, l.key, today);
      if (budget == null) continue;
      const cat = cats.find((c) => planKeyOfCategory(c) === l.key);
      if (!cat) continue;
      const u = slot(b, cat.name); u.budget = budget; u.derived = true;
    }
  }
  const out = [...map.values()];
  for (const u of out) u.remaining = round2(u.budget - u.actual - u.committed);
  return out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "opex" ? -1 : 1) || a.branchId - b.branchId || a.category.localeCompare(b.category, "th"));
}

/** The text a PR opened without a Memo starts with (owner 2026-12-08: prepared so nobody types it each time); an executive can change it in purchasing_settings 'memo_skip_default'. */
export const DEFAULT_MEMO_SKIP_REASON = "สั่งซื้อวัตถุดิบ/ของใช้ประจำตามโควตา และอยู่ในอำนาจอนุมัติของใบขอซื้อจึงไม่จัดทำบันทึกข้อความ";
export function memoSkipDefault(): string {
  const v = (getDb().prepare("SELECT value FROM purchasing_settings WHERE key = 'memo_skip_default'").get() as { value: string } | undefined)?.value?.trim();
  return v || DEFAULT_MEMO_SKIP_REASON;
}

/**
 * The MONTH's budget left for a PR in the two lines the owner steers by day (owner 2026-12-10):
 *   COG / COL budget = forecast sales of the month × the goal % − the month's spend so far (MTD)
 *   forecast sales   = MTD income ÷ MTD selling days × the month's selling days (a past month: the real sales; a future month: the target)
 * Open PRs (approved, not billed yet) of that month are held against it as well. Returns null for any other category, or when no goal % / no sales base exists.
 */
export function monthlyUsageOf(branchId: number, category: string, ym: string): BudgetUsage | null {
  const db = getDb();
  const cat = db.prepare("SELECT code, name FROM accounta_categories WHERE name = ?").get(category) as { code: string | null; name: string } | undefined;
  const key = cat ? planKeyOfCategory(cat) : null;
  if (key !== "COG" && key !== "COL") return null;
  const year = Number(ym.slice(0, 4));
  const pct = pctFor(getPlanPcts(branchId, year), planLines(), ym, key).pct;
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const basis = salesBasis(branchId, ym, today);
  if (pct == null || !(basis.basis > 0)) return null;
  const budget = round2((pct / 100) * basis.basis);
  const mtd = round2(actualByKey(branchId, ym, today)[key] ?? 0);   // month to date: through today, not the whole month
  // PRs of the month in the same plan line (COL = the three payroll categories)
  const names = (db.prepare("SELECT code, name FROM accounta_categories WHERE active = 1").all() as Array<{ code: string | null; name: string }>).filter((c) => planKeyOfCategory(c) === key).map((c) => c.name);
  const committed = names.length ? round2((db.prepare(`SELECT COALESCE(SUM(share), 0) AS a FROM (${PR_SHARE_SQL}) WHERE branch_id = ? AND category IN (${names.map(() => "?").join(",")}) AND status IN (${COMMITTED.map(() => "?").join(",")}) AND substr(COALESCE(needed_date, created_at), 1, 7) = ?`).get(branchId, ...names, ...COMMITTED, ym) as { a: number }).a) : 0;
  return { branchId, category, kind: "opex", budget, actual: mtd, committed, remaining: round2(budget - mtd - committed), derived: true, scope: "month", ym, calc: { forecast: basis.basis, forecastSource: basis.source, pct, mtd } };
}

export function usageOf(year: number, branchId: number, category: string): BudgetUsage {
  return usageTable(year, [branchId]).find((u) => u.category === category)
    ?? { branchId, category, kind: kindOfCategory(category), budget: 0, actual: 0, committed: 0, remaining: 0 };
}

// ── purchase requests ────────────────────────────────────────────────────

export type PrItemInput = { description: string; qty: number; unit?: string; unit_price: number; inventa_item_id?: number | null; category?: string | null };
export type PrInput = {
  branchId: number; category: string; title: string; reason?: string; neededDate?: string | null;
  vendorId?: number | null; vendorName?: string; vatRate?: number; vatAmount?: number | null; payTerms?: PayTerms | null; creditDays?: number | null; overBudgetReason?: string; payAccountId?: number | null; items: PrItemInput[];
  /** Why no Memo (owner 2026-12-08). Needed to submit a PR that is not opened from a memo. */
  memoSkipReason?: string;
  /** The department on the branch's org chart this PR is for (empty = not specified). */
  department?: string;
  /** Lump-sum mode (owner 2026-12-11): no itemised lines — one amount (before VAT) and a typed description. Needs a vendor. */
  lumpSum?: { amount: number; note: string } | null;
};
export type PrRow = {
  id: number; prNo: string; branchId: number; branchName: string; kind: Kind; category: string; title: string; reason: string; neededDate: string | null;
  status: PrStatus; vendorId: number | null; vendorName: string; vatRate: number; subtotal: number; vatAmount: number; total: number;
  overBudget: boolean; overCeiling?: boolean; overBudgetReason: string; requestedBy: number; requestedByName: string; submittedAt: string | null;
  decidedBy: number | null; decidedByName: string | null; decidedAt: string | null; decisionNote: string; createdAt: string; poNo: string | null;
  payAccountId: number | null; payAccountName: string | null; memoId: number | null;
  delegatedFor: number | null; delegatedForName: string | null; memoSkipReason: string; lineSentAt: string | null; department: string; lumpSum: boolean; lumpNote: string; payTerms: PayTerms | null; creditDays: number | null;
};
type PrDb = {
  id: number; pr_no: string; branch_id: number; branch_name: string; kind: Kind; category: string; title: string; reason: string; needed_date: string | null;
  status: PrStatus; vendor_id: number | null; vendor_name: string; vat_rate: number; subtotal: number; vat_amount: number; total: number;
  over_budget: number; over_ceiling?: number; over_budget_reason: string; requested_by: number; requested_by_name: string; submitted_at: string | null;
  decided_by: number | null; decided_by_name: string | null; decided_at: string | null; decision_note: string; created_at: string; po_no: string | null;
  pay_account_id: number | null; pay_account_name: string | null; memo_id: number | null;
  delegated_for: number | null; delegated_for_name: string | null; memo_skip_reason: string | null; line_sent_at: string | null; department: string | null; lump_sum: number | null; lump_note: string | null; pay_terms: string | null; credit_days: number | null;
};
const PR_SELECT = `SELECT p.*, b.name AS branch_name, ru.display_name AS requested_by_name, du.display_name AS decided_by_name, po.po_no AS po_no, TRIM(COALESCE(NULLIF(TRIM(COALESCE(ca.bank_name,'') || ' ' || COALESCE(ca.account_type,'') || CASE WHEN length(REPLACE(COALESCE(ca.account_no,''),'-','')) >= 4 THEN ' ····' || substr(REPLACE(ca.account_no,'-',''), -4) ELSE '' END), '') || ' · ', '') || ca.name) AS pay_account_name, dfu.display_name AS delegated_for_name
  FROM purchase_requests p JOIN branches b ON b.id = p.branch_id JOIN users ru ON ru.id = p.requested_by
  LEFT JOIN users du ON du.id = p.decided_by LEFT JOIN purchase_orders po ON po.pr_id = p.id LEFT JOIN accounta_cash_accounts ca ON ca.id = p.pay_account_id
  LEFT JOIN users dfu ON dfu.id = p.delegated_for`;
const toRow = (r: PrDb): PrRow => ({
  id: r.id, prNo: r.pr_no, branchId: r.branch_id, branchName: r.branch_name, kind: r.kind, category: r.category, title: r.title, reason: r.reason, neededDate: r.needed_date,
  status: r.status, vendorId: r.vendor_id, vendorName: r.vendor_name, vatRate: r.vat_rate, subtotal: r.subtotal, vatAmount: r.vat_amount, total: r.total,
  overBudget: r.over_budget === 1, overCeiling: r.over_ceiling === 1, overBudgetReason: r.over_budget_reason, requestedBy: r.requested_by, requestedByName: r.requested_by_name, submittedAt: r.submitted_at,
  decidedBy: r.decided_by, decidedByName: r.decided_by_name, decidedAt: r.decided_at, decisionNote: r.decision_note, createdAt: r.created_at, poNo: r.po_no,
  payAccountId: r.pay_account_id, payAccountName: r.pay_account_name, memoId: r.memo_id,
  delegatedFor: r.delegated_for, delegatedForName: r.delegated_for_name, memoSkipReason: r.memo_skip_reason ?? "", lineSentAt: r.line_sent_at ?? null, department: r.department ?? "", lumpSum: r.lump_sum === 1, lumpNote: r.lump_note ?? "", payTerms: isPayTerms(r.pay_terms) ? r.pay_terms : null, creditDays: r.credit_days
});

export function getPr(id: number): PrRow | null {
  const r = getDb().prepare(`${PR_SELECT} WHERE p.id = ?`).get(id) as PrDb | undefined;
  return r ? toRow(r) : null;
}
function load(id: number): PrRow { const p = getPr(id); if (!p) throw new PurchasingError("not_found"); return p; }

export function listPrs(args: { branchIds: number[]; year?: number; status?: PrStatus[] }): PrRow[] {
  if (args.branchIds.length === 0) return [];
  const where = [`p.branch_id IN (${args.branchIds.map(() => "?").join(",")})`]; const vals: Array<string | number> = [...args.branchIds];
  if (args.year) { where.push("substr(COALESCE(p.needed_date, p.created_at), 1, 4) = ?"); vals.push(String(args.year)); }
  if (args.status?.length) { where.push(`p.status IN (${args.status.map(() => "?").join(",")})`); vals.push(...args.status); }
  return (getDb().prepare(`${PR_SELECT} WHERE ${where.join(" AND ")} ORDER BY p.id DESC`).all(...vals) as PrDb[]).map(toRow);
}

function cleanItems(items: PrItemInput[]): Array<{ description: string; qty: number; unit: string; unit_price: number; amount: number; inventa_item_id: number | null; category: string | null }> {
  if (!Array.isArray(items) || items.length === 0) throw new PurchasingError("no_items");
  return items.map((i) => {
    const description = (i.description ?? "").trim(), qty = Number(i.qty), price = Number(i.unit_price);
    if (!description || description.length > 200 || !(qty > 0) || !Number.isFinite(price) || price < 0) throw new PurchasingError("invalid_item");
    const itemId = i.inventa_item_id != null && Number.isInteger(Number(i.inventa_item_id)) && Number(i.inventa_item_id) > 0 ? Number(i.inventa_item_id) : null;
    // the line's ACCOUNTA category: what was chosen, else the stock item's own, else none (= the PR's category)
    let category = (i.category ?? "").trim() || null;
    if (!category && itemId) category = ((getDb().prepare("SELECT accounta_category AS c FROM inventa_items WHERE id = ?").get(itemId) as { c: string | null } | undefined)?.c ?? "").trim() || null;
    if (category && !categoryExists(category)) throw new PurchasingError("invalid_category");
    return { description, qty, unit: (i.unit ?? "").trim().slice(0, 20), unit_price: round2(price), amount: round2(qty * price), inventa_item_id: itemId, category };
  });
}

/** Next document number. A branch with a doc_code (NAMA, HYPO) numbers by the day, with no dashes after the code: PR-NAMA-270102001 = the 1st PR of the branch on 2 Jan 2027 (Bangkok date).
 *  A branch without a code keeps the company-wide PR-2027-0001. */
function nextNo(prefix: "PR" | "PO", table: "purchase_requests" | "purchase_orders", col: "pr_no" | "po_no", branchId: number): string {
  const raw = (getDb().prepare("SELECT doc_code FROM branches WHERE id = ?").get(branchId) as { doc_code: string | null } | undefined)?.doc_code?.trim().toUpperCase() ?? "";
  const code = /^[A-Z0-9]{2,6}$/.test(raw) ? raw : "";
  if (code) {
    const day = new Date(Date.now() + 7 * 3600_000).toISOString().slice(2, 10).replace(/-/g, "");   // YYMMDD
    const head = `${prefix}-${code}-${day}`;
    const rows = getDb().prepare(`SELECT ${col} AS n FROM ${table} WHERE ${col} LIKE ? AND length(${col}) = ?`).all(`${head}%`, head.length + 3) as Array<{ n: string }>;
    const last = rows.reduce((m, r) => Math.max(m, Number(r.n.slice(head.length)) || 0), 0);
    return `${head}${String(last + 1).padStart(3, "0")}`;
  }
  const year = new Date().getFullYear();
  const head = `${prefix}-${year}-`;
  const last = (getDb().prepare(`SELECT ${col} AS n FROM ${table} WHERE ${col} LIKE ? ORDER BY ${col} DESC LIMIT 1`).get(`${head}%`) as { n: string } | undefined)?.n;
  return `${head}${String((last ? Number(last.split("-").pop()) : 0) + 1).padStart(4, "0")}`;
}

/** The material (GD) category — the only one a delegated staff member may key (the quota it is deducted from). */
export function materialCategoryName(): string | null {
  return (getDb().prepare("SELECT name FROM accounta_categories WHERE code = 'GD'").get() as { name: string } | undefined)?.name ?? null;
}

function prepare(input: PrInput, viewer: Viewer, asApprover = false) {
  if (!asApprover && !canKeyPr(viewer, input.branchId)) throw new PurchasingError("forbidden");
  // A delegation opens only the material category; an admin of the branch keeps every category.
  if (!asApprover && !canActOnBranch(viewer, input.branchId) && input.category !== materialCategoryName()) throw new PurchasingError("forbidden");
  const db = getDb();
  if (!db.prepare("SELECT 1 FROM branches WHERE id = ?").get(input.branchId)) throw new PurchasingError("invalid_branch");
  if (!categoryExists(input.category) || !categoryOkForBranch(input.category, input.branchId)) throw new PurchasingError("invalid_category");
  const title = (input.title ?? "").trim();
  if (!title || title.length > 200) throw new PurchasingError("invalid_item");
  const lump = input.lumpSum ?? null;
  // Lump-sum mode: one synthetic line carries the amount; the typed description is kept in lump_note.
  const lumpNote = (lump?.note ?? "").trim().slice(0, 1000);
  if (lump && (!(Number(lump.amount) > 0) || !Number.isFinite(Number(lump.amount)) || Number(lump.amount) > 100_000_000 || lumpNote.length < 5)) throw new PurchasingError("lump_invalid");
  const items = lump
    ? cleanItems([{ description: title.slice(0, 200), qty: 1, unit: "ยอดรวม", unit_price: Number(lump.amount) }])
    : cleanItems(input.items);
  const subtotal = round2(items.reduce((s, i) => s + i.amount, 0));
  // VAT is a typed amount (owner 2026-12-12: some lines of one bill carry VAT and some do not); the old 7% choice still works and just fills the amount.
  const typed = input.vatAmount != null && Number.isFinite(Number(input.vatAmount)) ? round2(Number(input.vatAmount)) : null;
  if (typed != null && (typed < 0 || typed > subtotal)) throw new PurchasingError("invalid_vat");
  const vatAmount = typed ?? round2(subtotal * (input.vatRate === 7 ? 7 : 0) / 100);
  const vatRate = vatAmount > 0 ? 7 : 0;   // legacy flag: "this request carries VAT"
  let vendorName = (input.vendorName ?? "").trim();
  let vendorId: number | null = input.vendorId ?? null;
  if (vendorId != null) {
    const v = db.prepare("SELECT name FROM inventa_suppliers WHERE id = ? AND branch_id = ?").get(vendorId, input.branchId) as { name: string } | undefined;
    if (!v) throw new PurchasingError("invalid_vendor");
    vendorName = v.name;
  }
  if (lump && !vendorId && !vendorName) throw new PurchasingError("lump_invalid");
  return { items, vatRate, subtotal, vatAmount, total: round2(subtotal + vatAmount), title, vendorId, vendorName, lumpSum: lump ? 1 : 0, lumpNote: lump ? lumpNote : "" };
}

function writeItems(prId: number, items: ReturnType<typeof cleanItems>): void {
  const db = getDb();
  db.prepare("DELETE FROM purchase_request_items WHERE pr_id = ?").run(prId);
  const ins = db.prepare("INSERT INTO purchase_request_items (pr_id, line_no, description, qty, unit, unit_price, amount, inventa_item_id, category) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  items.forEach((i, n) => ins.run(prId, n + 1, i.description, i.qty, i.unit, i.unit_price, i.amount, i.inventa_item_id, i.category));
}

/** A PR may name the bank account it is paid from; an unknown / non-bank account is refused. */
function accountOrNull(id: number | null | undefined): number | null {
  if (id == null) return null;
  if (!getDb().prepare("SELECT 1 FROM accounta_cash_accounts WHERE id = ? AND type = 'bank' AND active = 1").get(id)) throw new PurchasingError("invalid_item");
  return id;
}

/** A PR's department must be one on its branch's org chart (or empty). */
function departmentOf(branchId: number, d: string | undefined, requesterId: number | null = null): string {
  const v = (d ?? "").trim();
  if (!v) {   // not chosen: the requester's own department on the org chart (when there is one)
    const own = requesterId == null ? undefined : getDb().prepare("SELECT TRIM(department) AS d FROM org_chart_nodes WHERE branch_id = ? AND user_id = ? AND department IS NOT NULL AND TRIM(department) != '' ORDER BY id LIMIT 1").get(branchId, requesterId) as { d: string } | undefined;
    return own?.d ?? "";
  }
  if (!departmentsOf(branchId).includes(v)) throw new PurchasingError("invalid_department");
  return v;
}

/**
 * The budget boxes of a branch for the approver (owner 2026-12-12): every ACCOUNTA category with what is left — COG / COL by the month (forecast × goal % − spent − open PRs),
 * every other category by its yearly budget. The approver picks the box a request is charged to and sees what is left in it.
 */
export function budgetBoxes(branchId: number, ym: string): Array<{ category: string; kind: Kind; budget: number; remaining: number; scope: "month" | "year"; hasBudget: boolean }> {
  const year = Number(ym.slice(0, 4));
  const yearly = new Map(usageTable(year, [branchId]).filter((u) => u.branchId === branchId).map((u) => [u.category, u]));
  const names = (getDb().prepare("SELECT name FROM accounta_categories WHERE active = 1 ORDER BY sort_order, name COLLATE NOCASE").all() as Array<{ name: string }>).map((r) => r.name);
  return names.map((category) => {
    const m = monthlyUsageOf(branchId, category, ym);
    const u = m ?? yearly.get(category) ?? { budget: 0, remaining: 0 };
    return { category, kind: kindOfCategory(category), budget: u.budget, remaining: u.remaining, scope: m ? "month" as const : "year" as const, hasBudget: u.budget > 0 };
  });
}

/**
 * The approver fixes what the requester may have keyed wrongly (owner 2026-12-12): the paying account and the budget box (category) the request is charged to.
 * Only while the request waits for approval, and only by someone who may decide it. Recomputes the over-budget flag against the chosen box.
 */
export function assignPr(id: number, input: { category?: string | null; payAccountId?: number | null }, viewer: Viewer): PrRow {
  const cur = load(id);
  if (cur.status !== "submitted") throw new PurchasingError("bad_status");
  const { rule } = ruleForPr(cur);
  if (!isApprover(viewer) && !canApprove(viewer.userId, cur.payAccountId, rule, cur.branchId, null, cur.department || null)) throw new PurchasingError("forbidden");
  const db = getDb();
  const category = input.category != null && input.category.trim() ? input.category.trim() : cur.category;
  if (!categoryExists(category)) throw new PurchasingError("invalid_category");
  let account = cur.payAccountId;
  if (input.payAccountId !== undefined) {
    account = accountOrNull(input.payAccountId);
    if (input.payAccountId != null && account == null) throw new PurchasingError("invalid_account");
  }
  db.prepare("UPDATE purchase_requests SET category = ?, kind = ?, pay_account_id = ?, updated_at = datetime('now') WHERE id = ?").run(category, kindOfCategory(category), account, id);
  const fresh = load(id);
  { const bi = budgetImpact(fresh); db.prepare("UPDATE purchase_requests SET over_budget = ?, over_ceiling = ? WHERE id = ?").run(bi.over ? 1 : 0, bi.overCeiling ? 1 : 0, id); }
  return load(id);
}

/** An executive adds a paying (bank) account right where they approve. Company-wide so every branch can use it. */
export function addPayAccount(input: { name: string; nickname?: string; bankName?: string; accountNo?: string; accountType?: string }, viewer: Viewer): number {
  if (!isApprover(viewer)) throw new PurchasingError("forbidden");
  const name = (input.name ?? "").trim().slice(0, 80);
  if (!name) throw new PurchasingError("invalid_account");
  const id = createCashAccount({ branchId: null, name, type: "bank", bankName: (input.bankName ?? "").trim().slice(0, 80) || null, accountNo: (input.accountNo ?? "").trim().slice(0, 40) || null, accountType: (input.accountType ?? "").trim().slice(0, 40) || null, createdBy: viewer.userId });
  if ((input.nickname ?? "").trim()) getDb().prepare("UPDATE accounta_cash_accounts SET nickname = ? WHERE id = ?").run(input.nickname!.trim().slice(0, 40), id);
  return id;
}

/** ชื่อเล่นบัญชี (owner 2026-12-24): a short name such as KBiz or SCB ออมทรัพย์ shown in every account picker. Empty clears it. */
export function setPayAccountNickname(accountId: number, nickname: string, viewer: Viewer): void {
  if (!isApprover(viewer)) throw new PurchasingError("forbidden");
  const n = (nickname ?? "").trim().slice(0, 40);
  if (!getDb().prepare("UPDATE accounta_cash_accounts SET nickname = ? WHERE id = ? AND type = 'bank'").run(n || null, accountId).changes) throw new PurchasingError("invalid_account");
}

/** Validate the payment terms of a request: none, or one of the four; credit needs 1-365 days. */
function cleanTerms(input: { payTerms?: PayTerms | null; creditDays?: number | null }): { terms: PayTerms | null; days: number | null } {
  const t = input.payTerms ?? null;
  if (t == null) return { terms: null, days: null };
  if (!isPayTerms(t)) throw new PurchasingError("invalid_terms");
  if (t !== "credit") return { terms: t, days: null };
  const d = Math.round(Number(input.creditDays));
  if (!(d >= 1 && d <= 365)) throw new PurchasingError("invalid_terms");
  return { terms: t, days: d };
}

export function createPr(input: PrInput, viewer: Viewer): number {
  const c = prepare(input, viewer);
  const db = getDb();
  // Keyed through a delegation (not by the person's own admin right): remember whose acknowledgement it was.
  const delegatedFor = canActOnBranch(viewer, input.branchId) ? null : (activeDelegation(viewer.userId, input.branchId)?.supervisorUserId ?? null);
  return db.transaction(() => {
    const id = Number(db.prepare(`INSERT INTO purchase_requests (pr_no, branch_id, kind, category, title, reason, needed_date, vendor_id, vendor_name, vat_rate, subtotal, vat_amount, total, over_budget_reason, requested_by, pay_account_id, delegated_for, memo_skip_reason, department, lump_sum, lump_note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(nextNo("PR", "purchase_requests", "pr_no", input.branchId), input.branchId, kindOfCategory(input.category), input.category, c.title, (input.reason ?? "").trim(), input.neededDate || null,
        c.vendorId, c.vendorName, c.vatRate, c.subtotal, c.vatAmount, c.total, (input.overBudgetReason ?? "").trim(), viewer.userId, accountOrNull(input.payAccountId), delegatedFor, (input.memoSkipReason ?? "").trim().slice(0, 500), departmentOf(input.branchId, input.department, viewer.userId), c.lumpSum, c.lumpNote).lastInsertRowid);
    const pt = cleanTerms(input);
    db.prepare("UPDATE purchase_requests SET pay_terms = ?, credit_days = ? WHERE id = ?").run(pt.terms, pt.days, id);
    writeItems(id, c.items);
    return id;
  })();
}

/** An admin of the branch may handle any PR of it; a delegate only the PRs they keyed themselves. */
function mayKeyThis(v: Viewer, pr: PrRow): boolean {
  return canActOnBranch(v, pr.branchId) || (canKeyPr(v, pr.branchId) && pr.requestedBy === v.userId);
}

/** Only a draft can be edited; the requester's branch admins and approvers may do it. */
/** Write (or fix) only the "why no บันทึกข้อความ" reason of a draft PR — so it can be filled in right where the error shows. */
export function setMemoSkipReason(id: number, reason: string, viewer: Viewer): void {
  const cur = load(id);
  if (!mayKeyThis(viewer, cur)) throw new PurchasingError("forbidden");
  if (cur.status !== "draft") throw new PurchasingError("bad_status");
  if (cur.memoId != null) throw new PurchasingError("bad_status");
  getDb().prepare("UPDATE purchase_requests SET memo_skip_reason = ?, updated_at = datetime('now') WHERE id = ?").run((reason ?? "").trim().slice(0, 500), id);
}
export function updatePr(id: number, input: PrInput, viewer: Viewer): void {
  const cur = load(id);
  if (!mayKeyThis(viewer, cur)) throw new PurchasingError("forbidden");
  if (cur.status !== "draft") throw new PurchasingError("bad_status");
  if (input.branchId !== cur.branchId) throw new PurchasingError("invalid_branch");
  const c = prepare(input, viewer);
  const db = getDb();
  db.transaction(() => {
    db.prepare(`UPDATE purchase_requests SET kind = ?, category = ?, title = ?, reason = ?, needed_date = ?, vendor_id = ?, vendor_name = ?, vat_rate = ?, subtotal = ?, vat_amount = ?, total = ?,
                over_budget_reason = ?, pay_account_id = ?, memo_skip_reason = ?, department = ?, lump_sum = ?, lump_note = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(kindOfCategory(input.category), input.category, c.title, (input.reason ?? "").trim(), input.neededDate || null, c.vendorId, c.vendorName, c.vatRate, c.subtotal, c.vatAmount, c.total,
        (input.overBudgetReason ?? "").trim(), accountOrNull(input.payAccountId), (input.memoSkipReason ?? "").trim().slice(0, 500), departmentOf(cur.branchId, input.department), c.lumpSum, c.lumpNote, id);
    const pt = cleanTerms(input);
    db.prepare("UPDATE purchase_requests SET pay_terms = ?, credit_days = ? WHERE id = ?").run(pt.terms, pt.days, id);
    writeItems(id, c.items);
  })();
}

export type PrItem = { lineNo: number; description: string; qty: number; unit: string; unitPrice: number; amount: number; inventaItemId: number | null; category?: string | null; receivedQty?: number | null; invoiceUnitPrice?: number | null };
export function listItems(prId: number): PrItem[] {
  return (getDb().prepare("SELECT line_no, description, qty, unit, unit_price, amount, inventa_item_id, category, received_qty, invoice_unit_price FROM purchase_request_items WHERE pr_id = ? ORDER BY line_no").all(prId) as Array<{ line_no: number; description: string; qty: number; unit: string; unit_price: number; amount: number; inventa_item_id: number | null; category: string | null; received_qty: number | null; invoice_unit_price: number | null }>)
    .map((r) => ({ lineNo: r.line_no, description: r.description, qty: r.qty, unit: r.unit, unitPrice: r.unit_price, amount: r.amount, inventaItemId: r.inventa_item_id, category: r.category, receivedQty: r.received_qty, invoiceUnitPrice: r.invoice_unit_price }));
}

/** `dayBudget` / `daySpent` / `dayOver`: the DAILY quota is a warning only (owner 2027-01-02) — month quota ÷ selling days; it never sets `over` and never blocks. */
export type QuotaImpact = { monthBudget: number; spent: number; remaining: number; over: boolean; mainPct?: number; ceilingPct?: number; dayBudget?: number; daySpent?: number; dayOver?: boolean; day?: string; paceBudget?: number; paceOver?: boolean; daysLeft?: number; perDayLeft?: number };

/** The monthly material-purchase quota (owner 2026-12-05) as it stands after this PR. A PR counts against the quota from the moment it is
 *  keyed, so `remaining` already includes it. Only a live PR of the material (GD) category keyed in the CURRENT month, of a branch that
 *  has the quota on; otherwise null. */
export function quotaImpact(pr: PrRow): QuotaImpact | null {
  try {
    if (pr.status === "rejected" || pr.status === "cancelled") return null;
    const gd = getDb().prepare("SELECT name FROM accounta_categories WHERE code = 'GD'").get() as { name: string } | undefined;
    if (!gd || !prCategoryParts(pr.id).some((x) => x.category === gd.name)) return null;   // any line of the material category (owner 2026-12-19)
    const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    if (pr.createdAt.slice(0, 7) !== today.slice(0, 7)) return null;
    const md = ledgerDashboard(pr.branchId, "month", today);
    const q = materialQuotaFor(pr.branchId, today, md.salesRevenue, md.forecast);
    if (!q) return null;
    // daily warning: the PR's own keyed day, against the month quota shared evenly over the selling days
    const day = (getDb().prepare("SELECT date(created_at, '+7 hours') AS d FROM purchase_requests WHERE id = ?").get(pr.id) as { d: string } | undefined)?.d ?? today;
    const dayBudget = q.sellingDaysTotal > 0 ? round2(q.monthBudget / q.sellingDaysTotal) : 0;
    const daySpent = dayBudget > 0 ? prCommitmentsOnDay(pr.branchId, day, gd.name).total : 0;
    return { monthBudget: q.monthBudget, spent: q.spentThisMonth, remaining: q.remainingBudget, over: q.remainingBudget < 0, mainPct: q.goalPct ?? q.budgetPct, ceilingPct: Math.round((q.budgetPct + q.reservePct) * 100) / 100,
      dayBudget, daySpent, dayOver: dayBudget > 0 && daySpent > dayBudget + 0.005, day,
      // month to date against an even pace: overspending early leaves nothing for the rest of the month (owner 2027-01-02)
      paceBudget: round2(dayBudget * Math.max(1, q.elapsedSellingDays)), paceOver: dayBudget > 0 && q.spentThisMonth > dayBudget * Math.max(1, q.elapsedSellingDays) + 0.005,
      daysLeft: Math.max(0, q.sellingDaysTotal - q.elapsedSellingDays), perDayLeft: q.sellingDaysTotal - q.elapsedSellingDays > 0 ? round2(q.remainingBudget / (q.sellingDaysTotal - q.elapsedSellingDays)) : 0 };
  } catch { return null; }
}

/** What approving this PR would do to its category's budget (the PR's own value is already inside `committed` once submitted). Over the
 *  monthly material quota also counts as over budget: the reason is required and the approvers see the flag (never a hard block). */
export type BudgetPart = { category: string; share: number; usage: BudgetUsage; afterRemaining: number; over: boolean };
export function budgetImpact(pr: PrRow): { usage: BudgetUsage; afterRemaining: number; over: boolean; overCeiling: boolean; quota: QuotaImpact | null; parts: BudgetPart[] } {
  const year = Number((pr.neededDate ?? pr.createdAt).slice(0, 4));
  const ym = (pr.neededDate ?? pr.createdAt).slice(0, 7);
  const alreadyCounted = COMMITTED.includes(pr.status) || pr.status === "closed";   // closed: its bills are the actual spend
  // COG and COL are steered by the month (forecast × goal % − MTD); every other category keeps its yearly budget
  const usageFor = (category: string) => monthlyUsageOf(pr.branchId, category, ym) ?? usageOf(year, pr.branchId, category);
  // each category on the PR's lines is measured on its own (owner 2026-12-19: one PO may mix COG and office supplies)
  const parts: BudgetPart[] = prCategoryParts(pr.id).map((p) => {
    const usage = usageFor(p.category);
    const afterRemaining = round2(alreadyCounted ? usage.remaining : usage.remaining - p.share);
    return { category: p.category, share: p.share, usage, afterRemaining, over: afterRemaining < 0 };
  });
  const usage = usageFor(pr.category);
  const head = parts.find((x) => x.category === pr.category);
  const afterRemaining = head ? head.afterRemaining : round2(alreadyCounted ? usage.remaining : usage.remaining - pr.total);
  const quota = quotaImpact(pr);
  const over = parts.some((x) => x.over) || afterRemaining < 0 || (quota?.over ?? false);
  // Over the MAIN budget only (a monthly budget, with the reserve quota still holding): the reason is needed but it is not "over the ceiling".
  const mainOnly = quota != null && !quota.over && parts.filter((x) => x.over).every((x) => x.usage.scope === "month") && (afterRemaining >= 0 || usage.scope === "month");
  return { usage, afterRemaining, over, overCeiling: over && !mainOnly, quota, parts };
}

/** Draft → submitted. Over-budget PRs need a reason. Returns the PR (for notifying the approvers). */
export function submitPr(id: number, viewer: Viewer): PrRow {
  const cur = load(id);
  if (!mayKeyThis(viewer, cur)) throw new PurchasingError("forbidden");
  if (cur.status !== "draft") throw new PurchasingError("bad_status");
  if (listItems(id).length === 0) throw new PurchasingError("no_items");
  if (!(cur.total > 0)) throw new PurchasingError("invalid_amount");
  // a PR opened without a Memo must say why (owner 2026-12-08); a PR opened from a memo carries the memo instead
  if (cur.memoId == null && cur.memoSkipReason.trim().length < 5) throw new PurchasingError("memo_skip_reason_required");
  const problems = compareProblems("pr", id);   // rival quotes scored and one chosen — or a sole-source reason (owner 2026-11-27)
  if (problems.length) throw new PurchasingError("compare_required", problems.join(" · "));
  const bi = budgetImpact(cur), over = bi.over;
  if (over && !cur.overBudgetReason.trim()) throw new PurchasingError("over_budget_reason_required");
  getDb().prepare("UPDATE purchase_requests SET status = 'submitted', over_budget = ?, over_ceiling = ?, submitted_at = datetime('now'), decided_by = NULL, decided_at = NULL, decision_note = '', updated_at = datetime('now') WHERE id = ?").run(over ? 1 : 0, bi.overCeiling ? 1 : 0, id);
  getDb().prepare("DELETE FROM pr_approvals WHERE pr_id = ?").run(id);   // a re-sent PR starts its approvals again
  return load(id);
}

/**
 * An executive's decision on a submitted PR. How many approvals are needed, and who may give them, comes from the PR's account and amount
 * (lib/pr-authority.ts): the PR stays "submitted" until the rule is met, then becomes approved; one rejection (with a reason) rejects it.
 * Nobody approves their own PR (except a super admin).
 */
export function decidePr(id: number, approve: boolean, note: string, viewer: Viewer, asPosition?: Position | null): PrRow {
  const cur = load(id);
  const { rule } = ruleForPr(cur);   // beyond its quota → the over-quota rule; within the money already requested → the fund rule; else the amount tier
  const dept = cur.department || null;
  // executives always may look at the decision; a branch position holder (หัวหน้าสาขา / แผนก / งาน) only when the rule names their position
  if (!isApprover(viewer) && !canApprove(viewer.userId, cur.payAccountId, rule, cur.branchId, null, dept)) throw new PurchasingError("forbidden");   // (the per-position limits are checked below as over_limit)
  if (cur.status !== "submitted") throw new PurchasingError("bad_status");
  // the requester may sign as one of the approvers (owner 2026-12-24) — the PR is only approved once someone else has signed too (approvalState)
  const wasEligible = canApprove(viewer.userId, cur.payAccountId, rule, cur.branchId, null, dept);   // before the per-position limits
  if (!wasEligible) throw new PurchasingError("not_authorised");
  const n = (note ?? "").trim();
  if (!approve && !n) throw new PurchasingError("reject_note_required");
  const db = getDb();
  // The signature is made IN one position (owner 2026-12-10): the signer's pick, else the one that helps the rule. A position whose limit is below the
  // PR's total cannot sign; a person never fills two slots.
  let capacity: Position | null = null;
  if (approve) {
    const caps = capacitiesFor(viewer.userId, rule, cur.branchId, cur.total, dept);
    if (!caps.length) {
      const holds = rolesFor(cur.branchId, dept)(viewer.userId);
      throw new PurchasingError(holds.size > 0 ? "over_limit" : "not_authorised");
    }
    const prior = db.prepare("SELECT user_id, as_position FROM pr_approvals WHERE pr_id = ? AND decision = 'approve' AND user_id != ?").all(id, viewer.userId) as Array<{ user_id: number; as_position: Position | null }>;
    const order: Position[] = ["top", "exec", "am", "bh", "dh", "sup"], roles = rolesFor(cur.branchId, dept);
    const signed = prior.map((r) => r.as_position ?? (order.find((p) => roles(r.user_id).has(p)) ?? "sup"));
    if (asPosition) { if (!caps.includes(asPosition)) throw new PurchasingError("bad_capacity"); capacity = asPosition; }
    else capacity = autoCapacity(caps, rule, signed);
  }
  db.transaction(() => {
    db.prepare("INSERT INTO pr_approvals (pr_id, user_id, decision, note, as_position) VALUES (?,?,?,?,?) ON CONFLICT(pr_id, user_id) DO UPDATE SET decision = excluded.decision, note = excluded.note, as_position = excluded.as_position, decided_at = datetime('now')")
      .run(id, viewer.userId, approve ? "approve" : "reject", n, capacity);
    if (!approve) db.prepare("UPDATE purchase_requests SET status = 'rejected', decided_by = ?, decided_at = datetime('now'), decision_note = ?, updated_at = datetime('now') WHERE id = ?").run(viewer.userId, n, id);
    else if (approvalState(id).approved) db.prepare("UPDATE purchase_requests SET status = 'approved', decided_by = ?, decided_at = datetime('now'), decision_note = ?, updated_at = datetime('now') WHERE id = ?").run(viewer.userId, n, id);
  })();
  const done = load(id);
  if (done.status === "approved") autoIssuePo(done, viewer.userId);   // material PRs go straight to "ordered" (owner 2026-12-11)
  return load(id);
}

export type PrEdit = { id: number; editedBy: number; editedByName: string; note: string; fields: string; oldTotal: number; newTotal: number; before: PrItem[]; after: PrItem[]; createdAt: string };
export function listPrEdits(prId: number): PrEdit[] {
  const rows = getDb().prepare("SELECT e.*, u.display_name AS name FROM pr_edits e JOIN users u ON u.id = e.edited_by WHERE e.pr_id = ? ORDER BY e.id DESC").all(prId) as Array<{ id: number; edited_by: number; name: string; note: string; old_total: number; new_total: number; before_json: string; after_json: string; created_at: string; fields: string | null }>;
  return rows.map((r) => ({ id: r.id, editedBy: r.edited_by, editedByName: r.name, note: r.note, fields: r.fields ?? "", oldTotal: r.old_total, newTotal: r.new_total, before: JSON.parse(r.before_json) as PrItem[], after: JSON.parse(r.after_json) as PrItem[], createdAt: r.created_at }));
}

/** Why a request can no longer be edited — money already paid / goods received / not in an editable state — or null when it still can (owner 2027-01-02: edit everything until payment). */
export function editLock(prId: number): string | null {
  const db = getDb();
  const pr = getPr(prId);
  if (!pr) return "ไม่พบใบขอซื้อ";
  if (!["submitted", "approved", "ordered"].includes(pr.status)) return pr.status === "draft" ? null : "สถานะนี้แก้ไขไม่ได้";
  const po = db.prepare("SELECT id, received_at, stock_applied_at, pay_status, pay_expense_id FROM purchase_orders WHERE pr_id = ?").get(prId) as { id: number; received_at: string | null; stock_applied_at: string | null; pay_status: string | null; pay_expense_id: number | null } | undefined;
  if (po) {
    if (po.pay_status === "paid" || po.pay_expense_id != null) return "ชำระเงินแล้ว แก้ไขไม่ได้";
    if (refsOfPr(prId).some((r) => r.status === "booked" || r.status === "cleared")) return "มีการโอนเงินแล้ว แก้ไขไม่ได้";
    if (po.received_at || po.stock_applied_at) return "รับของแล้ว แก้ไขไม่ได้";
    if ((db.prepare("SELECT COUNT(*) AS n FROM purchase_order_bills WHERE po_id = ?").get(po.id) as { n: number }).n > 0) return "ผูกบิลแล้ว แก้ไขไม่ได้";
  }
  return null;
}

/**
 * Edit EVERYTHING of a request that is waiting for approval, approved or ordered — until it is paid (owner 2027-01-02). The requester and anyone who may approve can do it;
 * a reason is required and the change is logged. Waiting for approval: the signatures already given are cleared (they were given to another version). Already approved:
 * the approvals stay, but the total may only go UP when the editor is someone who may approve that amount. An issued PO follows (vendor, date, total).
 */
export function editPr(id: number, input: PrInput, note: string, viewer: Viewer): { pr: PrRow; oldTotal: number; fields: string[] } {
  const cur = load(id);
  if (!["submitted", "approved", "ordered"].includes(cur.status)) throw new PurchasingError("bad_status");
  const { rule } = ruleForPr(cur);
  const dept = cur.department || null;
  const mayApprove = isApprover(viewer) || canApprove(viewer.userId, cur.payAccountId, rule, cur.branchId, null, dept);
  if (!mayKeyThis(viewer, cur) && !mayApprove) throw new PurchasingError("forbidden");
  const lock = editLock(id);
  if (lock) throw new PurchasingError("edit_locked", lock);
  if (input.branchId !== cur.branchId) throw new PurchasingError("invalid_branch");
  const why = (note ?? "").trim();
  if (why.length < 5) throw new PurchasingError("edit_note_required");
  const c = prepare(input, viewer, mayApprove);
  const before = listItems(id);
  const fields: string[] = [];
  const chg = (label: string, a: unknown, b: unknown) => { if (String(a ?? "") !== String(b ?? "")) fields.push(label); };
  chg("ชื่อเรื่อง", cur.title, c.title); chg("เหตุผล", cur.reason, (input.reason ?? "").trim()); chg("หมวด", cur.category, input.category);
  chg("วันที่ต้องการ", cur.neededDate, input.neededDate || null); chg("ผู้ขาย", cur.vendorName, c.vendorName); chg("แผนก", cur.department, input.department ?? cur.department);
  chg("VAT", cur.vatAmount, c.vatAmount);
  const shape = (l: Array<{ description: string; qty: number; unit?: string; unit_price?: number; unitPrice?: number }>) => JSON.stringify(l.map((i) => [i.description, i.qty, i.unit ?? "", i.unit_price ?? i.unitPrice]));
  if (shape(before) !== shape(c.items)) fields.push("รายการสินค้า / ราคา");
  const pt = cleanTerms(input);
  chg("เงื่อนไขชำระเงิน", `${cur.payTerms ?? ""}/${cur.creditDays ?? ""}`, `${pt.terms ?? ""}/${pt.days ?? ""}`);
  const db = getDb();
  db.transaction(() => {
    db.prepare(`UPDATE purchase_requests SET kind = ?, category = ?, title = ?, reason = ?, needed_date = ?, vendor_id = ?, vendor_name = ?, vat_rate = ?, subtotal = ?, vat_amount = ?, total = ?,
                over_budget_reason = ?, pay_account_id = ?, department = ?, lump_sum = ?, lump_note = ?, pay_terms = ?, credit_days = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(kindOfCategory(input.category), input.category, c.title, (input.reason ?? "").trim(), input.neededDate || null, c.vendorId, c.vendorName, c.vatRate, c.subtotal, c.vatAmount, c.total,
        (input.overBudgetReason ?? cur.overBudgetReason).trim(), input.payAccountId === undefined ? cur.payAccountId : accountOrNull(input.payAccountId), departmentOf(cur.branchId, input.department ?? cur.department), c.lumpSum, c.lumpNote, pt.terms, pt.days, id);
    writeItems(id, c.items);
    if (cur.status === "submitted") db.prepare("DELETE FROM pr_approvals WHERE pr_id = ?").run(id);
    else if (c.total > cur.total) {   // approved / ordered and the amount rises: only someone who may approve the NEW amount can do that
      const { rule: r2 } = ruleForPr(load(id));
      if (!mayApprove || !capacitiesFor(viewer.userId, r2, cur.branchId, c.total, dept).length) throw new PurchasingError("raise_needs_approver");
    }
    const po = db.prepare("SELECT id FROM purchase_orders WHERE pr_id = ?").get(id) as { id: number } | undefined;
    if (po) db.prepare("UPDATE purchase_orders SET vendor_id = ?, vendor_name = ?, total = ?, expected_date = ? WHERE id = ?").run(c.vendorId, c.vendorName, c.total, input.neededDate || null, po.id);
    const bi = budgetImpact(load(id));
    db.prepare("UPDATE purchase_requests SET over_budget = ?, over_ceiling = ? WHERE id = ?").run(bi.over ? 1 : 0, bi.overCeiling ? 1 : 0, id);
    db.prepare("INSERT INTO pr_edits (pr_id, edited_by, note, old_total, new_total, before_json, after_json, fields) VALUES (?,?,?,?,?,?,?,?)")
      .run(id, viewer.userId, why.slice(0, 500), cur.total, c.total, JSON.stringify(before), JSON.stringify(listItems(id)), fields.join(", "));
  })();
  return { pr: load(id), oldTotal: cur.total, fields };
}

/**
 * A submitted PR whose approvals already satisfy its rule becomes approved. The rule can change after the signatures were made (a new DOA policy, positions
 * handed out, "requester may approve alone"), so the stored status is brought in line whenever the PR list or page is opened — a PR must never sit
 * "รออนุมัติ" while its approval card says "ครบตามเกณฑ์".
 */
export function settleApprovedPrs(): number {
  const db = getDb();
  let n = 0;
  for (const r of db.prepare("SELECT id FROM purchase_requests WHERE status = 'submitted'").all() as Array<{ id: number }>) {
    try {
      if (!approvalState(r.id).approved) continue;
      const last = db.prepare("SELECT user_id FROM pr_approvals WHERE pr_id = ? AND decision = 'approve' ORDER BY decided_at DESC, rowid DESC LIMIT 1").get(r.id) as { user_id: number } | undefined;
      if (!last) continue;
      db.prepare("UPDATE purchase_requests SET status = 'approved', decided_by = ?, decided_at = datetime('now'), updated_at = datetime('now') WHERE id = ? AND status = 'submitted'").run(last.user_id, r.id);
      n++;
      autoIssuePo(load(r.id), last.user_id);
    } catch { /* leave it as it is */ }
  }
  return n;
}

/** An approved material (GD) PR that names its vendor is ordered at once — the requester then only has to receive the goods (owner 2026-12-11). Other categories keep the manual PO. */
function autoIssuePo(pr: PrRow, byUserId: number): void {
  if (pr.category !== materialCategoryName() || !pr.vendorName.trim() || pr.status !== "approved") return;
  const db = getDb();
  if (db.prepare("SELECT 1 FROM purchase_orders WHERE pr_id = ?").get(pr.id)) return;
  db.transaction(() => {
    db.prepare("INSERT INTO purchase_orders (po_no, pr_id, vendor_id, vendor_name, total, expected_date, note, issued_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(nextNo("PO", "purchase_orders", "po_no", pr.branchId), pr.id, pr.vendorId, pr.vendorName, pr.total, pr.neededDate, "ออกใบสั่งซื้ออัตโนมัติหลังอนุมัติ", byUserId);
    db.prepare("UPDATE purchase_requests SET status = 'ordered', updated_at = datetime('now') WHERE id = ?").run(pr.id);
  })();
}

/** The person who keyed a material PR may receive its goods themselves (owner 2026-12-11: "พอได้ของ แม้ไม่ได้บิล น้องตัดเข้าบัญชีได้เลย"). */
export const requesterMayReceive = (v: Viewer, pr: PrRow): boolean => pr.requestedBy === v.userId && pr.category === materialCategoryName();

/** A rejected PR goes back to draft so it can be corrected and sent again. */
export function reopenPr(id: number, viewer: Viewer): void {
  const cur = load(id);
  if (!canActOnBranch(viewer, cur.branchId)) throw new PurchasingError("forbidden");
  if (cur.status !== "rejected") throw new PurchasingError("bad_status");
  getDb().prepare("UPDATE purchase_requests SET status = 'draft', updated_at = datetime('now') WHERE id = ?").run(id);
  getDb().prepare("DELETE FROM pr_approvals WHERE pr_id = ?").run(id);
}

export function cancelPr(id: number, viewer: Viewer, reason?: string): void {
  const cur = load(id);
  if (!canActOnBranch(viewer, cur.branchId)) throw new PurchasingError("forbidden");
  const db = getDb();
  let po: { id: number; received_at: string | null; pay_status: string | null; pay_expense_id: number | null } | undefined;
  let moneyMoved = false;
  if (cur.status === "ordered") {
    // A PO already sent out may be called off (owner 2026-12-16) — but not once goods were received or a real bill is linked.
    // Once money has been transferred / a payment was booked, only a super admin may do it, with a reason (owner 2027-01-02).
    po = db.prepare("SELECT id, received_at, pay_status, pay_expense_id FROM purchase_orders WHERE pr_id = ?").get(id) as typeof po;
    const bills = po ? (db.prepare("SELECT COUNT(*) AS n FROM purchase_order_bills WHERE po_id = ? AND expense_id IS NOT ?").get(po.id, po.pay_expense_id) as { n: number }).n : 0;
    if (po && (po.received_at || bills > 0)) throw new PurchasingError("po_in_use");
    const refs = refsOfPr(id).filter((r) => r.status !== "void");
    if (refs.some((r) => r.status === "cleared")) throw new PurchasingError("po_bank_matched");
    moneyMoved = !!po && (po.pay_status === "paid" || !!po.pay_expense_id || refs.some((r) => r.status === "booked"));
    if (moneyMoved) {
      if (viewer.role !== "super_admin") throw new PurchasingError("po_paid_superadmin");
      if ((reason ?? "").trim().length < 5) throw new PurchasingError("cancel_reason_required");
    }
  } else if (!["draft", "submitted", "approved", "rejected"].includes(cur.status)) throw new PurchasingError("bad_status");
  db.transaction(() => {
    if (po) {
      if (moneyMoved) { releasePayEntry(po.id); setPoPayment(id, { paid: false }); }
      // codes nobody used any more are called off together with the order
      for (const r of refsOfPr(id)) if (r.status === "issued") voidRef(r.id, (reason ?? "").trim().length >= 5 ? (reason as string) : "ยกเลิกใบสั่งซื้อ", viewer.userId);
      if ((reason ?? "").trim()) db.prepare("UPDATE purchase_orders SET note = TRIM(COALESCE(note, '') || ' [ยกเลิก: ' || ? || ']') WHERE id = ?").run((reason as string).trim().slice(0, 200), po.id);
    }
    db.prepare("UPDATE purchase_requests SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?").run(id);
  })();
}

// ── PO, receiving, bills ─────────────────────────────────────────────────

export type PoRow = { id: number; poNo: string; prId: number; vendorName: string; total: number; expectedDate: string | null; note: string; issuedAt: string; receivedAt: string | null; receiveNote: string; stockAppliedAt: string | null; invoiceNo: string | null; invoiceDate: string | null; invoiceTotal: number | null; receiveDiffReason: string | null };
export function getPo(prId: number): PoRow | null {
  const r = getDb().prepare("SELECT id, po_no, pr_id, vendor_name, total, expected_date, note, issued_at, received_at, receive_note, stock_applied_at, invoice_no, invoice_date, invoice_total, receive_diff_reason FROM purchase_orders WHERE pr_id = ?").get(prId) as
    { invoice_no: string | null; invoice_date: string | null; invoice_total: number | null; receive_diff_reason: string | null; id: number; po_no: string; pr_id: number; vendor_name: string; total: number; expected_date: string | null; note: string; issued_at: string; received_at: string | null; receive_note: string; stock_applied_at: string | null } | undefined;
  return r ? { id: r.id, poNo: r.po_no, prId: r.pr_id, vendorName: r.vendor_name, total: r.total, expectedDate: r.expected_date, note: r.note, issuedAt: r.issued_at, receivedAt: r.received_at, receiveNote: r.receive_note, stockAppliedAt: r.stock_applied_at, invoiceNo: r.invoice_no, invoiceDate: r.invoice_date, invoiceTotal: r.invoice_total, receiveDiffReason: r.receive_diff_reason } : null;
}

/** Approved PR → PO issued to the vendor (status ordered). A vendor name is required by then. */
export function issuePo(prId: number, args: { expectedDate?: string | null; note?: string; vendorName?: string }, viewer: Viewer): PoRow {
  const cur = load(prId);
  if (!canActOnBranch(viewer, cur.branchId)) throw new PurchasingError("forbidden");
  if (cur.status !== "approved") throw new PurchasingError("bad_status");
  const vendorName = (args.vendorName ?? cur.vendorName).trim();
  if (!vendorName) throw new PurchasingError("invalid_vendor");
  const db = getDb();
  db.transaction(() => {
    db.prepare("INSERT INTO purchase_orders (po_no, pr_id, vendor_id, vendor_name, total, expected_date, note, issued_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(nextNo("PO", "purchase_orders", "po_no", cur.branchId), prId, cur.vendorId, vendorName, cur.total, args.expectedDate || null, (args.note ?? "").trim(), viewer.userId);
    db.prepare("UPDATE purchase_requests SET status = 'ordered', vendor_name = ?, updated_at = datetime('now') WHERE id = ?").run(vendorName, prId);
    // payment terms are chosen on the PO (owner 2026-12-14); a vendor with credit days starts as credit, anything else the buyer picks on the PO page
    if (!cur.payTerms && cur.vendorId != null) {
      const cd = (db.prepare("SELECT v_credit_days AS d FROM inventa_suppliers WHERE id = ?").get(cur.vendorId) as { d: number | null } | undefined)?.d ?? 0;
      if (cd > 0) db.prepare("UPDATE purchase_requests SET pay_terms = 'credit', credit_days = ? WHERE id = ?").run(cd, prId);
    }
  })();
  return getPo(prId)!;
}

/** Ordered → received (goods/services arrived). Closes the PR when bills are already linked. */
/** Goods received on a PO add their quantities to INVENTA on-hand — once per PO (stamped), only for lines that point at a stock item of the PR's branch. */
function applyPoStock(prId: number, byUserId: number | null = null): number {
  const db = getDb();
  const po = db.prepare("SELECT id, stock_applied_at FROM purchase_orders WHERE pr_id = ?").get(prId) as { id: number; stock_applied_at: string | null } | undefined;
  if (!po || po.stock_applied_at) return 0;
  const branchId = (db.prepare("SELECT branch_id FROM purchase_requests WHERE id = ?").get(prId) as { branch_id: number }).branch_id;
  let n = 0;
  // per item: the quantity received and what it cost (the invoice price when it was checked, else the price asked for), so the cost can be brought up to date
  for (const l of db.prepare(`SELECT inventa_item_id AS item, SUM(COALESCE(received_qty, qty)) AS qty, SUM(COALESCE(received_qty, qty) * COALESCE(invoice_unit_price, unit_price)) AS amount
                              FROM purchase_request_items WHERE pr_id = ? AND inventa_item_id IS NOT NULL GROUP BY inventa_item_id`).all(prId) as Array<{ item: number; qty: number; amount: number }>) {
    if (!db.prepare("SELECT 1 FROM inventa_items WHERE id = ? AND branch_id = ?").get(l.item, branchId)) continue;   // never touch another branch's stock
    const before = onHandQty(l.item);
    if (addStockQty(l.item, l.qty)) { n++; if (l.qty > 0) updateItemCost(l.item, before, l.qty, l.amount / l.qty, byUserId); }
  }
  db.prepare("UPDATE purchase_orders SET stock_applied_at = datetime('now') WHERE id = ?").run(po.id);
  return n;
}

/**
 * Receiving brings the item's cost up to date (owner 2026-12-11): ราคาทุนปัจจุบัน (`cost_price`) becomes the price of this receipt, and the average cost (`unit_cost`,
 * a moving average) is re-worked from what was on hand and what just arrived at its price. Every change of the current cost is logged in inventa_cost_changes.
 */
export function updateItemCost(itemId: number, onHandBefore: number, qty: number, price: number, byUserId: number | null): { oldCost: number | null; newCost: number; avg: number } | null {
  if (!(price > 0) || !(qty > 0)) return null;
  const db = getDb();
  const it = db.prepare("SELECT cost_price, unit_cost FROM inventa_items WHERE id = ?").get(itemId) as { cost_price: number | null; unit_cost: number | null } | undefined;
  if (!it) return null;
  const base = Math.max(0, onHandBefore), prevAvg = (it.unit_cost ?? 0) > 0 ? (it.unit_cost as number) : (it.cost_price ?? 0);
  const avg = base > 0 && prevAvg > 0 ? Math.round(((base * prevAvg + qty * price) / (base + qty)) * 10000) / 10000 : Math.round(price * 10000) / 10000;
  const newCost = Math.round(price * 10000) / 10000;
  db.prepare("UPDATE inventa_items SET cost_price = ?, unit_cost = ?, last_purchase_price = ?, last_purchase_units = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(newCost, avg, newCost, qty, itemId);
  if (it.cost_price !== newCost) db.prepare("INSERT INTO inventa_cost_changes (item_id, old_cost, new_cost, source, lot_id, changed_by) VALUES (?, ?, ?, 'receive_po', NULL, ?)").run(itemId, it.cost_price, newCost, byUserId);
  return { oldCost: it.cost_price, newCost, avg };
}

/** What each stock item on the PR costs now and what is on hand, so the receipt can show the effect on the current and the average cost before it is saved. */
export function itemCostInfo(prId: number): Record<number, { name: string; unitCost: number | null; avgCost: number | null; onHand: number }> {
  const out: Record<number, { name: string; unitCost: number | null; avgCost: number | null; onHand: number }> = {};
  for (const r of getDb().prepare(`SELECT DISTINCT i.id, i.name, i.cost_price, i.unit_cost FROM purchase_request_items l JOIN purchase_requests p ON p.id = l.pr_id JOIN inventa_items i ON i.id = l.inventa_item_id AND i.branch_id = p.branch_id WHERE l.pr_id = ?`).all(prId) as Array<{ id: number; name: string; cost_price: number | null; unit_cost: number | null }>)
    out[r.id] = { name: r.name, unitCost: r.cost_price, avgCost: r.unit_cost, onHand: onHandQty(r.id) };
  return out;
}

/** What really arrived, per PR line: the quantity and the unit price actually charged (owner 2026-12-16 — the price asked for is only the starting point). */
export type ReceivedLine = { lineNo: number; qty: number; unitPrice: number };

/** VAT of what was received: the amount typed at the goods receipt when there is one (never above the subtotal), else the request's own VAT share scaled to the received subtotal. */
function vatForReceived(cur: { vatAmount: number; subtotal: number }, prId: number, subtotal: number): number {
  const typed = (getDb().prepare("SELECT received_vat AS v FROM purchase_orders WHERE pr_id = ?").get(prId) as { v: number | null } | undefined)?.v;
  if (typed != null) return round2(Math.min(Math.max(0, typed), subtotal));
  return cur.vatAmount > 0 && cur.subtotal > 0 ? round2(subtotal * cur.vatAmount / cur.subtotal) : 0;
}

export function receivePo(prId: number, note: string, viewer: Viewer, lines?: ReceivedLine[], vatAmount?: number | null): { stockLines: number } {
  const cur = load(prId);
  if (!canActOnBranch(viewer, cur.branchId) && !requesterMayReceive(viewer, cur)) throw new PurchasingError("forbidden");
  if (cur.status !== "ordered") throw new PurchasingError("bad_status");
  const db = getDb();
  let noteOut = (note ?? "").trim();
  if (lines && lines.length) {
    const items = listItems(prId);
    const byNo = new Map(lines.map((l) => [l.lineNo, l]));
    const checked = items.map((i) => {
      const l = byNo.get(i.lineNo);
      const qty = l ? Number(l.qty) : i.qty, price = l ? Number(l.unitPrice) : i.unitPrice;
      if (!Number.isFinite(qty) || qty < 0 || qty > 1_000_000 || !Number.isFinite(price) || price < 0 || price > 100_000_000) throw new PurchasingError("invalid_item");
      return { lineNo: i.lineNo, qty: round4(qty), price: round4(price), amount: round2(qty * price), orderedAmount: i.amount, changed: round4(qty) !== i.qty || round4(price) !== i.unitPrice };
    });
    if (!(checked.reduce((s, c) => s + c.amount, 0) > 0)) throw new PurchasingError("receive_empty");
    const subNow = round2(checked.reduce((t, c) => t + c.amount, 0));
    if (vatAmount != null && (!Number.isFinite(Number(vatAmount)) || Number(vatAmount) < 0 || Number(vatAmount) > subNow)) throw new PurchasingError("invalid_item");
    db.transaction(() => {
      for (const c of checked) db.prepare("UPDATE purchase_request_items SET received_qty = ?, invoice_unit_price = ? WHERE pr_id = ? AND line_no = ?").run(c.qty, c.price, prId, c.lineNo);
      if (vatAmount != null) db.prepare("UPDATE purchase_orders SET received_vat = ? WHERE pr_id = ?").run(round2(Number(vatAmount)), prId);
    })();
    if (vatAmount != null && round2(Number(vatAmount)) !== round2(cur.subtotal > 0 ? subNow * cur.vatAmount / cur.subtotal : 0)) noteOut = [noteOut, `ปรับ VAT ตอนรับของเป็น ฿${round2(Number(vatAmount)).toLocaleString("en-US")}`].filter(Boolean).join(" · ");
    if (checked.some((c) => c.changed)) {
      const was = round2(checked.reduce((s, c) => s + c.orderedAmount, 0)), now = round2(checked.reduce((s, c) => s + c.amount, 0));
      noteOut = [noteOut, `ปรับจำนวน/ราคาตอนรับของ: ฿${was.toLocaleString("en-US")} → ฿${now.toLocaleString("en-US")} (ก่อน VAT)`].filter(Boolean).join(" · ").slice(0, 500);
    }
  }
  db.prepare("UPDATE purchase_orders SET received_at = datetime('now'), received_by = ?, receive_note = ? WHERE pr_id = ?").run(viewer.userId, noteOut, prId);
  db.prepare("UPDATE purchase_requests SET status = 'received', updated_at = datetime('now') WHERE id = ?").run(prId);
  const stockLines = db.transaction(() => applyPoStock(prId, viewer.userId))();
  refreshClosed(prId);
  return { stockLines };
}

/** The PR's vendor comes from INVENTA suppliers, but an ACCOUNTA bill points at ACCOUNTA vendors (a different table) — match by name, else leave it unset
 *  (the vendor name is still written on the bill). Using the supplier id directly breaks the foreign key. */
function accountaVendorId(name: string): number | null {
  if (!name) return null;
  return (getDb().prepare("SELECT id FROM accounta_vendors WHERE active = 1 AND name = ? COLLATE NOCASE ORDER BY id LIMIT 1").get(name) as { id: number } | undefined)?.id ?? null;
}

export type ReceiveInvoiceInput = {
  note?: string;
  lines: Array<{ lineNo: number; qty: number; unitPrice: number }>;   // what really arrived and the unit price on the invoice
  invoiceNo?: string; invoiceDate: string; hasTaxInvoice: boolean;
  paymentStatus: "paid" | "unpaid"; paymentMethod?: string | null; paidDate?: string | null; dueMode?: "on_receipt" | "cycle" | "date" | null; dueDate?: string | null;
  diffReason?: string;
  /** No bill yet (owner 2026-12-11): book the expense now, tagged "รอเอกสาร" in ACCOUNTA, and tick it off when the bill arrives. */
  billPending?: boolean;
};
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const realDay = (iso: string) => ISO_DAY.test(iso) && new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) === iso;

/**
 * Goods arrived (owner 2026-12-09): check what was received and the invoice's prices against the PR, then in one go record the receipt, add
 * the stock, and book the expense in ACCOUNTA dated by the TAX INVOICE and linked to the PO — which closes the purchase. Any difference
 * from the approved PR (quantity, price or total) needs a written reason.
 */
export function receiveWithInvoice(prId: number, input: ReceiveInvoiceInput, viewer: Viewer): { expenseId: number; total: number; difference: number; stockLines: number } {
  const cur = load(prId);
  if (!canActOnBranch(viewer, cur.branchId) && !requesterMayReceive(viewer, cur)) throw new PurchasingError("forbidden");
  if (cur.status !== "ordered") throw new PurchasingError("bad_status");
  const db = getDb();
  const po = getPo(prId); if (!po) throw new PurchasingError("bad_status");
  if ((db.prepare("SELECT pay_expense_id AS id FROM purchase_orders WHERE id = ?").get(po.id) as { id: number | null }).id) throw new PurchasingError("already_paid");
  const items = listItems(prId);
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  if (!realDay(input.invoiceDate)) throw new PurchasingError("invoice_invalid");
  const invoiceNo = (input.invoiceNo ?? "").trim().slice(0, 60);
  if (input.billPending ? false : (input.hasTaxInvoice && !invoiceNo)) throw new PurchasingError("invoice_invalid");
  if (input.paymentStatus === "paid" && (input.paidDate && (!realDay(input.paidDate) || input.paidDate > today))) throw new PurchasingError("invoice_invalid");

  // every PR line is checked; a line not sent keeps the ordered quantity and price
  const byNo = new Map(input.lines.map((l) => [l.lineNo, l]));
  const checked = items.map((i) => {
    const l = byNo.get(i.lineNo);
    const qty = l ? Number(l.qty) : i.qty, price = l ? Number(l.unitPrice) : i.unitPrice;
    if (!Number.isFinite(qty) || qty < 0 || qty > 1_000_000 || !Number.isFinite(price) || price < 0 || price > 100_000_000) throw new PurchasingError("invalid_item");
    return { ...i, gotQty: round2(qty), gotPrice: round2(price), gotAmount: round2(qty * price) };
  });
  const subtotal = round2(checked.reduce((s, c) => s + c.gotAmount, 0));
  const vat = vatForReceived(cur, prId, subtotal);   // typed at the receipt, else the request's own VAT share scaled to what was received
  const total = round2(subtotal + vat);
  if (!(total > 0)) throw new PurchasingError("receive_empty");
  const difference = round2(total - cur.total);
  const differs = Math.abs(difference) > 0.5 || checked.some((c) => c.gotQty !== c.qty || c.gotPrice !== c.unitPrice);
  const reason = (input.diffReason ?? "").trim().slice(0, 500);
  if (differs && reason.length < 5) throw new PurchasingError("receive_diff_reason_required");
  const vendor = (po.vendorName || cur.vendorName || "").trim();
  if (!input.billPending && input.hasTaxInvoice && invoiceNo && db.prepare("SELECT 1 FROM accounta_expenses WHERE invoice_no = ? COLLATE NOCASE AND COALESCE(vendor_name,'') = ? COLLATE NOCASE").get(invoiceNo, vendor)) throw new PurchasingError("invoice_duplicate");

  // One ACCOUNTA expense per category (owner 2026-12-12): a bill can mix COL and other consumables, so the received lines are split by their own category
  // (none = the request's category). The VAT is shared out by subtotal; the last group takes the rounding.
  const bySub = new Map<string, number>();
  for (const c of checked) { const cat = (items.find((x) => x.lineNo === c.lineNo)?.category || cur.category); bySub.set(cat, round2((bySub.get(cat) ?? 0) + c.gotAmount)); }
  if (!bySub.size) bySub.set(cur.category, subtotal);
  let vatLeft = vat;
  const groups = [...bySub.entries()].map(([category, sub], idx, arr) => {
    const share = idx === arr.length - 1 ? round2(vatLeft) : round2(subtotal > 0 ? vat * sub / subtotal : 0);
    vatLeft = round2(vatLeft - share);
    return { category, subtotal: sub, vat: share, total: round2(sub + share) };
  });
  const branch = db.prepare("SELECT company_id FROM branches WHERE id = ?").get(cur.branchId) as { company_id: number | null } | undefined;
  let expenseId = 0, stockLines = 0;
  db.transaction(() => {
    for (const c of checked) db.prepare("UPDATE purchase_request_items SET received_qty = ?, invoice_unit_price = ? WHERE pr_id = ? AND line_no = ?").run(c.gotQty, c.gotPrice, prId, c.lineNo);
    db.prepare("UPDATE purchase_orders SET received_at = datetime('now'), received_by = ?, receive_note = ?, invoice_no = ?, invoice_date = ?, invoice_total = ?, receive_diff_reason = ? WHERE pr_id = ?")
      .run(viewer.userId, (input.note ?? "").trim(), invoiceNo || null, input.invoiceDate, total, differs ? reason : null, prId);
    db.prepare("UPDATE purchase_requests SET status = 'received', updated_at = datetime('now') WHERE id = ?").run(prId);
    stockLines = applyPoStock(prId, viewer.userId);
    const ids = groups.map((g, gi) => createExpense(viewer.userId, {
      branch_id: cur.branchId, company_id: branch?.company_id ?? null, bill_date: input.invoiceDate, vendor_id: accountaVendorId(vendor), vendor_name: vendor || null,
      doc_type: input.hasTaxInvoice && !input.billPending ? "tax_invoice" : "cash_bill", category: g.category, description: `${cur.prNo} ${cur.title}${groups.length > 1 ? ` · ${g.category}` : ""}`.slice(0, 200),
      amount_total: g.total, has_tax_invoice: input.hasTaxInvoice && !input.billPending, vat_amount: input.billPending ? 0 : g.vat, base_amount: input.billPending ? g.total : g.subtotal, awaiting_doc: !!input.billPending,
      payment_status: input.paymentStatus, payment_method: input.paymentStatus === "paid" ? (input.paymentMethod ?? null) : null,
      paid_date: input.paymentStatus === "paid" ? (input.paidDate || input.invoiceDate) : null,
      due_date: input.paymentStatus === "unpaid" && input.dueMode === "date" ? (input.dueDate || null) : null, due_mode: input.paymentStatus === "unpaid" ? (input.dueMode ?? "on_receipt") : null,
      invoice_no: invoiceNo || null, note: `รับของจาก ${po.poNo}${input.billPending ? " · ยังไม่ได้รับบิล (รอเอกสาร)" : ""}${differs ? ` · ไม่ตรงใบขอซื้อ: ${reason}` : ""}`.slice(0, 500)
    }));
    expenseId = ids[0];
    for (const id of ids) db.prepare("INSERT INTO purchase_order_bills (po_id, expense_id, linked_by) VALUES (?, ?, ?)").run(po.id, id, viewer.userId);
  })();
  refreshClosed(prId);   // received + a bill linked → the purchase closes
  return { expenseId, total, difference, stockLines };
}

// ── Import the goods receipt to ACCOUNTA (owner 2026-12-14) ──
// Goods are received first (receivePo: stock only). When the bill arrives, ONE button books it: bill date, bill received or not, each line's price and category
// (a bill of 5 lines may have only 3 COG), and how it is paid. The paying account and date of a PO paid in advance come from the PO — nothing is typed twice.
export type ImportPayment =
  | { kind: "prepaid" }                                                                                    // the PO was paid in advance: account + date come from the PO
  | { kind: "cod" | "petty_cash"; accountId: number | null; paidDate: string; method?: string | null; refCode?: string | null }           // paid when the goods arrived (bank / petty-cash account)
  | { kind: "credit"; dueMode: "on_receipt" | "cycle" | "date"; dueDate?: string | null }                 // unpaid: credit days or the supplier's cycle
  | { kind: "deposit"; amount: number; accountId: number | null; paidDate: string; method?: string | null; refCode?: string | null; dueMode: "on_receipt" | "cycle" | "date"; dueDate?: string | null }   // part paid, the rest owed
  | { kind: "staff_advance"; userId: number };                                                             // an employee paid first and will be reimbursed
export type ImportInput = {
  billDate: string; billPending?: boolean; hasTaxInvoice: boolean; invoiceNo?: string; note?: string; diffReason?: string;
  lines: Array<{ lineNo: number; unitPrice: number; category?: string | null }>;
  payment: ImportPayment;
};
const cashAccountOk = (id: number, mustBeCash: boolean): boolean => !!getDb().prepare(`SELECT 1 FROM accounta_cash_accounts WHERE id = ? AND active = 1 ${mustBeCash ? "AND type = 'cash'" : ""}`).get(id);

export function importToAccounta(prId: number, input: ImportInput, viewer: Viewer): { expenseIds: number[]; total: number; difference: number } {
  const cur = load(prId);
  if (!canActOnBranch(viewer, cur.branchId)) throw new PurchasingError("forbidden");
  if (cur.status !== "received") throw new PurchasingError("bad_status");
  const db = getDb();
  const po = getPo(prId); if (!po) throw new PurchasingError("bad_status");
  const payRow = db.prepare("SELECT pay_expense_id AS id, pay_expense_auto AS auto FROM purchase_orders WHERE id = ?").get(po.id) as { id: number | null; auto: number };
  if (((db.prepare("SELECT COUNT(*) n FROM purchase_order_bills WHERE po_id = ? AND expense_id IS NOT ?").get(po.id, payRow.id) as { n: number }).n) > 0) throw new PurchasingError("already_imported");
  if (payRow.id && input.payment.kind !== "prepaid") throw new PurchasingError("already_paid");
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  if (!realDay(input.billDate)) throw new PurchasingError("invoice_invalid");
  const invoiceNo = (input.invoiceNo ?? "").trim().slice(0, 60);
  if (!input.billPending && input.hasTaxInvoice && !invoiceNo) throw new PurchasingError("invoice_invalid");
  const pay = input.payment;
  const realPastDay = (d: string | undefined | null) => !!d && realDay(d) && d <= today;

  const items = listItems(prId);
  const byNo = new Map(input.lines.map((l) => [l.lineNo, l]));
  const checked = items.map((i) => {
    const l = byNo.get(i.lineNo);
    const price = l ? Number(l.unitPrice) : (i.invoiceUnitPrice ?? i.unitPrice);
    const qty = i.receivedQty ?? i.qty;
    if (!Number.isFinite(price) || price < 0 || price > 100_000_000) throw new PurchasingError("invalid_item");
    const category = (l?.category ?? "").trim() || i.category || cur.category;
    if (!categoryExists(category)) throw new PurchasingError("invalid_category");
    return { lineNo: i.lineNo, qty, price: round2(price), amount: round2(qty * price), category, changed: !!l && round2(Number(l.unitPrice)) !== (i.invoiceUnitPrice ?? i.unitPrice) };
  });
  const subtotal = round2(checked.reduce((s, c) => s + c.amount, 0));
  const vat = vatForReceived(cur, prId, subtotal);
  const total = round2(subtotal + vat);
  if (!(total > 0)) throw new PurchasingError("receive_empty");
  const difference = round2(total - cur.total);
  // What was keyed when the goods were received is the baseline once it exists (the difference from the order was already written then); otherwise the order itself.
  const receiptKeyed = items.some((i) => i.invoiceUnitPrice != null || i.receivedQty != null);
  const baseTotal = receiptKeyed
    ? (() => { const sub = round2(items.reduce((t, i) => t + (i.receivedQty ?? i.qty) * (i.invoiceUnitPrice ?? i.unitPrice), 0)); return round2(sub + vatForReceived(cur, prId, sub)); })()
    : cur.total;
  const differs = Math.abs(round2(total - baseTotal)) > 0.5 || checked.some((c) => { const it = items.find((i) => i.lineNo === c.lineNo)!; return c.price !== (receiptKeyed ? (it.invoiceUnitPrice ?? it.unitPrice) : it.unitPrice); });
  const reason = (input.diffReason ?? "").trim().slice(0, 500);
  if (differs && reason.length < 5) throw new PurchasingError("receive_diff_reason_required");
  const vendor = (po.vendorName || cur.vendorName || "").trim();
  if (!input.billPending && input.hasTaxInvoice && invoiceNo && db.prepare("SELECT 1 FROM accounta_expenses WHERE invoice_no = ? COLLATE NOCASE AND COALESCE(vendor_name,'') = ? COLLATE NOCASE").get(invoiceNo, vendor)) throw new PurchasingError("invoice_duplicate");

  // the payment plan → (status, date, account, due) of each part of the bill
  type Part = { status: "paid" | "unpaid"; paidDate: string | null; accountId: number | null; method: string | null; dueMode: "on_receipt" | "cycle" | "date" | null; dueDate: string | null; note: string };
  const dueOf = (m: "on_receipt" | "cycle" | "date" | undefined, d: string | null | undefined) => { const mode = m ?? "on_receipt"; if (mode === "date" && !realDay(d ?? "")) throw new PurchasingError("invoice_invalid"); return { mode, date: mode === "date" ? (d ?? null) : null }; };
  const paidPart = (accountId: number | null | undefined, paidDate: string, method: string | null | undefined, mustBeCash: boolean): Part => {
    // cash / card / other channels need no bank account (owner 2026-12-24: pick the way first, the account only for a transfer); petty cash always does
    if (accountId == null ? mustBeCash : !cashAccountOk(accountId, mustBeCash)) throw new PurchasingError("invalid_account");
    if (!realPastDay(paidDate)) throw new PurchasingError("invalid_account");
    return { status: "paid", paidDate, accountId: accountId ?? null, method: method ?? null, dueMode: null, dueDate: null, note: "" };
  };
  let parts: Array<{ part: Part; amount: number | "rest" }>;
  // paying by transfer on receipt (all or the deposit): the code of that transfer, for exactly that amount
  const refNeeded = (pay.kind === "cod" && isTransferMethod(pay.method)) || (pay.kind === "deposit" && isTransferMethod(pay.method));
  const payRef = refNeeded && (refRequired() || ((pay as { refCode?: string | null }).refCode ?? "").trim())
    ? refGuard(() => checkRefFor((pay as { refCode?: string | null }).refCode, prId, pay.kind === "deposit" ? pay.amount : total)) : null;
  if (pay.kind === "prepaid") {
    const p = db.prepare("SELECT pay_status, paid_date, pay_account_id FROM purchase_orders WHERE pr_id = ?").get(prId) as { pay_status: string; paid_date: string | null; pay_account_id: number | null };
    if (p.pay_status !== "paid" || !p.paid_date) throw new PurchasingError("po_not_paid");
    parts = [{ part: { status: "paid", paidDate: p.paid_date, accountId: p.pay_account_id, method: null, dueMode: null, dueDate: null, note: "ชำระล่วงหน้าตามใบสั่งซื้อ" }, amount: "rest" }];
  } else if (pay.kind === "cod" || pay.kind === "petty_cash") {
    parts = [{ part: paidPart(pay.accountId, pay.paidDate, pay.method, pay.kind === "petty_cash"), amount: "rest" }];
  } else if (pay.kind === "credit") {
    const d = dueOf(pay.dueMode, pay.dueDate);
    parts = [{ part: { status: "unpaid", paidDate: null, accountId: null, method: null, dueMode: d.mode, dueDate: d.date, note: "" }, amount: "rest" }];
  } else if (pay.kind === "deposit") {
    if (!(pay.amount > 0) || !(pay.amount < total)) throw new PurchasingError("invalid_item");
    const d = dueOf(pay.dueMode, pay.dueDate);
    parts = [
      { part: { ...paidPart(pay.accountId, pay.paidDate, pay.method, false), note: "มัดจำ/จ่ายแล้วบางส่วน" }, amount: round2(pay.amount) },
      { part: { status: "unpaid", paidDate: null, accountId: null, method: null, dueMode: d.mode, dueDate: d.date, note: "ส่วนที่เหลือค้างชำระ" }, amount: "rest" }
    ];
  } else {
    const u = db.prepare("SELECT display_name FROM users WHERE id = ? AND status NOT IN ('disabled','resigned','terminated')").get((pay as { userId: number }).userId) as { display_name: string } | undefined;
    if (!u) throw new PurchasingError("invalid_account");
    parts = [{ part: { status: "unpaid", paidDate: null, accountId: null, method: null, dueMode: "on_receipt", dueDate: null, note: `สำรองจ่ายโดย ${u.display_name} (ขอเบิกคืน)` }, amount: "rest" }];
  }

  // one ACCOUNTA expense per category; the VAT is shared out by subtotal and the last group takes the rounding. A deposit then walks through the groups paying them in order.
  const bySub = new Map<string, number>();
  for (const c of checked) bySub.set(c.category, round2((bySub.get(c.category) ?? 0) + c.amount));
  if (!bySub.size) bySub.set(cur.category, subtotal);
  let vatLeft = vat;
  const groups = [...bySub.entries()].map(([category, sub], idx, arr) => {
    const share = idx === arr.length - 1 ? round2(vatLeft) : round2(subtotal > 0 ? vat * sub / subtotal : 0);
    vatLeft = round2(vatLeft - share);
    return { category, subtotal: sub, vat: share, total: round2(sub + share) };
  });
  const slices: Array<{ category: string; subtotal: number; vat: number; total: number; part: Part }> = [];
  let firstLeft = parts[0].amount === "rest" ? Infinity : (parts[0].amount as number);
  for (const g of groups) {
    if (parts.length === 1) { slices.push({ ...g, part: parts[0].part }); continue; }
    // two parts: the first is paid up to its amount, the rest belongs to the second
    const paid = round2(Math.min(g.total, Math.max(0, firstLeft)));
    firstLeft = round2(firstLeft - paid);
    const scale = (x: number, part: number) => (g.total > 0 ? round2(x * part / g.total) : 0);
    if (paid > 0) slices.push({ category: g.category, total: paid, subtotal: scale(g.subtotal, paid), vat: round2(paid - scale(g.subtotal, paid)), part: parts[0].part });
    const rest = round2(g.total - paid);
    if (rest > 0) slices.push({ category: g.category, total: rest, subtotal: round2(g.subtotal - scale(g.subtotal, paid)), vat: round2(rest - (g.subtotal - scale(g.subtotal, paid))), part: parts[1].part });
  }

  const branch = db.prepare("SELECT company_id FROM branches WHERE id = ?").get(cur.branchId) as { company_id: number | null } | undefined;
  const expenseIds: number[] = [];
  db.transaction(() => {
    for (const c of checked) db.prepare("UPDATE purchase_request_items SET invoice_unit_price = ?, category = ? WHERE pr_id = ? AND line_no = ?").run(c.price, c.category === cur.category ? null : c.category, prId, c.lineNo);
    db.prepare("UPDATE purchase_orders SET invoice_no = ?, invoice_date = ?, invoice_total = ?, receive_diff_reason = ? WHERE pr_id = ?").run(invoiceNo || null, input.billDate, total, differs ? reason : null, prId);
    // paid in advance and already booked when the payment was recorded: an entry the buyer matched stays as it is; the placeholder we made is replaced by the real bill below
    if (payRow.id) {
      if (payRow.auto) db.prepare("DELETE FROM accounta_expenses WHERE id = ?").run(payRow.id);
      else { expenseIds.push(payRow.id); }
      db.prepare("UPDATE purchase_orders SET pay_expense_id = NULL, pay_expense_auto = 0 WHERE id = ?").run(po.id);
    }
    if (!(payRow.id && !payRow.auto)) slices.forEach((s, si) => {
      const taxDoc = input.hasTaxInvoice && !input.billPending;
      const id = createExpense(viewer.userId, {
        branch_id: cur.branchId, company_id: branch?.company_id ?? null, bill_date: input.billDate, vendor_id: accountaVendorId(vendor), vendor_name: vendor || null,
        doc_type: taxDoc ? "tax_invoice" : "cash_bill", category: s.category,
        description: `${cur.prNo} ${cur.title}${groups.length > 1 ? ` · ${s.category}` : ""}${slices.length > groups.length ? (s.part.status === "paid" ? " · ส่วนที่จ่ายแล้ว" : " · ส่วนที่ค้าง") : ""}`.slice(0, 200),
        amount_total: s.total, has_tax_invoice: taxDoc, vat_amount: input.billPending ? 0 : s.vat, base_amount: input.billPending ? s.total : s.subtotal, awaiting_doc: !!input.billPending,
        payment_status: s.part.status, payment_method: s.part.status === "paid" ? s.part.method : null, paid_date: s.part.paidDate,
        due_date: s.part.status === "unpaid" && s.part.dueMode === "date" ? s.part.dueDate : null, due_mode: s.part.status === "unpaid" ? s.part.dueMode : null,
        invoice_no: invoiceNo || null,
        note: [`รับของจาก ${po.poNo}`, input.billPending ? "ยังไม่ได้รับบิล (รอเอกสาร)" : "", s.part.note, differs ? `ไม่ตรงใบขอซื้อ ${difference >= 0 ? "+" : ""}${difference} บาท: ${reason}` : "", (input.note ?? "").trim()].filter(Boolean).join(" · ").slice(0, 500)
      } as never);
      if (s.part.accountId) db.prepare("UPDATE accounta_expenses SET cash_account_id = ? WHERE id = ?").run(s.part.accountId, id);
      expenseIds.push(id);
      void si;
    });
    for (const id of expenseIds) db.prepare("INSERT OR IGNORE INTO purchase_order_bills (po_id, expense_id, linked_by) VALUES (?, ?, ?)").run(po.id, id, viewer.userId);
    if (payRef) {
      // the code is tied to the paid part of the bill (a deposit has a paid slice and an unpaid one)
      const paidId = (db.prepare(`SELECT id FROM accounta_expenses WHERE id IN (${expenseIds.map(() => "?").join(",")}) AND payment_status = 'paid' ORDER BY id LIMIT 1`).get(...expenseIds) as { id: number } | undefined)?.id ?? expenseIds[0];
      bookRef(payRef.code, paidId);
      db.prepare("UPDATE accounta_expenses SET note = TRIM(COALESCE(note, '') || ' · รหัสโอน ' || ?) WHERE id = ?").run(payRef.code, paidId);
    }
  })();
  refreshClosed(prId);
  return { expenseIds, total, difference };
}

export type LinkedBill = { expenseId: number; billDate: string; vendorName: string; description: string; amount: number; awaitingDoc?: boolean };
export function listLinkedBills(prId: number): LinkedBill[] {
  return (getDb().prepare(`SELECT e.id, e.bill_date, COALESCE(e.vendor_name, '') AS vendor_name, COALESCE(e.description, '') AS description, e.amount_total, COALESCE(e.awaiting_doc, 0) AS awaiting_doc
      FROM purchase_order_bills pb JOIN purchase_orders po ON po.id = pb.po_id JOIN accounta_expenses e ON e.id = pb.expense_id WHERE po.pr_id = ? ORDER BY e.bill_date, e.id`).all(prId) as
    Array<{ id: number; bill_date: string; vendor_name: string; description: string; amount_total: number; awaiting_doc: number }>)
    .map((r) => ({ expenseId: r.id, billDate: r.bill_date, vendorName: r.vendor_name, description: r.description, amount: r.amount_total, awaitingDoc: r.awaiting_doc === 1 }));
}

/** Confirmed, unlinked bills of the same branch and category that could belong to this PR's PO. */
export function listLinkableBills(prId: number): LinkedBill[] {
  const pr = load(prId);
  return (getDb().prepare(`SELECT e.id, e.bill_date, COALESCE(e.vendor_name, '') AS vendor_name, COALESCE(e.description, '') AS description, e.amount_total
      FROM accounta_expenses e WHERE e.branch_id = ? AND e.category = ? AND e.review_status = 'confirmed'
        AND NOT EXISTS (SELECT 1 FROM purchase_order_bills pb WHERE pb.expense_id = e.id)
        AND e.bill_date >= date(?, '-30 days') ORDER BY e.bill_date DESC, e.id DESC LIMIT 60`).all(pr.branchId, pr.category, pr.decidedAt ?? pr.createdAt) as
    Array<{ id: number; bill_date: string; vendor_name: string; description: string; amount_total: number }>)
    .map((r) => ({ expenseId: r.id, billDate: r.bill_date, vendorName: r.vendor_name, description: r.description, amount: r.amount_total }));
}

function refreshClosed(prId: number): void {
  const db = getDb();
  const pr = load(prId);
  const bills = (db.prepare("SELECT COUNT(*) AS n FROM purchase_order_bills pb JOIN purchase_orders po ON po.id = pb.po_id WHERE po.pr_id = ? AND pb.expense_id IS NOT po.pay_expense_id").get(prId) as { n: number }).n;
  if (pr.status === "received" && bills > 0) db.prepare("UPDATE purchase_requests SET status = 'closed', updated_at = datetime('now') WHERE id = ?").run(prId);
  else if (pr.status === "closed" && bills === 0) db.prepare("UPDATE purchase_requests SET status = 'received', updated_at = datetime('now') WHERE id = ?").run(prId);
}

/** Link ACCOUNTA bills to the PO. From then on those bills are the real spend and the PR stops counting as a commitment. */
export function linkBills(prId: number, expenseIds: number[], viewer: Viewer): void {
  const pr = load(prId);
  if (!canActOnBranch(viewer, pr.branchId)) throw new PurchasingError("forbidden");
  if (!["ordered", "received", "closed"].includes(pr.status)) throw new PurchasingError("bad_status");
  const po = getPo(prId); if (!po) throw new PurchasingError("bad_status");
  const db = getDb();
  db.transaction(() => {
    for (const eid of new Set(expenseIds)) {
      const e = db.prepare("SELECT branch_id, review_status FROM accounta_expenses WHERE id = ?").get(eid) as { branch_id: number; review_status: string } | undefined;
      if (!e || e.branch_id !== pr.branchId || e.review_status !== "confirmed") throw new PurchasingError("bill_invalid");
      if (db.prepare("SELECT 1 FROM purchase_order_bills WHERE expense_id = ?").get(eid)) throw new PurchasingError("bill_taken");
      db.prepare("INSERT INTO purchase_order_bills (po_id, expense_id, linked_by) VALUES (?, ?, ?)").run(po.id, eid, viewer.userId);
    }
  })();
  refreshClosed(prId);
}

/** The bill arrived (owner 2026-12-11): take the "รอเอกสาร" tag off an expense booked before its bill — only one linked to this PR. */
export function markBillReceived(prId: number, expenseId: number, viewer: Viewer): void {
  const pr = load(prId);
  if (!canActOnBranch(viewer, pr.branchId)) throw new PurchasingError("forbidden");
  const linked = getDb().prepare("SELECT 1 FROM purchase_order_bills pb JOIN purchase_orders po ON po.id = pb.po_id WHERE po.pr_id = ? AND pb.expense_id = ?").get(prId, expenseId);
  if (!linked) throw new PurchasingError("bill_invalid");
  getDb().prepare("UPDATE accounta_expenses SET awaiting_doc = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(expenseId);
}

export type BillMatch = { placeholderId: number; bill: LinkedBill; exact: boolean; all?: boolean };   // all = the bill covers every "รอเอกสาร" entry of this PR (a receipt split over categories)
const norm = (t: string | null | undefined) => (t ?? "").trim().toLowerCase();
/**
 * The real bills that probably belong to an expense booked "รอเอกสาร" for this PR (owner 2026-12-11): same branch and vendor, not linked to any PO and not itself
 * waiting for a document, amount equal (or within 2%) and dated from a week before the receipt to 60 days after. Best match first.
 */
export function suggestBillMatches(prId: number): BillMatch[] {
  const db = getDb();
  const out: BillMatch[] = [];
  const holders = db.prepare(`SELECT e.id, e.branch_id, e.bill_date, e.vendor_name, e.amount_total FROM purchase_order_bills pb JOIN purchase_orders po ON po.id = pb.po_id JOIN accounta_expenses e ON e.id = pb.expense_id
                               WHERE po.pr_id = ? AND COALESCE(e.awaiting_doc, 0) = 1`).all(prId) as Array<{ id: number; branch_id: number; bill_date: string; vendor_name: string | null; amount_total: number }>;
  // a receipt split over several categories has several entries but ONE supplier bill: match the bill against their sum too
  const groupSum = round2(holders.reduce((t, h) => t + h.amount_total, 0));
  const targets = holders.length > 1 ? [{ ...holders[0], amount_total: groupSum, all: true }, ...holders.map((h) => ({ ...h, all: false }))] : holders.map((h) => ({ ...h, all: false }));
  for (const h of targets) {
    const cands = db.prepare(`SELECT e.id, e.bill_date, COALESCE(e.vendor_name, '') AS vendor_name, COALESCE(e.description, '') AS description, e.amount_total FROM accounta_expenses e
        WHERE e.branch_id = ? AND e.review_status = 'confirmed' AND COALESCE(e.awaiting_doc, 0) = 0 AND e.id != ? AND TRIM(COALESCE(e.vendor_name,'')) != '' AND lower(TRIM(e.vendor_name)) = ?
          AND NOT EXISTS (SELECT 1 FROM purchase_order_bills pb WHERE pb.expense_id = e.id)
          AND e.bill_date BETWEEN date(?, '-7 days') AND date(?, '+60 days') AND ABS(e.amount_total - ?) <= MAX(1.0, ? * 0.02)
        ORDER BY ABS(e.amount_total - ?), e.bill_date LIMIT 5`).all(h.branch_id, h.id, norm(h.vendor_name), h.bill_date, h.bill_date, h.amount_total, h.amount_total, h.amount_total) as
      Array<{ id: number; bill_date: string; vendor_name: string; description: string; amount_total: number }>;
    for (const c of cands) out.push({ placeholderId: h.id, all: h.all || undefined, exact: Math.abs(c.amount_total - h.amount_total) < 0.005, bill: { expenseId: c.id, billDate: c.bill_date, vendorName: c.vendor_name, description: c.description, amount: c.amount_total } });
  }
  return out;
}

/** Pair the real bill with the "รอเอกสาร" entry: the real bill is linked to the PO and takes the place of the entry (which is removed, so the spend is not counted twice). */
export function pairBill(prId: number, placeholderId: number, realId: number, viewer: Viewer): void {
  const pr = load(prId);
  if (!canActOnBranch(viewer, pr.branchId)) throw new PurchasingError("forbidden");
  const po = getPo(prId); if (!po) throw new PurchasingError("bad_status");
  const match = suggestBillMatches(prId).find((m) => m.placeholderId === placeholderId && m.bill.expenseId === realId);
  if (!match) throw new PurchasingError("bill_invalid");
  const db = getDb();
  const gone = match.all
    ? (db.prepare("SELECT e.id FROM purchase_order_bills pb JOIN accounta_expenses e ON e.id = pb.expense_id WHERE pb.po_id = ? AND COALESCE(e.awaiting_doc, 0) = 1").all(po.id) as Array<{ id: number }>).map((r) => r.id)
    : [placeholderId];
  db.transaction(() => {
    for (const id of gone) db.prepare("DELETE FROM purchase_order_bills WHERE po_id = ? AND expense_id = ?").run(po.id, id);
    db.prepare("INSERT INTO purchase_order_bills (po_id, expense_id, linked_by) VALUES (?, ?, ?)").run(po.id, realId, viewer.userId);
    for (const id of gone) db.prepare("DELETE FROM accounta_expenses WHERE id = ? AND COALESCE(awaiting_doc, 0) = 1").run(id);
    db.prepare("UPDATE purchase_orders SET pay_expense_id = NULL, pay_expense_auto = 0 WHERE id = ? AND pay_expense_id IN (" + gone.map(() => "?").join(",") + ")").run(po.id, ...gone);   // the real bill now stands for the advance payment
  })();
  refreshClosed(prId);
}

export function unlinkBill(prId: number, expenseId: number, viewer: Viewer): void {
  const pr = load(prId);
  if (!canActOnBranch(viewer, pr.branchId)) throw new PurchasingError("forbidden");
  const po = getPo(prId); if (!po) throw new PurchasingError("bad_status");
  getDb().prepare("DELETE FROM purchase_order_bills WHERE po_id = ? AND expense_id = ?").run(po.id, expenseId);
  getDb().prepare("UPDATE purchase_orders SET pay_expense_id = NULL, pay_expense_auto = 0 WHERE id = ? AND pay_expense_id = ?").run(po.id, expenseId);
  refreshClosed(prId);
}

// ── Advance payment → ACCOUNTA (owner 2026-12-16) ──
// Recording that a PO was paid in advance either matches an entry the accountant already booked that day, or books a new paid entry (a placeholder waiting for its bill).
// Receiving the goods and importing the bill later reuses that entry instead of booking the payment twice (see importToAccounta).
export type PayCandidate = { expenseId: number; billDate: string; paidDate: string; vendorName: string; description: string; amount: number };
/** Confirmed, paid entries of the PO's branch that no PO owns yet — what an advance payment can be matched to (the page narrows them to the payment date). */
export function listPayCandidates(prId: number): PayCandidate[] {
  const pr = load(prId);
  return (getDb().prepare(`SELECT e.id, e.bill_date, e.paid_date, COALESCE(e.vendor_name, '') AS vendor_name, COALESCE(e.description, '') AS description, e.amount_total
      FROM accounta_expenses e WHERE e.branch_id = ? AND e.review_status = 'confirmed' AND e.payment_status = 'paid' AND e.paid_date IS NOT NULL AND e.paid_date >= date('now', '-45 days')
        AND NOT EXISTS (SELECT 1 FROM purchase_order_bills pb WHERE pb.expense_id = e.id) ORDER BY e.paid_date DESC, e.id DESC LIMIT 120`).all(pr.branchId) as
    Array<{ id: number; bill_date: string; paid_date: string; vendor_name: string; description: string; amount_total: number }>)
    .map((r) => ({ expenseId: r.id, billDate: r.bill_date, paidDate: r.paid_date, vendorName: r.vendor_name, description: r.description, amount: r.amount_total }));
}

// ── Transfer reference codes (owner 2026-12-31) ──
/** Turns a code problem into the purchasing error the API already knows how to show. */
function refGuard<T>(fn: () => T): T { try { return fn(); } catch (e) { if (e instanceof RefError) throw new PurchasingError("transfer_ref", e.message); throw e; } }
export function listTransferRefs(prId: number): TransferRef[] { return refsOfPr(prId); }
/** A code for one transfer of this purchase — only once the PO exists; the codes together may not pass the PO total. */
export function issueTransferRef(prId: number, amount: number, note: string, viewer: Viewer): TransferRef {
  const cur = load(prId);
  if (!canActOnBranch(viewer, cur.branchId)) throw new PurchasingError("forbidden");
  if (cur.status !== "ordered" && cur.status !== "received") throw new PurchasingError("bad_status");
  const po = getPo(prId); if (!po) throw new PurchasingError("bad_status");
  return refGuard(() => issueRef({ prefix: "PO", prId, branchId: cur.branchId, payee: po.vendorName || cur.vendorName, amount, poTotal: po.total, note, userId: viewer.userId }));
}
export function voidTransferRef(refId: number, reason: string, viewer: Viewer): void {
  const r = getDb().prepare("SELECT pr_id FROM transfer_refs WHERE id = ?").get(refId) as { pr_id: number | null } | undefined;
  if (!r?.pr_id) throw new PurchasingError("not_found");
  if (!canActOnBranch(viewer, load(r.pr_id).branchId)) throw new PurchasingError("forbidden");
  refGuard(() => voidRef(refId, reason, viewer.userId));
}
const isTransferMethod = (m: string | null | undefined) => (m ?? "").includes("โอน");

/** Drop the entry the last payment record booked: a placeholder we made is deleted, a matched entry is only released. */
function releasePayEntry(poId: number): void {
  const db = getDb();
  const r = db.prepare("SELECT pay_expense_id AS id, pay_expense_auto AS auto FROM purchase_orders WHERE id = ?").get(poId) as { id: number | null; auto: number } | undefined;
  if (!r?.id) return;
  releaseRefOfExpense(r.id);
  db.prepare("DELETE FROM purchase_order_bills WHERE po_id = ? AND expense_id = ?").run(poId, r.id);
  if (r.auto) db.prepare("DELETE FROM accounta_expenses WHERE id = ? AND COALESCE(awaiting_doc, 0) = 1").run(r.id);
  db.prepare("UPDATE purchase_orders SET pay_expense_id = NULL, pay_expense_auto = 0 WHERE id = ?").run(poId);
}

/** Back to "รอชำระ": the entry booked for the payment goes away (or is released if it was matched). */
export function unpayPo(prId: number, viewer: Viewer): void {
  const cur = load(prId);
  if (!canActOnBranch(viewer, cur.branchId)) throw new PurchasingError("forbidden");
  if (cur.status !== "ordered") throw new PurchasingError("bad_status");
  const po = getPo(prId); if (!po) throw new PurchasingError("bad_status");
  getDb().transaction(() => { releasePayEntry(po.id); setPoPayment(prId, { paid: false }); })();
}

/** Record the advance payment and book it in ACCOUNTA: link `expenseId` (an existing entry paid that day) or, without one, create a paid entry for the whole PO. */
export function payPo(prId: number, a: { paidDate: string; payNote?: string | null; accountId?: number | null; expenseId?: number | null; refCode?: string | null }, viewer: Viewer): { expenseId: number; matched: boolean } {
  const cur = load(prId);
  if (!canActOnBranch(viewer, cur.branchId)) throw new PurchasingError("forbidden");
  if (cur.status !== "ordered") throw new PurchasingError("bad_status");
  const po = getPo(prId); if (!po) throw new PurchasingError("bad_status");
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  if (!realDay(a.paidDate) || a.paidDate > today) throw new PurchasingError("invalid_account");
  const db = getDb();
  let expenseId = 0;
  // an advance payment is one transfer of the whole PO: it needs a code (when the owner switched the rule on), and the code must be for exactly that amount
  const ref = refRequired() || (a.refCode ?? "").trim() ? refGuard(() => checkRefFor(a.refCode, prId, po.total)) : null;
  db.transaction(() => {
    releasePayEntry(po.id);
    setPoPayment(prId, { paid: true, paidDate: a.paidDate, payNote: a.payNote ?? null, accountId: a.accountId ?? null });
    if (a.expenseId) {
      const e = db.prepare("SELECT branch_id, review_status, payment_status, paid_date FROM accounta_expenses WHERE id = ?").get(a.expenseId) as { branch_id: number; review_status: string; payment_status: string; paid_date: string | null } | undefined;
      if (!e || e.branch_id !== cur.branchId || e.review_status !== "confirmed" || e.payment_status !== "paid" || e.paid_date !== a.paidDate
        || db.prepare("SELECT 1 FROM purchase_order_bills WHERE expense_id = ?").get(a.expenseId)) throw new PurchasingError("pay_match_invalid");
      expenseId = a.expenseId;
    } else {
      const vendor = (po.vendorName || cur.vendorName || "").trim();
      const branch = db.prepare("SELECT company_id FROM branches WHERE id = ?").get(cur.branchId) as { company_id: number | null } | undefined;
      expenseId = createExpense(viewer.userId, {
        branch_id: cur.branchId, company_id: branch?.company_id ?? null, bill_date: a.paidDate, vendor_id: accountaVendorId(vendor), vendor_name: vendor || null,
        doc_type: "cash_bill", category: cur.category, description: `${cur.prNo} ${cur.title} · ชำระล่วงหน้า`.slice(0, 200),
        amount_total: po.total, has_tax_invoice: false, vat_amount: 0, base_amount: po.total, awaiting_doc: true,
        payment_status: "paid", payment_method: null, paid_date: a.paidDate, due_date: null, due_mode: null, invoice_no: null,
        note: `ชำระล่วงหน้าตาม ${po.poNo} — ยังไม่ได้รับบิล (รอเอกสาร)${a.payNote ? ` · ${a.payNote}` : ""}`.slice(0, 500)
      } as never);
      if (a.accountId) db.prepare("UPDATE accounta_expenses SET cash_account_id = ? WHERE id = ?").run(a.accountId, expenseId);
    }
    db.prepare("INSERT INTO purchase_order_bills (po_id, expense_id, linked_by) VALUES (?, ?, ?)").run(po.id, expenseId, viewer.userId);
    db.prepare("UPDATE purchase_orders SET pay_expense_id = ?, pay_expense_auto = ? WHERE id = ?").run(expenseId, a.expenseId ? 0 : 1, po.id);
    if (ref) { bookRef(ref.code, expenseId); db.prepare("UPDATE accounta_expenses SET note = TRIM(COALESCE(note, '') || ' · รหัสโอน ' || ?) WHERE id = ?").run(ref.code, expenseId); }
  })();
  return { expenseId, matched: !!a.expenseId };
}

/** Who to tell: every active C-level user and super_admin who has a LINE id. */
export function approverRecipients(): Array<{ userId: number; lineUserId: string | null }> {
  return (getDb().prepare(`SELECT id, line_user_id FROM users WHERE (COALESCE(is_c_level, 0) = 1 OR role = 'super_admin') AND status NOT IN ('disabled','resigned','terminated') AND COALESCE(is_test_account, 0) = 0`).all() as
    Array<{ id: number; line_user_id: string | null }>).map((r) => ({ userId: r.id, lineUserId: r.line_user_id }));
}
export function userLine(userId: number): string | null {
  return (getDb().prepare("SELECT line_user_id FROM users WHERE id = ?").get(userId) as { line_user_id: string | null } | undefined)?.line_user_id ?? null;
}
