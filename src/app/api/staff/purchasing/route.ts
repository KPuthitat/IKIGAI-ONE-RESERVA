import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { getDb, logPersonaAction } from "@/lib/db";
import { canActOnBranch, createPr, memoSkipDefault, getPr, listPrs, receivePo, requesterMayReceive, submitPr, updatePr, viewerOf, type PrInput } from "@/lib/purchasing";
import { PrBody, purchasingError } from "@/lib/purchasing-api";
import { materialQuotaFor } from "@/lib/material-budget";
import { ledgerDashboard } from "@/lib/accounta-db";
import {
  activeDelegation, cancelDelegation, DelegationError, listForDelegate, requestDelegation, todayBkk
} from "@/lib/pr-delegation";
import { noticeFlex, pushIndividually } from "@/lib/special-duty-notify";
import { sendPrsToGroup } from "@/lib/pr-group-card";
import { notifyApprovers } from "@/lib/purchase-notify";

// Staff purchasing (owner 2026-12-05). Everyone may OPEN this page; keying a purchase request needs a supervisor's
// acknowledgement for today (or being a branch admin). The delegate keys / edits / submits PRs for the material category only
// and sees the month's remaining quota + the suggested amount for today — never the forecast or sales figures.
//   GET  → { branch, access, delegation, quota, vendors, prs }
//   POST { action: request | cancel_request | save_pr | submit }

export const dynamic = "force-dynamic";

const SEND_ERR: Record<string, string> = { nothing_to_send: "ไม่มีใบขอซื้อที่ส่งได้ (ส่งได้เฉพาะใบร่างและใบที่รออนุมัติของตนเอง)", no_line: "ยังไม่ได้ตั้งค่าไลน์", no_group: "ยังไม่ได้ตั้งกลุ่มไลน์จัดซื้อของสาขา", push_failed: "ส่งเข้ากลุ่มไลน์ไม่สำเร็จ" };
const baseUrl = () => (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");

function materialCategory(): string | null {
  return (getDb().prepare("SELECT name FROM accounta_categories WHERE code = 'GD'").get() as { name: string } | undefined)?.name ?? null;
}

const Body = z.object({
  then_submit: z.boolean().optional(),
  action: z.enum(["request", "cancel_request", "save_pr", "send_line", "submit", "receive"]),
  ids: z.array(z.number().int().positive()).max(30).optional(),
  to_hod: z.boolean().optional(),
  receive_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  note: z.string().max(300).optional(),
  id: z.number().int().positive().optional(),
  pr: PrBody.optional()
}).strict();

function quotaFor(branchId: number) {
  try {
    const today = todayBkk();
    const md = ledgerDashboard(branchId, "month", today);
    const q = materialQuotaFor(branchId, today, md.salesRevenue, md.forecast);
    if (!q) return null;
    return {
      remaining: q.remainingBudget, spent: q.spentThisMonth,
      suggestedToday: q.quotaToday, isPurchaseDay: q.todayIsPurchaseDay, weekdayLabel: q.weekdayLabel,
      windowFrom: q.windowFrom, windowTo: q.windowTo
    };
  } catch { return null; }
}

export async function GET(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const branchId = user.activeBranchId ?? null;
  if (branchId == null) return NextResponse.json({ error: "no_active_branch" }, { status: 400 });
  const viewer = viewerOf(user);
  const isAdminHere = canActOnBranch(viewer, branchId);
  const active = isAdminHere ? null : activeDelegation(user.id, branchId);
  const canKey = isAdminHere || active != null;
  const recent = listForDelegate(user.id, 5).filter((d) => d.branchId === branchId);
  const branch = getDb().prepare("SELECT name FROM branches WHERE id = ?").get(branchId) as { name: string } | undefined;
  const vendors = canKey
    ? getDb().prepare("SELECT id, name FROM inventa_suppliers WHERE active = 1 AND branch_id = ? ORDER BY name COLLATE NOCASE").all(branchId)
    : [];
  const month = todayBkk().slice(0, 7);
  const prs = canKey
    ? listPrs({ branchIds: [branchId] }).filter((p) => p.requestedBy === user.id && (p.createdAt.slice(0, 7) === month || ["submitted", "approved", "ordered"].includes(p.status))).slice(0, 30)
        .map((p) => ({ ...p, canReceive: p.status === "ordered" && requesterMayReceive(viewer, p) }))
    : [];
  // A vendor's item list (INVENTA items tied to that vendor of THIS branch) for the pick-from-list ordering (owner 2026-12-07).
  // The price is only a starting point (last purchase price, else unit cost) and stays editable; nothing here changes stock.
  const vendorId = Number(new URL(req.url).searchParams.get("vendor"));
  const catalog = canKey && Number.isInteger(vendorId) && vendorId > 0
    ? (getDb().prepare(`SELECT i.id, i.name, COALESCE(i.unit, '') AS unit, COALESCE(NULLIF(i.last_purchase_price, 0), i.unit_cost, 0) AS price
        FROM inventa_items i JOIN inventa_suppliers s ON s.id = i.supplier_id AND s.branch_id = i.branch_id
        WHERE i.active = 1 AND i.branch_id = ? AND i.supplier_id = ? ORDER BY i.name COLLATE NOCASE`).all(branchId, vendorId))
    : [];
  return NextResponse.json({
    ok: true, catalog,
    branch: { id: branchId, name: branch?.name ?? "" },
    access: { isAdmin: isAdminHere, canKey, today: todayBkk() },
    category: materialCategory(),
    delegation: { active, pending: recent.find((d) => d.status === "pending") ?? null, recent },
    quota: canKey ? quotaFor(branchId) : null,
    vendors, prs, memoSkipDefault: memoSkipDefault()
  });
}

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const branchId = user.activeBranchId ?? null;
  if (branchId == null) return NextResponse.json({ error: "no_active_branch" }, { status: 400 });
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  const d = parsed.data;
  const viewer = viewerOf(user);

  try {
    switch (d.action) {
      case "request": {
        const r = requestDelegation(user.id, branchId, d.note ?? "");
        // LINE the supervisor(s): open the acknowledgement page, confirm with their PIN.
        pushIndividually(r.candidates.map((c) => c.lineUserId),
          noticeFlex({
            title: "ขอให้รับทราบ: พนักงานจะคีย์ใบขอซื้อแทน",
            lines: [`${r.delegation.delegateName} · ${r.delegation.branchName}`, "ขอคีย์ใบขอซื้อวัตถุดิบแทนหัวหน้างานวันนี้", ...(r.delegation.note ? [`หมายเหตุ: ${r.delegation.note}`] : []), "กดรับทราบด้วย PIN ก่อน จึงจะคีย์ได้ (มีผลถึงเที่ยงคืนวันนี้)"],
            url: `${baseUrl()}/staff/inventa/purchasing/requests/delegations`, button: "เปิดดูและรับทราบ"
          })).catch((e) => console.error("delegation notify", e));
        logPersonaAction(user.id, "purchasing.delegation.request", r.delegation.id);
        return NextResponse.json({ ok: true, delegation: r.delegation, asked: r.candidates.map((c) => c.name) });
      }
      case "cancel_request": {
        if (!d.id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const dg = cancelDelegation(d.id, user.id);
        return NextResponse.json({ ok: true, delegation: dg });
      }
      case "save_pr": {
        if (!d.pr) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const cat = materialCategory();
        // This page keys material (GD) PRs only — an admin of the branch has the full page under ACCOUNTA.
        const i: PrInput = {
          branchId, category: cat ?? d.pr.category, title: d.pr.title, reason: d.pr.reason, neededDate: d.pr.needed_date ?? null,
          vendorId: d.pr.vendor_id ?? null, vendorName: d.pr.vendor_name, vatRate: d.pr.vat_rate, vatAmount: d.pr.vat_amount ?? null, payTerms: d.pr.pay_terms ?? null, creditDays: d.pr.credit_days ?? null, overBudgetReason: d.pr.over_budget_reason, memoSkipReason: d.pr.memo_skip_reason, payAccountId: null, items: d.pr.items, lumpSum: d.pr.lump_amount ? { amount: d.pr.lump_amount, note: d.pr.lump_note ?? "" } : null
        };
        const id = d.pr.id ? (updatePr(d.pr.id, i, viewer), d.pr.id) : createPr(i, viewer);
        logPersonaAction(user.id, d.pr.id ? "purchasing.pr.update" : "purchasing.pr.create", id);
        const pr = getPr(id)!;
        return NextResponse.json({ ok: true, id, total: pr.total, quota: quotaFor(branchId) });
      }
      case "receive": {
        // The requester books the goods in as soon as they arrive — even with no bill yet (it goes into ACCOUNTA tagged "รอเอกสาร"; an admin matches the real bill later).
        if (!d.id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const pr0 = getPr(d.id);
        if (!pr0 || pr0.branchId !== branchId) return NextResponse.json({ error: "not_found", message: "ไม่พบใบขอซื้อ" }, { status: 404 });
        // Goods only (owner 2026-12-14): the stock goes up; an admin books the bill into ACCOUNTA when it arrives ("นำเข้า ACCOUNTA" on the receipts page).
        const out = receivePo(d.id, [d.note ?? "", d.receive_date && d.receive_date !== todayBkk() ? `วันที่ได้รับ ${d.receive_date}` : ""].filter(Boolean).join(" · "), viewer);
        logPersonaAction(user.id, "purchasing.po.receive", d.id);
        return NextResponse.json({ ok: true, stockLines: out.stockLines });
      }
      case "send_line": {
        if (!d.ids?.length) return NextResponse.json({ error: "invalid_body", message: "เลือกใบขอซื้ออย่างน้อย 1 ใบ" }, { status: 400 });
        const res = await sendPrsToGroup(d.ids, { allowed: (p) => p.branchId === branchId && p.requestedBy === user.id });
        if (!res.ok) return NextResponse.json({ error: res.error, message: SEND_ERR[res.error] + (res.noGroup?.length ? ` (${res.noGroup.join(", ")})` : "") }, { status: 409 });
        logPersonaAction(user.id, "purchasing.pr.send_line", d.ids[0]);
        return NextResponse.json({ ok: true, sent: res.sent, groups: res.groups, skipped: res.skipped, noGroup: res.noGroup });
      }
      case "submit": {
        if (!d.id) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
        const pr = submitPr(d.id, viewer);
        notifyApprovers(pr);
        logPersonaAction(user.id, "purchasing.pr.submit", d.id);
        return NextResponse.json({ ok: true, overBudget: pr.overBudget, quota: quotaFor(branchId) });
      }
    }
  } catch (e) {
    if (e instanceof DelegationError) return NextResponse.json({ error: e.code, message: e.message }, { status: e.code === "forbidden" ? 403 : 409 });
    return purchasingError(e);
  }
}
