// PR / PO notices to the branch's HOD LINE group (owner 2026-12-05: "คำขอ PR PO ต้องเข้ากลุ่ม HOD").
// The group is the per-branch HOD LINE group already configured for the sales reports (salesa_settings.line_group_id; the platform
// OA must be a member). A missing group or token is a quiet skip — filing a PR must never fail because LINE is not set up.

import { getLineGroupId } from "./salesa-db";
import { sendLinePush } from "./line";
import { getPlatformChannel } from "./messaging-channels";
import { noticeFlex, pushIndividually } from "./special-duty-notify";
import { notifiableApprovers, approvalState } from "./pr-authority";
import { userLine, listItems, getPo } from "./purchasing";
import type { PrRow } from "./purchasing";
import { getDb } from "./db";
import { poPayLineEn } from "./pay-terms";
import { routeFor } from "./line-routing";
import { listUnpaidAdvancePos, notifyAdvancePoIssued } from "./payment-reminders";

const fmt = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 2 });

export type HodNotice = { title: string; lines: string[]; url: string; button: string };

/** Pure: the lines of a PR card (who keyed it, for whom, quota / budget flags). */
export function prNoticeLines(pr: PrRow, extra: string[] = []): string[] {
  return [
    `${pr.prNo} · ${pr.branchName}`,
    pr.title,
    `${pr.kind === "capex" ? "รายจ่ายลงทุน" : "ค่าใช้จ่ายดำเนินงาน"} · ${pr.category}`,
    `ผู้ขาย ${pr.vendorName?.trim() || "ยังไม่ระบุ"}`,
    `ยอดรวม ฿${fmt(pr.total)}${pr.overBudget ? " · เกินงบ/เกินโควตา" : ""}`,
    `ผู้ขอ ${pr.requestedByName}${pr.delegatedForName ? ` (คีย์แทน ${pr.delegatedForName})` : ""}`,
    ...(pr.overBudget && pr.overBudgetReason ? [`เหตุผล: ${pr.overBudgetReason}`] : []),
    ...extra
  ];
}

/** The head-of-department group(s) of a branch: the LINE routing table (event "po.issued.hod"), else the old SALESA group. */
export const hodGroupsOf = (branchId: number): string[] => routeFor("po.issued.hod", branchId, () => [getLineGroupId(branchId)]).ids;

export async function notifyHodGroup(branchId: number, n: HodNotice): Promise<{ ok: boolean; skipped?: string; error?: string }> {
  const ids = hodGroupsOf(branchId);
  if (!ids.length) return { ok: false, skipped: "no_group" };
  const token = getPlatformChannel()?.channel_token?.trim() ?? null;
  if (!token) return { ok: false, skipped: "platform_oa_not_configured" };
  let last: { ok: boolean; status: number; error?: string } = { ok: false, status: 0 };
  for (const to of ids) { const r = await sendLinePush(token, { to, messages: [noticeFlex(n)] }); if (r.ok || !last.ok) last = r; }
  return { ok: last.ok, error: last.ok ? undefined : (last.error ?? `line_${last.status}`) };
}

const baseUrl = () => (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");
const link = (prId: number): string => `${baseUrl()}/staff/inventa/purchasing/requests?pr=${prId}`;

/** A PR waiting for approval (owner 2027-01-02): the card goes to the branch's purchasing group and, one by one, only to the levels set to be notified —
 *  never to everybody who could approve. The branch is in the card's header so it is clear where the request comes from. */
export function notifyApprovers(pr: PrRow, opts: { remaining?: { approved: number; text: string } } = {}): void {
  const card = noticeFlex({
    title: opts.remaining ? "ใบขอซื้อรออนุมัติต่อ" : "มีใบขอซื้อรออนุมัติ", subtitle: `สาขา ${pr.branchName}`,
    lines: [...prNoticeLines(pr), ...(opts.remaining ? [`อนุมัติแล้ว ${opts.remaining.approved} คน — ${opts.remaining.text}`] : [])],
    url: link(pr.id), button: "เปิดดูและอนุมัติ"
  });
  pushIndividually(notifiableApprovers(pr.id).map((e) => userLine(e.id)), card).catch((e) => console.error("purchasing notify approvers", e));
  void (async () => {
    const token = getPlatformChannel()?.channel_token?.trim();
    if (!token) return;
    for (const g of routeFor("pr.approval.purchasing", pr.branchId, () => purchasingGroupsOfBranch(pr.branchId)).ids) {
      const r = await sendLinePush(token, { to: g, messages: [card] }).catch(() => null);
      if (r && !r.ok) console.warn(`[pr-notify] purchasing group ${pr.prNo}: ${r.error ?? r.status}`);
    }
  })().catch((e) => console.error("purchasing group notify", e));
}

/** A PO was issued for an approved PR. Fire-and-forget. */
export function notifyHodPoIssued(pr: PrRow, poNo: string): void {
  void notifyPoElsewhere(pr, poNo).catch((e) => console.error("po group notify", e));
  // Advance payment (owner 2026-12-16): tell accounting at once that this PO is waiting to be paid.
  if (pr.payTerms === "advance") {
    const row = listUnpaidAdvancePos(pr.branchId).find((p) => p.prId === pr.id);
    if (row) void notifyAdvancePoIssued(row).catch((e) => console.error("po advance notify", e));
  }
  notifyHodGroup(pr.branchId, { title: "Purchase order issued", lines: [`${poNo} ← ${pr.prNo} · ${pr.branchName}`, pr.title, `Total ฿${fmt(pr.total)}`, pr.vendorName ? `Vendor: ${pr.vendorName}` : "Vendor not set"], url: link(pr.id), button: "OPEN PURCHASE ORDER" })
    .then((r) => { if (!r.ok && r.error) console.warn(`[hod-notify] PO ${poNo}: ${r.error}`); })
    .catch((e) => console.error("hod notify PO", e));
}

// ── PO to the central purchasing group(s) and the supplier's own LINE group (owner 2026-12-07) ───────

/** Purchasing groups (owl_purchasing_branches) that serve this branch. */
export const purchasingGroupsOfBranch = (branchId: number): string[] =>
  (getDb().prepare("SELECT group_id FROM owl_purchasing_branches WHERE branch_id = ?").all(branchId) as Array<{ group_id: string }>).map((r) => r.group_id);

/** The supplier's LINE group — only when the vendor of the PR is a supplier of THIS branch with a group set and the PO still names that vendor
 *  (a PO issued to a different name must never go to the old vendor's group). */
export function supplierGroupForPo(pr: PrRow, poVendorName: string): { groupId: string; name: string } | null {
  if (pr.vendorId == null) return null;
  const s = getDb().prepare("SELECT name, TRIM(line_group_id) AS g FROM inventa_suppliers WHERE id = ? AND branch_id = ? AND active = 1").get(pr.vendorId, pr.branchId) as { name: string; g: string | null } | undefined;
  if (!s || !s.g || s.name.trim().toLowerCase() !== poVendorName.trim().toLowerCase()) return null;
  return { groupId: s.g, name: s.name };
}

/** Pure: the card the supplier sees — items and quantities only, never a price or an internal link. */
export function supplierPoFlex(args: { poNo: string; branchName: string; vendorName: string; items: Array<{ description: string; qty: number; unit: string }>; expectedDate: string | null; note: string; payLine?: string }) {
  const rows = args.items.map((i) => `• ${i.description} × ${i.qty}${i.unit ? ` ${i.unit}` : ""}`);
  const lines = [`${args.branchName} · ${args.poNo}`, ...rows, ...(args.expectedDate ? [`Delivery date: ${args.expectedDate}`] : []), ...(args.payLine ? [args.payLine] : []), ...(args.note ? [`Note: ${args.note}`] : [])];
  return {
    type: "flex" as const, altText: `Purchase order ${args.poNo} · ${args.branchName}`,
    contents: {
      type: "bubble" as const, size: "giga" as const,
      header: { type: "box" as const, layout: "vertical" as const, backgroundColor: "#4C2FBF", paddingAll: "20px", contents: [
        { type: "text" as const, text: "New purchase order", color: "#ffffff", size: "lg" as const, weight: "bold" as const },
        { type: "text" as const, text: args.vendorName, color: "#C9BEF5", size: "sm" as const, wrap: true, margin: "sm" as const } ] },
      body: { type: "box" as const, layout: "vertical" as const, spacing: "sm" as const, paddingAll: "20px", contents: lines.map((t) => ({ type: "text" as const, text: t, size: "sm" as const, color: "#1a1a2e", wrap: true })) }
    }
  };
}

async function notifyPoElsewhere(pr: PrRow, poNo: string): Promise<void> {
  const token = getPlatformChannel()?.channel_token?.trim();
  if (!token) return;
  const po = getPo(pr.id);
  const hod = new Set(hodGroupsOf(pr.branchId));
  // the central purchasing group(s): internal card with the total and the link
  const internal = noticeFlex({ title: "Purchase order issued", lines: [`${poNo} ← ${pr.prNo} · ${pr.branchName}`, pr.title, `Vendor: ${pr.vendorName || "-"} · Total ฿${fmt(pr.total)}`, ...(po?.expectedDate ? [`Delivery date: ${po.expectedDate}`] : [])], url: link(pr.id), button: "OPEN PURCHASE ORDER" });
  for (const g of routeFor("po.issued.purchasing", pr.branchId, () => purchasingGroupsOfBranch(pr.branchId)).ids) {
    if (hod.has(g)) continue;   // the HOD group already got its own card
    const r = await sendLinePush(token, { to: g, messages: [internal] }).catch(() => null);
    if (r && !r.ok) console.warn(`[po-notify] purchasing group ${poNo}: ${r.error ?? r.status}`);
  }
  // the supplier's own group: no prices
  const sup = supplierGroupForPo(pr, po?.vendorName ?? pr.vendorName);
  if (sup) {
    const r = await sendLinePush(token, { to: sup.groupId, messages: [supplierPoFlex({ poNo, branchName: pr.branchName, vendorName: sup.name, items: listItems(pr.id), expectedDate: po?.expectedDate ?? null, note: po?.note ?? "", payLine: poPayLineEn({ terms: pr.payTerms, days: pr.creditDays, status: "pending" }) })] }).catch(() => null);
    if (r && !r.ok) console.warn(`[po-notify] supplier group ${poNo}: ${r.error ?? r.status}`);
  }
}
