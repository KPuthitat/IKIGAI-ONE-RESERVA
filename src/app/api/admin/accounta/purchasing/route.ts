import { listPaymentMethods } from "@/lib/accounta-db";
import { hasExplicitPct, planKeyOfCategory } from "@/lib/budget-plan";
import { NextResponse } from "next/server";
import { getDb, logPersonaAction } from "@/lib/db";
import { verifyAdminPin } from "@/lib/admin-pin";
import { listCategories, categoryScope } from "@/lib/accounta-db";
import { approvalState, capacitiesFor, departmentsOf } from "@/lib/pr-authority";
import { buildFlow } from "@/lib/purchase-flow";
import { fundWarning } from "@/lib/funding";
import { listBankAccounts } from "@/lib/bank-recon";
import { refRequired, setRefRequired } from "@/lib/transfer-refs";
import { CAPEX_CATEGORY_NAME } from "@/lib/accounta";
import { noticeFlex, pushIndividually } from "@/lib/special-duty-notify";
import {
  approverRecipients, editPr, editLock, listPrEdits, issueTransferRef, voidTransferRef, listTransferRefs, budgetImpact, payPo, unpayPo, listPayCandidates, cancelPr, createPr, decidePr, memoSkipDefault, receiveWithInvoice, importToAccounta, type ImportPayment, setMemoSkipReason, getPo, getPr, isApprover, issuePo, linkBills, listItems, listLinkableBills, listLinkedBills, listPrs, markBillReceived,
  receivePo, monthlyUsageOf, assignPr, addPayAccount, setPayAccountNickname, budgetBoxes, reopenPr, pairBill, suggestBillMatches, itemCostInfo, setBudget, submitPr, unlinkBill, updatePr, usageTable, userLine, type PrInput, type PrRow
, settleApprovedPrs } from "@/lib/purchasing";
import { awaitingOrDecidedBy, Body, purchasingError, purchasingGate, visibleBranches } from "@/lib/purchasing-api";
import { sendPoToSupplier, supplierGroupOf, supplierPoUrl } from "@/lib/purchase-po-doc";
import { sendPrsToGroup } from "@/lib/pr-group-card";
import { eraseTestPurchase, renumberPurchase } from "@/lib/purchase-erase";
import { notifyApprovers, notifyHodPoIssued } from "@/lib/purchase-notify";

// Executive purchasing console (owner 2026-10-27): OPEX/CAPEX budgets and PR → approval → PO → receiving → ACCOUNTA bills.
//   GET  ?year=YYYY            → budgets vs spend, PR list, who the viewer is
//   GET  ?id=<prId>            → one PR with items, PO, linked bills, budget impact
//   POST {action, ...}         → save_pr | submit | decide | reopen | cancel | issue_po | receive | link_bills | unlink_bill | set_budget

const SEND_ERR: Record<string, string> = { nothing_to_send: "ไม่มีใบขอซื้อที่ส่งได้ (ส่งได้เฉพาะใบร่างและใบที่รออนุมัติ)", no_line: "ยังไม่ได้ตั้งค่าไลน์", no_group: "ยังไม่ได้ตั้งกลุ่มไลน์จัดซื้อของสาขา", push_failed: "ส่งเข้ากลุ่มไลน์ไม่สำเร็จ" };
const baseUrl = () => (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");
const fmt = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The titles and reasons this branch keys most often (last 180 days), so a request can be started with one tap instead of typing (owner 2026-12-12). */
function phrasesFor(ids: number[]): Record<number, { titles: string[]; reasons: string[] }> {
  const db = getDb();
  const out: Record<number, { titles: string[]; reasons: string[] }> = {};
  const top = (b: number, col: "title" | "reason") => (db.prepare(`SELECT TRIM(${col}) AS t, COUNT(*) AS n FROM purchase_requests WHERE branch_id = ? AND TRIM(COALESCE(${col},'')) != '' AND length(TRIM(${col})) <= 120 AND created_at >= date('now','-180 days') GROUP BY TRIM(${col}) ORDER BY n DESC, MAX(id) DESC LIMIT 8`).all(b) as Array<{ t: string }>).map((r) => r.t);
  for (const b of ids) out[b] = { titles: top(b, "title"), reasons: top(b, "reason") };
  return out;
}

export async function GET(req: Request) {
  const g = purchasingGate(); if ("error" in g) return g.error;
  try { settleApprovedPrs(); } catch { /* the page still opens */ }
  const q = new URL(req.url).searchParams;
  const branches = visibleBranches(g.user, g.viewer);
  const ids = branches.map((b) => b.id);

  // The month's budget for COG / COL (forecast sales × goal % − spent so far − open PRs), for the live "Budget impact" box of the PR form.
  if (q.get("monthly") === "1") {
    const b = Number(q.get("branch_id")), ymq = q.get("ym") ?? "";
    if (!ids.includes(b) || !/^\d{4}-\d{2}$/.test(ymq)) return NextResponse.json({ ok: true, usage: null });
    return NextResponse.json({ ok: true, usage: monthlyUsageOf(b, q.get("category") ?? "", ymq) });
  }

  const prId = Number(q.get("id"));
  if (prId) {
    const pr = getPr(prId);
    if (!pr || !ids.includes(pr.branchId) || (g.positionOnly && !awaitingOrDecidedBy(prId, g.user.id))) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ ok: true, flow: buildFlow({ prId }), authority: { ...approvalState(prId), myCapacities: pr.status === "submitted" ? capacitiesFor(g.user.id, approvalState(prId).rule, pr.branchId, pr.total, pr.department || null) : [] }, fund: fundWarning({ id: prId, payAccountId: pr.payAccountId, total: pr.total }), pr, items: listItems(prId), edits: listPrEdits(prId), editLock: editLock(prId), po: getPo(prId), transferRefs: listTransferRefs(prId), refRequired: refRequired(), poShare: getPo(prId) ? { url: supplierPoUrl(prId), hasGroup: !!supplierGroupOf(prId), payStatus: ((getDb().prepare("SELECT pay_status AS s FROM purchase_orders WHERE pr_id = ?").get(prId) as { s: string | null } | undefined)?.s ?? "pending"), paidDate: ((getDb().prepare("SELECT paid_date AS s FROM purchase_orders WHERE pr_id = ?").get(prId) as { s: string | null } | undefined)?.s ?? null), payNote: ((getDb().prepare("SELECT pay_note AS s FROM purchase_orders WHERE pr_id = ?").get(prId) as { s: string | null } | undefined)?.s ?? null), payAccountId: ((getDb().prepare("SELECT pay_account_id AS s FROM purchase_orders WHERE pr_id = ?").get(prId) as { s: number | null } | undefined)?.s ?? null), sentAt: (getDb().prepare("SELECT supplier_sent_at AS t FROM purchase_orders WHERE pr_id = ?").get(prId) as { t: string | null } | undefined)?.t ?? null } : null, itemCosts: itemCostInfo(prId), boxes: budgetBoxes(pr.branchId, (pr.neededDate ?? pr.createdAt).slice(0, 7)), accounts: listBankAccounts().map((a) => ({ id: a.id, name: a.name, nickname: a.nickname ?? null, last4: a.accountLast4, purpose: a.purpose, bank: a.bankName, type: a.accountType ?? null })), bills: listLinkedBills(prId), matches: suggestBillMatches(prId), payCandidates: pr.status === "ordered" ? listPayCandidates(prId) : [], linkable: ["ordered", "received", "closed"].includes(pr.status) ? listLinkableBills(prId) : [], impact: budgetImpact(pr), paymentMethods: listPaymentMethods().map((m) => m.name), categories: listCategories().map((c) => c.name), cashAccounts: (getDb().prepare("SELECT id, name FROM accounta_cash_accounts WHERE type = 'cash' AND active = 1 ORDER BY sort_order, name").all() as Array<{ id: number; name: string }>), payees: (getDb().prepare("SELECT DISTINCT u.id, u.display_name AS name FROM users u JOIN user_branches ub ON ub.user_id = u.id AND ub.branch_id = ? WHERE u.status NOT IN ('disabled','resigned','terminated') AND COALESCE(u.is_test_account,0) = 0 AND u.role IN ('staff','admin') ORDER BY u.display_name").all(pr.branchId) as Array<{ id: number; name: string }>) });
  }

  const year = Number(q.get("year")) || new Date(Date.now() + 7 * 3600_000).getUTCFullYear();
  const db = getDb();
  const vendors: Record<number, Array<{ id: number; name: string; creditDays: number | null }>> = {};
  for (const v of db.prepare(`SELECT id, branch_id, name, v_credit_days FROM inventa_suppliers WHERE active = 1 AND branch_id IN (${ids.map(() => "?").join(",") || "NULL"}) ORDER BY name COLLATE NOCASE`).all(...ids) as Array<{ id: number; branch_id: number; name: string; v_credit_days: number | null }>)
    (vendors[v.branch_id] ??= []).push({ id: v.id, name: v.name, creditDays: v.v_credit_days });
  return NextResponse.json({
    ok: true, year, activeBranchId: g.user.activeBranchId ?? null,
    me: { userId: g.user.id, isApprover: isApprover(g.viewer), isSuperAdmin: g.user.role === "super_admin", adminBranchIds: g.viewer.adminBranchIds, delegatedBranchIds: g.viewer.delegatedBranchIds ?? [], positionOnly: g.positionOnly },
    branches, vendors, phrases: phrasesFor(ids), departments: Object.fromEntries(ids.map((i) => [i, departmentsOf(i)])),
    accounts: listBankAccounts().map((a) => ({ id: a.id, name: a.name, nickname: a.nickname ?? null, last4: a.accountLast4, purpose: a.purpose, bank: a.bankName, type: a.accountType ?? null })),
    categories: listCategories().map((c) => ({ name: c.name, kind: c.name === CAPEX_CATEGORY_NAME ? "capex" : "opex" })), catScope: categoryScope(),
    usage: g.positionOnly ? [] : usageTable(year, ids),
    prs: g.positionOnly ? listPrs({ branchIds: ids, year }).filter((r) => r.status === "submitted" && awaitingOrDecidedBy(r.id, g.user.id)) : listPrs({ branchIds: ids, year }),
    memoSkipDefault: memoSkipDefault(),
    derivedCategories: derivedCategoryNames(year, ids)
  });
}

/** One approval is in but the rule is not met yet: the purchasing group and the levels set to be notified are told who is still needed. */
function notifyRemaining(pr: PrRow) {
  const st = approvalState(pr.id);
  notifyApprovers(pr, { remaining: { approved: st.approveCount, text: st.remainingText } });
}
function notifyRequester(pr: PrRow) {
  const approved = pr.status === "approved" || pr.status === "ordered";
  const lines = [`${pr.prNo} · ${pr.title}`, `ยอดรวม ฿${fmt(pr.total)}`, ...(pr.decisionNote ? [`หมายเหตุ: ${pr.decisionNote}`] : []), ...(pr.status === "ordered" ? ["ออกใบสั่งซื้อให้แล้ว — ได้ของแล้วกดรับของ/ตัดเข้าบัญชีได้เลย (แม้ยังไม่ได้บิล)"] : approved ? ["ออกใบสั่งซื้อได้เลย"] : [])];
  pushIndividually([userLine(pr.requestedBy)], noticeFlex({ title: approved ? "ใบขอซื้อได้รับอนุมัติ" : "ใบขอซื้อไม่ได้รับอนุมัติ", lines, url: `${baseUrl()}/staff/inventa/purchasing/requests?pr=${pr.id}`, button: "เปิดดู" }))
    .catch((e) => console.error("purchasing notify requester", e));
}

/** The requester (when somebody else edited) is told what changed and why. */
function notifyEdited(pr: PrRow, oldTotal: number, note: string, byName: string, fields: string[], toUserId: number | null) {
  if (toUserId == null) return;
  const lines = [`${pr.prNo} · ${pr.title}`, oldTotal !== pr.total ? `ยอดเดิม ฿${fmt(oldTotal)} → ยอดใหม่ ฿${fmt(pr.total)}` : `ยอดรวม ฿${fmt(pr.total)}`, ...(fields.length ? [`แก้ไข: ${fields.join(", ")}`] : []), ...(byName ? [`แก้ไขโดย ${byName}`] : []), `เหตุผล: ${note}`];
  pushIndividually([userLine(toUserId)], noticeFlex({ title: "ใบขอซื้อถูกแก้ไข", lines, url: `${baseUrl()}/staff/inventa/purchasing/requests?pr=${pr.id}`, button: "เปิดดูรายการที่แก้ไข" }))
    .catch((e) => console.error("purchasing notify edited", e));
}

export async function POST(req: Request) {
  const g = purchasingGate(); if ("error" in g) return g.error;
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  const d = p.data; const v = g.viewer;
  if (g.positionOnly && d.action !== "decide") return NextResponse.json({ error: "forbidden", message: "ตำแหน่งนี้ใช้ได้เฉพาะพิจารณาใบขอซื้อที่รอท่านอนุมัติ" }, { status: 403 });
  const pinOk = (): NextResponse | null => {
    const c = verifyAdminPin(g.user.id, (d.pin ?? "").trim());
    return c.ok ? null : NextResponse.json({ error: c.reason, message: c.reason === "no_pin" ? "ยังไม่ได้ตั้ง PIN" : "PIN ไม่ถูกต้อง" }, { status: 401 });
  };
  try {
    switch (d.action) {
      case "save_pr": {
        if (!d.pr) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const i: PrInput = { branchId: d.pr.branch_id, category: d.pr.category, title: d.pr.title, reason: d.pr.reason, neededDate: d.pr.needed_date ?? null,
          vendorId: d.pr.vendor_id ?? null, vendorName: d.pr.vendor_name, vatRate: d.pr.vat_rate, vatAmount: d.pr.vat_amount ?? null, payTerms: d.pr.pay_terms ?? null, creditDays: d.pr.credit_days ?? null, overBudgetReason: d.pr.over_budget_reason, memoSkipReason: d.pr.memo_skip_reason, payAccountId: d.pr.pay_account_id ?? null, department: d.pr.department, items: d.pr.items, lumpSum: d.pr.lump_amount ? { amount: d.pr.lump_amount, note: d.pr.lump_note ?? "" } : null };
        const existing = d.pr.id ? getPr(d.pr.id) : null;
        if (existing && existing.status !== "draft") {
          // Everything may still be edited until it is paid (owner 2027-01-02): reason required, logged, the other side told.
          const res = editPr(existing.id, i, d.pr.edit_note ?? "", v);
          notifyEdited(res.pr, res.oldTotal, d.pr.edit_note ?? "", g.user.display_name ?? "", res.fields, existing.requestedBy === g.user.id ? null : existing.requestedBy);
          if (res.pr.status === "submitted") notifyApprovers(res.pr);   // the signatures were cleared: the levels that may sign are asked again
          logPersonaAction(g.user.id, "purchasing.pr.edit", existing.id);
          return NextResponse.json({ ok: true, id: existing.id, impact: budgetImpact(getPr(existing.id)!) });
        }
        const id = d.pr.id ? (updatePr(d.pr.id, i, v), d.pr.id) : createPr(i, v);
        logPersonaAction(g.user.id, d.pr.id ? "purchasing.pr.update" : "purchasing.pr.create", id);
        return NextResponse.json({ ok: true, id, impact: budgetImpact(getPr(id)!) });
      }
      case "send_line": {
        if (!d.ids?.length) return NextResponse.json({ error: "invalid_body", message: "เลือกใบขอซื้ออย่างน้อย 1 ใบ" }, { status: 400 });
        const res = await sendPrsToGroup(d.ids, { allowed: (p) => visibleBranches(g.user, g.viewer).some((b) => b.id === p.branchId) && !g.positionOnly });
        if (!res.ok) return NextResponse.json({ error: res.error, message: SEND_ERR[res.error] + (res.noGroup?.length ? ` (${res.noGroup.join(", ")})` : "") }, { status: 409 });
        logPersonaAction(g.user.id, "purchasing.pr.send_line", d.ids[0]);
        return NextResponse.json({ ok: true, sent: res.sent, groups: res.groups, skipped: res.skipped, noGroup: res.noGroup });
      }
      case "submit": {
        if (!d.id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const pr = submitPr(d.id, v); notifyApprovers(pr);
        logPersonaAction(g.user.id, "purchasing.pr.submit", d.id);
        return NextResponse.json({ ok: true, overBudget: pr.overBudget });
      }
      case "decide": {
        if (!d.id || d.approve === undefined) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        if (d.approve) { const bad = pinOk(); if (bad) return bad; }   // approving spends money: PIN
        const pr = decidePr(d.id, d.approve, d.note ?? "", v, d.as_position ?? null);
        if (pr.status === "submitted") notifyRemaining(pr); else notifyRequester(pr);   // still waiting for the rule: tell the executives who may still approve
        logPersonaAction(g.user.id, d.approve ? "purchasing.pr.approve" : "purchasing.pr.reject", d.id);
        return NextResponse.json({ ok: true, status: pr.status });
      }
      case "assign": {
        if (!d.id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const pr = assignPr(d.id, { category: d.assign_category ?? null, ...(d.assign_account !== undefined ? { payAccountId: d.assign_account } : {}) }, v);
        logPersonaAction(g.user.id, "purchasing.pr.assign", d.id);
        return NextResponse.json({ ok: true, impact: budgetImpact(pr) });
      }
      case "add_account": {
        const accountId = addPayAccount({ name: d.acct_name ?? "", nickname: d.acct_nickname, bankName: d.acct_bank, accountNo: d.acct_no, accountType: d.acct_type }, v);
        logPersonaAction(g.user.id, "purchasing.account.add", accountId);
        return NextResponse.json({ ok: true, id: accountId, accounts: listBankAccounts().map((a) => ({ id: a.id, name: a.name, nickname: a.nickname ?? null, last4: a.accountLast4, purpose: a.purpose, bank: a.bankName, type: a.accountType ?? null })) });
      }
      case "set_account_nickname": {
        if (!d.acct_id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        setPayAccountNickname(d.acct_id, d.acct_nickname ?? "", v);
        logPersonaAction(g.user.id, "purchasing.account.nickname", d.acct_id);
        return NextResponse.json({ ok: true, accounts: listBankAccounts().map((a) => ({ id: a.id, name: a.name, nickname: a.nickname ?? null, last4: a.accountLast4, purpose: a.purpose, bank: a.bankName, type: a.accountType ?? null })) });
      }
      case "set_memo_skip": {
        if (!d.id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        setMemoSkipReason(d.id, d.memo_skip_reason ?? "", v);
        logPersonaAction(g.user.id, "purchasing.pr.memo_skip", d.id);
        return NextResponse.json({ ok: true });
      }
      case "reopen": if (!d.id) return NextResponse.json({ error: "invalid_body" }, { status: 400 }); reopenPr(d.id, v); return NextResponse.json({ ok: true });
      case "cancel": if (!d.id) return NextResponse.json({ error: "invalid_body" }, { status: 400 }); cancelPr(d.id, v, d.cancel_reason); logPersonaAction(g.user.id, d.cancel_reason ? "purchasing.pr.cancel_with_reason" : "purchasing.pr.cancel", d.id); return NextResponse.json({ ok: true });
      case "issue_po": {
        if (!d.id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const po = issuePo(d.id, { expectedDate: d.expected_date ?? null, note: d.note, vendorName: d.vendor_name }, v);
        logPersonaAction(g.user.id, "purchasing.po.issue", d.id);
        { const prRow = getPr(d.id); if (prRow) notifyHodPoIssued(prRow, po.poNo); }
        return NextResponse.json({ ok: true, poNo: po.poNo });
      }
      case "receive": if (!d.id) return NextResponse.json({ error: "invalid_body" }, { status: 400 }); const rc = receivePo(d.id, d.note ?? "", v, d.recv_lines?.map((l) => ({ lineNo: l.line_no, qty: l.qty, unitPrice: l.unit_price })), d.recv_vat ?? null); logPersonaAction(g.user.id, "purchasing.po.receive", d.id); if (rc.stockLines) logPersonaAction(g.user.id, "purchasing.po.stock_in", d.id); return NextResponse.json({ ok: true, stockLines: rc.stockLines });
      case "receive_check": {
        if (!d.id || !d.receive) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const r = d.receive;
        const out = receiveWithInvoice(d.id, { note: r.note, lines: r.lines.map((l) => ({ lineNo: l.line_no, qty: l.qty, unitPrice: l.unit_price })), invoiceNo: r.invoice_no, invoiceDate: r.invoice_date, hasTaxInvoice: r.has_tax_invoice,
          paymentStatus: r.payment_status, paymentMethod: r.payment_method ?? null, paidDate: r.paid_date ?? null, dueMode: r.due_mode ?? null, dueDate: r.due_date ?? null, diffReason: r.diff_reason, billPending: !!r.bill_pending }, v);
        logPersonaAction(g.user.id, "purchasing.po.receive_check", d.id);
        if (out.stockLines) logPersonaAction(g.user.id, "purchasing.po.stock_in", d.id);
        return NextResponse.json({ ok: true, ...out });
      }
      case "link_bills": if (!d.id || !d.expense_ids?.length) return NextResponse.json({ error: "invalid_body" }, { status: 400 }); linkBills(d.id, d.expense_ids, v); logPersonaAction(g.user.id, "purchasing.po.link", d.id); return NextResponse.json({ ok: true });
      case "bill_received": if (!d.id || !d.expense_id) return NextResponse.json({ error: "invalid_body" }, { status: 400 }); markBillReceived(d.id, d.expense_id, v); logPersonaAction(g.user.id, "purchasing.po.bill_received", d.id); return NextResponse.json({ ok: true });
      case "pair_bill": if (!d.id || !d.expense_id || !d.real_expense_id) return NextResponse.json({ error: "invalid_body" }, { status: 400 }); pairBill(d.id, d.expense_id, d.real_expense_id, v); logPersonaAction(g.user.id, "purchasing.po.pair_bill", d.id); return NextResponse.json({ ok: true });
      case "import_accounta": {
        if (!d.id || !d.imp) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const m = d.imp, pm = m.payment;
        const payment: ImportPayment = pm.kind === "prepaid" ? { kind: "prepaid" }
          : pm.kind === "cod" || pm.kind === "petty_cash" ? { kind: pm.kind, accountId: pm.account_id ?? null, paidDate: pm.paid_date, method: pm.method ?? null, refCode: pm.ref_code ?? null }
          : pm.kind === "credit" ? { kind: "credit", dueMode: pm.due_mode, dueDate: pm.due_date ?? null }
          : pm.kind === "deposit" ? { kind: "deposit", amount: pm.amount, accountId: pm.account_id ?? null, paidDate: pm.paid_date, method: pm.method ?? null, refCode: pm.ref_code ?? null, dueMode: pm.due_mode, dueDate: pm.due_date ?? null }
          : { kind: "staff_advance", userId: (pm as { user_id: number }).user_id };
        const out = importToAccounta(d.id, { billDate: m.bill_date, billPending: !!m.bill_pending, hasTaxInvoice: m.has_tax_invoice, invoiceNo: m.invoice_no, note: m.note, diffReason: m.diff_reason, lines: m.lines.map((l) => ({ lineNo: l.line_no, unitPrice: l.unit_price, category: l.category ?? null })), payment }, v);
        logPersonaAction(g.user.id, "purchasing.po.import_accounta", d.id);
        return NextResponse.json({ ok: true, ...out });
      }
      case "issue_ref": {
        if (!d.id || !d.ref_amount) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const r = issueTransferRef(d.id, d.ref_amount, d.ref_note ?? "", v);
        logPersonaAction(g.user.id, "purchasing.transfer_ref.issue", d.id);
        return NextResponse.json({ ok: true, code: r.code });
      }
      case "void_ref": {
        if (!d.ref_id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        voidTransferRef(d.ref_id, d.ref_reason ?? "", v);
        logPersonaAction(g.user.id, "purchasing.transfer_ref.void", d.ref_id);
        return NextResponse.json({ ok: true });
      }
      case "erase_test":
      case "renumber": {
        // system owner only, PIN-gated: erasing a test document / moving a document number rewrites history
        if (g.user.role !== "super_admin") return NextResponse.json({ error: "forbidden", message: "เฉพาะเจ้าของระบบเท่านั้น" }, { status: 403 });
        if (!d.id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const bad = pinOk(); if (bad) return bad;
        if (d.action === "erase_test") {
          const r = eraseTestPurchase(d.id, d.cancel_reason ?? "", g.user.id);
          logPersonaAction(g.user.id, "purchasing.erase_test", d.id);
          return NextResponse.json({ ok: true, ...r });
        }
        if (!d.seq) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const r = renumberPurchase(d.id, d.seq, d.renumber_codes === true);
        logPersonaAction(g.user.id, "purchasing.renumber", d.id);
        return NextResponse.json({ ok: true, ...r });
      }
      case "set_ref_required": {
        // the rule is the owner's: the system owner only
        if (g.user.role !== "super_admin") return NextResponse.json({ error: "forbidden", message: "เฉพาะเจ้าของระบบเท่านั้นที่เปิดหรือปิดกติการหัสโอนได้" }, { status: 403 });
        if (d.ref_on === undefined) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        setRefRequired(d.ref_on);
        logPersonaAction(g.user.id, d.ref_on ? "purchasing.transfer_ref.require_on" : "purchasing.transfer_ref.require_off", 0);
        return NextResponse.json({ ok: true });
      }
      case "po_terms": {
        // Payment terms are chosen on the PO, not on the request (owner 2026-12-14): the requester is not the one who pays.
        if (!d.id || d.po_terms === undefined) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const pr2 = getPr(d.id);
        if (!pr2 || !getPo(d.id)) return NextResponse.json({ error: "not_found", message: "ยังไม่มีใบสั่งซื้อ" }, { status: 404 });
        if (!(v.role === "super_admin" || v.isCLevel || v.adminBranchIds.includes(pr2.branchId))) return NextResponse.json({ error: "forbidden", message: "ไม่มีสิทธิ์แก้เงื่อนไขชำระเงิน" }, { status: 403 });
        if (pr2.status !== "ordered") return NextResponse.json({ error: "bad_status", message: "แก้เงื่อนไขชำระเงินได้ก่อนรับสินค้าเท่านั้น" }, { status: 409 });
        const terms = d.po_terms;
        getDb().prepare("UPDATE purchase_requests SET pay_terms = ?, credit_days = ? WHERE id = ?").run(terms, terms === "credit" ? (d.po_credit_days ?? 0) : null, d.id);
        if (terms !== "advance") getDb().prepare("UPDATE purchase_orders SET pay_status = 'pending', paid_date = NULL, pay_note = NULL, pay_account_id = NULL WHERE pr_id = ?").run(d.id);
        logPersonaAction(g.user.id, "purchasing.po.terms", d.id);
        return NextResponse.json({ ok: true });
      }
      case "po_pay": {
        if (!d.id || d.po_paid === undefined) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const pr1 = getPr(d.id);
        if (!pr1 || !getPo(d.id)) return NextResponse.json({ error: "not_found", message: "ยังไม่มีใบสั่งซื้อ" }, { status: 404 });
        if (!(v.role === "super_admin" || v.isCLevel || v.adminBranchIds.includes(pr1.branchId))) return NextResponse.json({ error: "forbidden", message: "ไม่มีสิทธิ์บันทึกการชำระเงิน" }, { status: 403 });
        if (d.po_paid && !d.po_paid_date) return NextResponse.json({ error: "invalid_body", message: "ระบุวันที่ชำระเงิน" }, { status: 400 });
        if (d.po_paid && !d.po_pay_account && listBankAccounts().length > 0) return NextResponse.json({ error: "invalid_body", message: "เลือกบัญชีที่ชำระ" }, { status: 400 });
        if (d.po_paid && d.po_pay_account && !listBankAccounts().some((a) => a.id === d.po_pay_account)) return NextResponse.json({ error: "invalid_body", message: "ไม่พบบัญชีที่เลือก" }, { status: 400 });
        if (d.po_paid) payPo(d.id, { paidDate: d.po_paid_date ?? "", payNote: d.po_pay_note ?? null, accountId: d.po_pay_account ?? null, expenseId: d.po_match_expense ?? null, refCode: d.po_ref_code ?? null }, v);
        else unpayPo(d.id, v);
        logPersonaAction(g.user.id, d.po_paid ? "purchasing.po.paid" : "purchasing.po.unpaid", d.id);
        return NextResponse.json({ ok: true });
      }
      case "po_send": {
        if (!d.id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const pr0 = getPr(d.id);
        if (!pr0 || !getPo(d.id)) return NextResponse.json({ error: "not_found", message: "ยังไม่มีใบสั่งซื้อ" }, { status: 404 });
        if (!(v.role === "super_admin" || v.isCLevel || v.adminBranchIds.includes(pr0.branchId))) return NextResponse.json({ error: "forbidden", message: "ไม่มีสิทธิ์ส่งใบสั่งซื้อ" }, { status: 403 });
        if (!supplierGroupOf(d.id)) return NextResponse.json({ error: "no_group", message: "ผู้ขายนี้ยังไม่ได้ตั้งกลุ่ม LINE — คัดลอกลิงก์ส่งให้ผู้ขายเองได้" }, { status: 409 });
        const sent = await sendPoToSupplier(d.id);
        logPersonaAction(g.user.id, "purchasing.po.send_supplier", d.id);
        return sent ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "send_failed", message: "ส่งเข้ากลุ่ม LINE ของผู้ขายไม่สำเร็จ" }, { status: 502 });
      }
      case "unlink_bill": if (!d.id || !d.expense_id) return NextResponse.json({ error: "invalid_body" }, { status: 400 }); unlinkBill(d.id, d.expense_id, v); return NextResponse.json({ ok: true });
      case "set_budget": {
        if (!d.year || !d.budget) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        if (!isApprover(v)) return NextResponse.json({ error: "forbidden", message: "เฉพาะผู้บริหารตั้งงบได้" }, { status: 403 });
        const bad = pinOk(); if (bad) return bad;
        for (const b of d.budget) setBudget({ year: d.year, branchId: b.branch_id, category: b.category, amount: b.amount, viewer: v });
        logPersonaAction(g.user.id, "purchasing.budget.set", d.year);
        return NextResponse.json({ ok: true });
      }
    }
  } catch (e) { return purchasingError(e); }
}

/** Category names whose yearly budget comes from the budget plan (COG, COL and any line the plan gives its own percent) in at least one visible branch. */
function derivedCategoryNames(year: number, branchIds: number[]): string[] {
  const out = new Set<string>();
  for (const c of listCategories()) {
    const key = planKeyOfCategory(c);
    if (key == null) continue;
    if (key === "COG" || key === "COL" || branchIds.some((b) => hasExplicitPct(b, year, key))) out.add(c.name);
  }
  return [...out];
}
