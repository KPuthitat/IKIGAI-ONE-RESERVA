// PR / PO notices to the branch's HOD LINE group (owner 2026-12-05: "คำขอ PR PO ต้องเข้ากลุ่ม HOD").
// The group is the per-branch HOD LINE group already configured for the sales reports (salesa_settings.line_group_id; the platform
// OA must be a member). A missing group or token is a quiet skip — filing a PR must never fail because LINE is not set up.

import { getLineGroupId } from "./salesa-db";
import { sendLinePush } from "./line";
import { getPlatformChannel } from "./messaging-channels";
import { noticeFlex, pushIndividually } from "./special-duty-notify";
import { approvalState } from "./pr-authority";
import { userLine } from "./purchasing";
import type { PrRow } from "./purchasing";

const fmt = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 2 });

export type HodNotice = { title: string; lines: string[]; url: string; button: string };

/** Pure: the lines of a PR card (who keyed it, for whom, quota / budget flags). */
export function prNoticeLines(pr: PrRow, extra: string[] = []): string[] {
  return [
    `${pr.prNo} · ${pr.branchName}`,
    pr.title,
    `${pr.kind === "capex" ? "CAPEX" : "OPEX"} · ${pr.category}`,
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
const link = (prId: number): string => `${baseUrl()}/admin/accounta/purchasing?pr=${prId}`;

/** Tell the executives who may approve this PR (one by one, by LINE). Shared by the admin and the staff (delegated) routes. */
export function notifyApprovers(pr: PrRow): void {
  pushIndividually(approvalState(pr.id).eligible.map((e) => userLine(e.id)),
    noticeFlex({ title: "มีใบขอซื้อรออนุมัติ", lines: prNoticeLines(pr), url: link(pr.id), button: "เปิดดูและอนุมัติ" }))
    .catch((e) => console.error("purchasing notify approvers", e));
}

/** A PR was submitted (waiting for the approvers). Fire-and-forget. */
export function notifyHodPrSubmitted(pr: PrRow): void {
  notifyHodGroup(pr.branchId, { title: "ใบขอซื้อ (PR) ใหม่ รออนุมัติ", lines: prNoticeLines(pr), url: link(pr.id), button: "เปิดดู PR" })
    .then((r) => { if (!r.ok && r.error) console.warn(`[hod-notify] PR ${pr.prNo}: ${r.error}`); })
    .catch((e) => console.error("hod notify PR", e));
}

/** A PO was issued for an approved PR. Fire-and-forget. */
export function notifyHodPoIssued(pr: PrRow, poNo: string): void {
  notifyHodGroup(pr.branchId, { title: "ออกใบสั่งซื้อ (PO) แล้ว", lines: [`${poNo} ← ${pr.prNo} · ${pr.branchName}`, pr.title, `ยอดรวม ฿${fmt(pr.total)}`, pr.vendorName ? `ผู้ขาย ${pr.vendorName}` : "ยังไม่ระบุผู้ขาย"], url: link(pr.id), button: "เปิดดู PO" })
    .then((r) => { if (!r.ok && r.error) console.warn(`[hod-notify] PO ${poNo}: ${r.error}`); })
    .catch((e) => console.error("hod notify PO", e));
}
