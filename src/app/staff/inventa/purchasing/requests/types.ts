export type Kind = "opex" | "capex";
export type PrStatus = "draft" | "submitted" | "approved" | "rejected" | "ordered" | "received" | "closed" | "cancelled";
export type Usage = { branchId: number; category: string; kind: Kind; budget: number; actual: number; committed: number; remaining: number; derived?: boolean; scope?: "year" | "month"; ym?: string; calc?: { forecast: number; forecastSource: string; pct: number; mtd: number } };
export type Pr = {
  id: number; prNo: string; branchId: number; branchName: string; kind: Kind; category: string; title: string; reason: string; neededDate: string | null;
  status: PrStatus; vendorId: number | null; vendorName: string; vatRate: number; subtotal: number; vatAmount: number; total: number; payTerms?: "advance" | "cod" | "credit" | "cycle" | null; creditDays?: number | null;
  lineSentAt?: string | null; overBudget: boolean; overBudgetReason: string; requestedBy: number; requestedByName: string; submittedAt: string | null;
  decidedBy: number | null; decidedByName: string | null; decidedAt: string | null; decisionNote: string; createdAt: string; poNo: string | null;
  payAccountId: number | null; payAccountName: string | null; memoId: number | null; delegatedFor?: number | null; delegatedForName?: string | null; memoSkipReason?: string; department?: string; lumpSum?: boolean; lumpNote?: string;
};
export type Item = { lineNo: number; description: string; qty: number; unit: string; unitPrice: number; amount: number; inventaItemId?: number | null; category?: string | null; receivedQty?: number | null; invoiceUnitPrice?: number | null };
export type Bill = { expenseId: number; billDate: string; vendorName: string; description: string; amount: number; awaitingDoc?: boolean };
export type Po = { poNo: string; vendorName: string; total: number; expectedDate: string | null; note: string; issuedAt: string; receivedAt: string | null; receiveNote: string; stockAppliedAt: string | null; invoiceNo?: string | null; invoiceDate?: string | null; invoiceTotal?: number | null; receiveDiffReason?: string | null };
export type Overview = {
  year: number; activeBranchId?: number | null; me: { userId: number; isApprover: boolean; isSuperAdmin?: boolean; adminBranchIds: number[]; delegatedBranchIds?: number[]; positionOnly?: boolean };
  branches: Array<{ id: number; name: string }>; departments?: Record<number, string[]>; phrases?: Record<number, { titles: string[]; reasons: string[] }>; vendors: Record<number, Array<{ id: number; name: string; creditDays?: number | null }>>;
  categories: Array<{ name: string; kind: Kind }>; catScope?: import("@/lib/category-scope").CategoryScopeData; usage: Usage[]; prs: Pr[];
  accounts: Array<{ id: number; name: string; last4: string | null; purpose: string | null }>;
  /** The prepared text for "why no Memo" (owner 2026-12-08). */
  memoSkipDefault?: string;
  /** categories whose budget is computed from the plan percent (not typed): shown read-only in the budget dialog */
  derivedCategories?: string[];
};
export type Authority = { rule: string; ruleText: string; approved: boolean; approveCount: number; remainingText: string;
  approvals: Array<{ userId: number; name: string; decision: "approve" | "reject"; note: string; at: string; top: boolean; asPosition?: string | null; asText?: string }>; eligible: Array<{ id: number; name: string }>;
  ruleSource?: "tier" | "reserve" | "over_quota" | "fund"; department?: string; myCapacities?: string[] };
export type Fund = { received: number; committed: number; remaining: number; over: boolean; shortBy: number } | null;
export type Detail = { editLock?: string | null; edits?: Array<{ id: number; editedByName: string; note: string; fields?: string; oldTotal: number; newTotal: number; createdAt: string; before: Item[]; after: Item[] }>; transferRefs?: import("./TransferRefs").TRef[]; refRequired?: boolean; boxes?: Array<{ category: string; kind: Kind; budget: number; remaining: number; scope: "month" | "year"; hasBudget: boolean }>; categories?: string[]; cashAccounts?: Array<{ id: number; name: string }>; payees?: Array<{ id: number; name: string }>; accounts?: Array<{ id: number; name: string; nickname?: string | null; last4: string | null; purpose: string | null; bank?: string | null; type?: string | null }>; paymentMethods?: string[]; flow?: import("@/lib/purchase-flow").Flow; authority: Authority; fund: Fund; pr: Pr; items: Item[]; po: Po | null; bills: Bill[]; matches?: Array<{ placeholderId: number; exact: boolean; bill: Bill }>; poShare?: { url: string | null; hasGroup: boolean; sentAt: string | null; payStatus?: string; paidDate?: string | null; payNote?: string | null; payAccountId?: number | null } | null; itemCosts?: Record<number, { name: string; unitCost: number | null; avgCost: number | null; onHand: number }>; payCandidates?: Array<{ expenseId: number; billDate: string; paidDate: string; vendorName: string; description: string; amount: number }>; linkable: Bill[]; impact: { usage: Usage; afterRemaining: number; over: boolean; quota?: { monthBudget: number; spent: number; remaining: number; over: boolean; mainPct?: number; ceilingPct?: number; dayBudget?: number; daySpent?: number; dayOver?: boolean; day?: string; paceBudget?: number; paceOver?: boolean; daysLeft?: number; perDayLeft?: number } | null; parts?: Array<{ category: string; share: number; afterRemaining: number; over: boolean; usage: Usage }> } };

export const STATUS: Record<PrStatus, { label: string; cls: string }> = {
  draft: { label: "ร่าง", cls: "tag-mute" }, submitted: { label: "รออนุมัติ", cls: "tag-warn" }, approved: { label: "อนุมัติแล้ว", cls: "tag-ok" },
  rejected: { label: "ไม่อนุมัติ", cls: "tag-bad" }, ordered: { label: "สั่งซื้อแล้ว", cls: "tag-info" }, received: { label: "รับของแล้ว", cls: "tag-info" },
  closed: { label: "ปิดแล้ว", cls: "tag-ok" }, cancelled: { label: "ยกเลิก", cls: "tag-mute" }
};
export const KIND_LABEL: Record<Kind, string> = { opex: "ค่าใช้จ่ายดำเนินงาน (OPEX)", capex: "รายจ่ายลงทุน (CAPEX)" };

export async function api<T = Record<string, unknown>>(url: string, init?: { method: string; body: unknown }): Promise<{ ok: boolean; j: T & { message?: string; error?: string } }> {
  const r = await fetch(url, init ? { method: init.method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) } : { cache: "no-store" });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, j };
}

/** The three steps of the purchase flow, each with its own menu and page (owner 2026-12-11): ใบขอซื้อ → ใบสั่งซื้อ → บันทึกรับสินค้า. */
export type View = "pr" | "po" | "gr";
