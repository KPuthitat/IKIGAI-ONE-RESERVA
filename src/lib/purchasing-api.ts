import { EraseError } from "./purchase-erase";
// Shared helpers for the purchasing (PR/PO + budget) admin route (Next route files may only export handlers).
import { NextResponse } from "next/server";
import { z } from "zod";
import { canModule, getSessionUser, type SessionUser } from "./auth";
import { getDb } from "./db";
import { approvalState, holdsApprovingPosition, positionBranchIds } from "./pr-authority";
import { isApprover, PurchasingError, PURCHASING_ERROR_TH, viewerOf, type Viewer } from "./purchasing";

/** Branch admins with ACCOUNTA access, and every approver (C-level / super_admin) even without the module. */
export function purchasingGate(): { user: SessionUser; viewer: Viewer; positionOnly: boolean } | { error: NextResponse } {
  const user = getSessionUser();
  if (!user) return { error: NextResponse.json({ error: "unauthenticated" }, { status: 401 }) };
  const viewer = viewerOf(user);
  const full = canModule(user, "accounta.manage") || isApprover(viewer);
  // a หัวหน้าสาขา / หัวหน้าแผนก / หัวหน้างาน gets in only to decide the PRs that wait for them (owner 2026-12-09)
  if (!full && !holdsApprovingPosition(user.id)) return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) };
  return { user, viewer, positionOnly: !full };
}
/** A position holder sees a PR only while it waits for them (or after they decided it). */
export function awaitingOrDecidedBy(prId: number, userId: number): boolean {
  const st = approvalState(prId);
  return st.eligible.some((e) => e.id === userId) || st.approvals.some((a) => a.userId === userId);
}

/** The branches this viewer works with: approvers see the company's branches, an admin only their own. */
export function visibleBranches(user: SessionUser, viewer: Viewer): Array<{ id: number; name: string }> {
  const db = getDb();
  if (isApprover(viewer)) return db.prepare("SELECT id, name FROM branches ORDER BY display_order, name").all() as Array<{ id: number; name: string }>;
  // a staff member keying PRs under today's supervisor acknowledgement works with that branch too (owner 2027-01-02: the branch list was empty for them)
  const ids = [...new Set([...(canModule(user, "accounta.manage") ? viewer.adminBranchIds : []), ...positionBranchIds(user.id), ...(viewer.delegatedBranchIds ?? [])])];
  if (ids.length === 0) return [];
  return db.prepare(`SELECT id, name FROM branches WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY display_order, name`).all(...ids) as Array<{ id: number; name: string }>;
}

const Item = z.object({ description: z.string().max(200), qty: z.number().positive().max(1_000_000), unit: z.string().max(20).optional(), unit_price: z.number().min(0).max(100_000_000), inventa_item_id: z.number().int().positive().nullable().optional() });
export const PrBody = z.object({
  id: z.number().int().positive().optional(),
  branch_id: z.number().int().positive(), category: z.string().min(1).max(200), title: z.string().min(1).max(200),
  reason: z.string().max(2000).optional(), needed_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  vendor_id: z.number().int().positive().nullable().optional(), vendor_name: z.string().max(200).optional(),
  vat_rate: z.number().optional(), pay_terms: z.enum(["advance", "cod", "credit", "cycle"]).nullable().optional(), credit_days: z.number().int().min(1).max(365).nullable().optional(), vat_amount: z.number().min(0).max(100_000_000).nullable().optional(), over_budget_reason: z.string().max(1000).optional(), memo_skip_reason: z.string().max(500).optional(), pay_account_id: z.number().int().positive().nullable().optional(), department: z.string().max(100).optional(), items: z.array(Item).max(100).default([]),
  lump_amount: z.number().positive().max(100_000_000).nullable().optional(), lump_note: z.string().max(1000).optional()
});

export const Body = z.object({
  action: z.enum(["issue_ref", "void_ref", "set_ref_required", "save_pr", "send_line", "po_pay", "po_terms", "import_accounta", "submit", "decide", "reopen", "cancel", "erase_test", "renumber", "issue_po", "receive", "link_bills", "unlink_bill", "set_budget", "set_memo_skip", "receive_check", "bill_received", "pair_bill", "po_send", "assign", "add_account", "set_account_nickname", "edit_items"]),
  pr: PrBody.optional(),
  id: z.number().int().positive().optional(),
  ids: z.array(z.number().int().positive()).max(30).optional(),
  po_paid: z.boolean().optional(),
  po_paid_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  po_pay_note: z.string().max(200).optional(),
  po_pay_account: z.number().int().positive().optional(),
  po_match_expense: z.number().int().positive().optional(),
  po_ref_code: z.string().max(20).optional(),
  ref_amount: z.number().positive().max(1_000_000_000).optional(), ref_note: z.string().max(200).optional(), ref_id: z.number().int().positive().optional(), ref_reason: z.string().max(200).optional(), ref_on: z.boolean().optional(),
  imp: z.object({
    bill_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), bill_pending: z.boolean().optional(), has_tax_invoice: z.boolean(), invoice_no: z.string().max(60).optional(), note: z.string().max(500).optional(), diff_reason: z.string().max(500).optional(),
    lines: z.array(z.object({ line_no: z.number().int().positive(), unit_price: z.number().min(0).max(100_000_000), category: z.string().max(80).nullable().optional() })).max(100),
    payment: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("prepaid") }),
      z.object({ kind: z.enum(["cod", "petty_cash"]), account_id: z.number().int().positive().nullable().optional(), paid_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), method: z.string().max(60).nullable().optional(), ref_code: z.string().max(20).nullable().optional() }),
      z.object({ kind: z.literal("credit"), due_mode: z.enum(["on_receipt", "cycle", "date"]), due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() }),
      z.object({ kind: z.literal("deposit"), amount: z.number().positive(), account_id: z.number().int().positive().nullable().optional(), paid_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), method: z.string().max(60).nullable().optional(), ref_code: z.string().max(20).nullable().optional(), due_mode: z.enum(["on_receipt", "cycle", "date"]), due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() }),
      z.object({ kind: z.literal("staff_advance"), user_id: z.number().int().positive() })
    ])
  }).optional(),
  po_terms: z.enum(["advance", "cod", "credit", "cycle"]).nullable().optional(),
  po_credit_days: z.number().int().min(0).max(365).optional(),
  to_hod: z.boolean().optional(),
  cancel_reason: z.string().max(200).optional(),
  seq: z.number().int().min(1).max(9999).optional(), renumber_codes: z.boolean().optional(),
  recv_vat: z.number().min(0).max(100_000_000).nullable().optional(),
  recv_lines: z.array(z.object({ line_no: z.number().int().positive(), qty: z.number().min(0).max(1_000_000), unit_price: z.number().min(0).max(100_000_000) })).max(100).optional(),
  receive: z.object({
    note: z.string().max(500).optional(),
    lines: z.array(z.object({ line_no: z.number().int().positive(), qty: z.number().min(0).max(1_000_000), unit_price: z.number().min(0).max(100_000_000) })).max(100),
    invoice_no: z.string().max(60).optional(), invoice_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), has_tax_invoice: z.boolean(),
    payment_status: z.enum(["paid", "unpaid"]), payment_method: z.string().max(80).nullable().optional(), paid_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    due_mode: z.enum(["on_receipt", "cycle", "date"]).nullable().optional(), due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), diff_reason: z.string().max(500).optional(), bill_pending: z.boolean().optional()
  }).optional(),
  then_submit: z.boolean().optional(),
  edit_items: z.array(Item).max(100).optional(), edit_vat: z.number().min(0).max(100_000_000).nullable().optional(),
  assign_category: z.string().max(200).optional(), assign_account: z.number().int().positive().nullable().optional(),
  acct_name: z.string().max(80).optional(), acct_bank: z.string().max(80).optional(), acct_no: z.string().max(40).optional(), acct_type: z.string().max(40).optional(), acct_nickname: z.string().max(40).optional(), acct_id: z.number().int().positive().optional(),   // save_pr that is about to be submitted: no "new draft" card
  approve: z.boolean().optional(), as_position: z.enum(["top", "exec", "am", "bh", "dh", "sup"]).optional(), memo_skip_reason: z.string().max(500).optional(), note: z.string().max(1000).optional(), pin: z.string().optional(),
  expected_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), vendor_name: z.string().max(200).optional(),
  expense_ids: z.array(z.number().int().positive()).max(50).optional(), expense_id: z.number().int().positive().optional(), real_expense_id: z.number().int().positive().optional(),
  year: z.number().int().min(2000).max(2100).optional(), budget: z.array(z.object({ branch_id: z.number().int().positive(), category: z.string(), amount: z.number().min(0).max(1_000_000_000) })).max(300).optional()
});

export function purchasingError(e: unknown) {
  if (e instanceof PurchasingError) {
    const status = e.code === "not_found" ? 404 : e.code === "forbidden" ? 403 : e.code === "bad_status" ? 409 : 400;
    return NextResponse.json({ error: e.code, message: (e.code === "compare_required" || e.code === "transfer_ref") && e.detail ? (e.code === "transfer_ref" ? e.detail : `${PURCHASING_ERROR_TH[e.code]}: ${e.detail}`) : PURCHASING_ERROR_TH[e.code] }, { status });
  }
  if (e instanceof EraseError) return NextResponse.json({ error: e.code, message: e.message }, { status: e.code === "not_found" ? 404 : 400 });
  throw e;
}
