// One combined purchase-request card for the LINE group (owner 2026-12-13): creating or submitting a PR no longer pushes a card;
// the creator ticks several PRs and presses "ส่งเข้ากลุ่ม" once. The card lists every PR with its own button that opens the PR page
// (the approver enters the PIN there); PRs beyond the buttons the card can hold are reached through "เปิดดูทั้งหมด".
import { getDb } from "@/lib/db";
import { sendLinePush } from "@/lib/line";
import { getPlatformChannel } from "@/lib/messaging-channels";
import { getPr, type PrRow } from "@/lib/purchasing";
import { purchasingGroupsOfBranch } from "@/lib/purchase-notify";
import { routeFor } from "@/lib/line-routing";

export const MAX_PR_BUTTONS = 5;
const fmt = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 2 });
const STATUS_EN: Record<string, string> = { draft: "Draft", submitted: "Awaiting approval" };

export function prGroupFlex(prs: PrRow[], baseUrl: string): { type: "flex"; altText: string; contents: unknown } {
  const total = prs.reduce((s, p) => s + p.total, 0);
  const text = (t: string, o: Record<string, unknown> = {}) => ({ type: "text", text: t, size: "sm", color: "#1a1a2e", wrap: true, ...o });
  const rows = prs.flatMap((p, i) => [
    { type: "separator", margin: i === 0 ? "none" : "md" },
    text(`${p.prNo} · ฿${fmt(p.total)}${p.overBudget ? " · Over budget" : ""}`, { weight: "bold", margin: i === 0 ? "none" : "md" }),
    text(`Branch: ${p.branchName}`, { weight: "bold", color: "#4C2FBF" }),
    text(p.title, { color: "#334155" }),
    text(`${STATUS_EN[p.status] ?? p.status} · Requested by ${p.requestedByName}${p.vendorName ? ` · ${p.vendorName}` : ""}`, { size: "xs", color: "#64748b" })
  ]);
  const buttons = prs.slice(0, MAX_PR_BUTTONS).map((p) => ({
    type: "button", style: "secondary", height: "sm",
    action: { type: "uri", label: `${p.status === "submitted" ? "APPROVE" : "OPEN"} ${p.prNo}`.slice(0, 40), uri: `${baseUrl}/staff/inventa/purchasing/requests?pr=${p.id}` }
  }));
  const rest = prs.length - buttons.length;
  return {
    type: "flex", altText: `Purchase Request ${prs.length} · ฿${fmt(total)}`,
    contents: {
      type: "bubble", size: "giga",
      header: { type: "box", layout: "vertical", backgroundColor: "#4C2FBF", paddingAll: "18px", contents: [
        { type: "text", text: `NOKHOOK OS · ${[...new Set(prs.map((p) => p.branchName))].join(", ")}`, color: "#C9BEF5", size: "xxs", weight: "bold", wrap: true },
        { type: "text", text: `Purchase Request${prs.length > 1 ? "s" : ""}: ${prs.length} · Total ฿${fmt(total)}`, color: "#ffffff", size: "lg", weight: "bold", wrap: true, margin: "sm" }
      ] },
      body: { type: "box", layout: "vertical", spacing: "xs", paddingAll: "18px", contents: rows },
      footer: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "12px", contents: [
        ...buttons,
        { type: "button", style: "primary", color: "#0FA596", action: { type: "uri", label: rest > 0 ? `OPEN ALL (${rest} MORE)` : "OPEN ALL", uri: `${baseUrl}/staff/inventa/purchasing/requests` } }
      ] }
    }
  };
}

export type SendPrResult =
  | { ok: true; sent: number; groups: number; skipped: Array<{ id: number; why: string }>; noGroup: string[] }
  | { ok: false; error: "nothing_to_send" | "no_line" | "no_group" | "push_failed"; noGroup?: string[] };

/** Sends the chosen PRs (drafts and PRs waiting for approval) as ONE card per LINE group. `allowed` filters the PRs the caller may send. */
export async function sendPrsToGroup(ids: number[], opts: { allowed: (p: PrRow) => boolean }): Promise<SendPrResult> {
  const skipped: Array<{ id: number; why: string }> = [];
  const prs: PrRow[] = [];
  for (const id of [...new Set(ids)]) {
    const p = getPr(id);
    if (!p) { skipped.push({ id, why: "not_found" }); continue; }
    if (!opts.allowed(p)) { skipped.push({ id, why: "forbidden" }); continue; }
    if (p.status !== "draft" && p.status !== "submitted") { skipped.push({ id, why: "status" }); continue; }
    prs.push(p);
  }
  if (!prs.length) return { ok: false, error: "nothing_to_send" };
  const token = getPlatformChannel()?.channel_token?.trim();
  if (!token) return { ok: false, error: "no_line" };
  const base = (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");

  // one card per LINE group: a group serving several branches gets all of those branches' PRs together
  const byGroup = new Map<string, PrRow[]>();
  const noGroup: string[] = [];
  for (const branchId of [...new Set(prs.map((p) => p.branchId))]) {
    const mine = prs.filter((p) => p.branchId === branchId);
    const groups = routeFor("pr.combined", branchId, () => purchasingGroupsOfBranch(branchId)).ids;   // the LINE routing table, else the purchasing group set for the branch (owner 2026-12-13)
    if (!groups.length) { noGroup.push(mine[0].branchName); continue; }
    for (const g of new Set(groups)) byGroup.set(g, [...(byGroup.get(g) ?? []), ...mine]);
  }
  if (!byGroup.size) return { ok: false, error: "no_group", noGroup };

  const db = getDb();
  let delivered = 0;
  const sentIds = new Set<number>();
  for (const [group, list] of byGroup) {
    const uniq = [...new Map(list.map((p) => [p.id, p])).values()].sort((a, b) => a.id - b.id);
    const r = await sendLinePush(token, { to: group, messages: [prGroupFlex(uniq, base) as never] });
    if (r.ok) { delivered++; uniq.forEach((p) => sentIds.add(p.id)); } else console.warn(`[pr-group-card] push failed: ${r.error ?? r.status}`);
  }
  if (!delivered) return { ok: false, error: "push_failed", noGroup };
  const now = new Date().toISOString();
  for (const id of sentIds) db.prepare("UPDATE purchase_requests SET line_sent_at = ? WHERE id = ?").run(now, id);
  return { ok: true, sent: sentIds.size, groups: delivered, skipped, noGroup };
}
