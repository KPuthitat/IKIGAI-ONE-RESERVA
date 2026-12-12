// PR / PO notices to the branch's HOD LINE group (owner 2026-12-05: "คำขอ PR PO ต้องเข้ากลุ่ม HOD").
// The group is the per-branch HOD LINE group already configured for the sales reports (salesa_settings.line_group_id; the platform
// OA must be a member). A missing group or token is a quiet skip — filing a PR must never fail because LINE is not set up.

import { getLineGroupId } from "./salesa-db";
import { sendLinePush } from "./line";
import { getPlatformChannel } from "./messaging-channels";
import { noticeFlex, pushIndividually } from "./special-duty-notify";
import { approvalState } from "./pr-authority";
import { userLine, listItems, getPo } from "./purchasing";
import type { PrRow } from "./purchasing";
import { getDb } from "./db";

const fmt = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 2 });

export type HodNotice = { title: string; lines: string[]; url: string; button: string };

/** Pure: the lines of a PR card (who keyed it, for whom, quota / budget flags). */
export function prNoticeLines(pr: PrRow, extra: string[] = []): string[] {
  return [
    `${pr.prNo} · ${pr.branchName}`,
    pr.title,
    `${pr.kind === "capex" ? "รายจ่ายลงทุน" : "ค่าใช้จ่ายดำเนินงาน"} · ${pr.category}`,
    `ยอดรวม ฿${fmt(pr.total)}${pr.overBudget ? " · เกินงบ/เกินโควตา" : ""}`,
    `ผู้ขอ ${pr.requestedByName}${pr.delegatedForName ? ` (คีย์แทน ${pr.delegatedForName})` : ""}`,
    ...(pr.overBudget && pr.overBudgetReason ? [`เหตุผล: ${pr.overBudgetReason}`] : []),
    ...extra
  ];
}

export async function notifyHodGroup(branchId: number, n: HodNotice): Promise<{ ok: boolean; skipped?: string; error?: string }> {
  const groupId = getLineGroupId(branchId);
  if (!groupId) return { ok: false, skipped: "no_group" };
  const token = getPlatformChannel()?.channel_token?.trim() ?? null;
  if (!token) return { ok: false, skipped: "platform_oa_not_configured" };
  const res = await sendLinePush(token, { to: groupId, messages: [noticeFlex(n)] });
  return { ok: res.ok, error: res.ok ? undefined : (res.error ?? `line_${res.status}`) };
}

const baseUrl = () => (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");
const link = (prId: number): string => `${baseUrl()}/staff/inventa/purchasing/requests?pr=${prId}`;

/** Tell the executives who may approve this PR (one by one, by LINE). Shared by the admin and the staff (delegated) routes. */
export function notifyApprovers(pr: PrRow): void {
  pushIndividually(approvalState(pr.id).eligible.map((e) => userLine(e.id)),
    noticeFlex({ title: "มีใบขอซื้อรออนุมัติ", lines: prNoticeLines(pr), url: link(pr.id), button: "เปิดดูและอนุมัติ" }))
    .catch((e) => console.error("purchasing notify approvers", e));
}

/** A PR was submitted (waiting for the approvers). Fire-and-forget. */
export function notifyHodPrSubmitted(pr: PrRow): void {
  notifyHodGroup(pr.branchId, { title: "ใบขอซื้อใหม่ รออนุมัติ", lines: prNoticeLines(pr), url: link(pr.id), button: "เปิดดูใบขอซื้อ" })
    .then((r) => { if (!r.ok && r.error) console.warn(`[hod-notify] PR ${pr.prNo}: ${r.error}`); })
    .catch((e) => console.error("hod notify PR", e));
}

/** A NEW draft PR was saved (owner 2026-12-12): tell the branch's purchasing group(s) so they can see it coming. Edits and drafts that are submitted right away stay quiet. */
export function notifyPurchasingDraft(pr: PrRow): void {
  const token = getPlatformChannel()?.channel_token?.trim();
  if (!token) return;
  const groups = purchasingGroupsOfBranch(pr.branchId);
  if (groups.length === 0) return;
  const card = noticeFlex({ title: "มีใบขอซื้อร่างใหม่ (ยังไม่ส่งอนุมัติ)", lines: prNoticeLines(pr, pr.vendorName ? [`ผู้ขาย ${pr.vendorName}`] : []), url: link(pr.id), button: "เปิดดูใบขอซื้อร่าง" });
  for (const g of groups) {
    sendLinePush(token, { to: g, messages: [card] })
      .then((r) => { if (r && !r.ok) console.warn(`[purchasing-notify] draft ${pr.prNo}: ${r.error ?? r.status}`); })
      .catch((e) => console.error("purchasing draft notify", e));
  }
}

/** A PO was issued for an approved PR. Fire-and-forget. */
export function notifyHodPoIssued(pr: PrRow, poNo: string): void {
  void notifyPoElsewhere(pr, poNo).catch((e) => console.error("po group notify", e));
  notifyHodGroup(pr.branchId, { title: "ออกใบสั่งซื้อแล้ว", lines: [`${poNo} ← ${pr.prNo} · ${pr.branchName}`, pr.title, `ยอดรวม ฿${fmt(pr.total)}`, pr.vendorName ? `ผู้ขาย ${pr.vendorName}` : "ยังไม่ระบุผู้ขาย"], url: link(pr.id), button: "เปิดดูใบสั่งซื้อ" })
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
export function supplierPoFlex(args: { poNo: string; branchName: string; vendorName: string; items: Array<{ description: string; qty: number; unit: string }>; expectedDate: string | null; note: string }) {
  const rows = args.items.map((i) => `• ${i.description} × ${i.qty}${i.unit ? ` ${i.unit}` : ""}`);
  const lines = [`${args.branchName} · ${args.poNo}`, ...rows, ...(args.expectedDate ? [`ต้องการรับของวันที่ ${args.expectedDate}`] : []), ...(args.note ? [`หมายเหตุ: ${args.note}`] : [])];
  return {
    type: "flex" as const, altText: `ใบสั่งซื้อ ${args.poNo} · ${args.branchName}`,
    contents: {
      type: "bubble" as const, size: "giga" as const,
      header: { type: "box" as const, layout: "vertical" as const, backgroundColor: "#4C2FBF", paddingAll: "20px", contents: [
        { type: "text" as const, text: "ใบสั่งซื้อใหม่", color: "#ffffff", size: "lg" as const, weight: "bold" as const },
        { type: "text" as const, text: args.vendorName, color: "#C9BEF5", size: "sm" as const, wrap: true, margin: "sm" as const } ] },
      body: { type: "box" as const, layout: "vertical" as const, spacing: "sm" as const, paddingAll: "20px", contents: lines.map((t) => ({ type: "text" as const, text: t, size: "sm" as const, color: "#1a1a2e", wrap: true })) }
    }
  };
}

async function notifyPoElsewhere(pr: PrRow, poNo: string): Promise<void> {
  const token = getPlatformChannel()?.channel_token?.trim();
  if (!token) return;
  const po = getPo(pr.id);
  const hod = getLineGroupId(pr.branchId);
  // the central purchasing group(s): internal card with the total and the link
  const internal = noticeFlex({ title: "ออกใบสั่งซื้อแล้ว", lines: [`${poNo} ← ${pr.prNo} · ${pr.branchName}`, pr.title, `ผู้ขาย ${pr.vendorName || "-"} · ยอดรวม ฿${fmt(pr.total)}`, ...(po?.expectedDate ? [`ต้องการรับของ ${po.expectedDate}`] : [])], url: link(pr.id), button: "เปิดดูใบสั่งซื้อ" });
  for (const g of purchasingGroupsOfBranch(pr.branchId)) {
    if (g === hod) continue;   // the HOD group already got its own card
    const r = await sendLinePush(token, { to: g, messages: [internal] }).catch(() => null);
    if (r && !r.ok) console.warn(`[po-notify] purchasing group ${poNo}: ${r.error ?? r.status}`);
  }
  // the supplier's own group: no prices
  const sup = supplierGroupForPo(pr, po?.vendorName ?? pr.vendorName);
  if (sup) {
    const r = await sendLinePush(token, { to: sup.groupId, messages: [supplierPoFlex({ poNo, branchName: pr.branchName, vendorName: sup.name, items: listItems(pr.id), expectedDate: po?.expectedDate ?? null, note: po?.note ?? "" })] }).catch(() => null);
    if (r && !r.ok) console.warn(`[po-notify] supplier group ${poNo}: ${r.error ?? r.status}`);
  }
}
