// Sends the overtime request card to the branch's staff LINE group (owner 2026-12-13): one card per request.
import { getDb, getSystemSettings } from "@/lib/db";
import { sendLinePush } from "@/lib/line";
import { getPlatformChannel } from "@/lib/messaging-channels";
import { otBatchFlex, otBatchView } from "@/lib/ot-batch";

/** Fire-and-forget safe: a missing group or token is a quiet skip — filing must never fail because LINE is not set up. */
export async function sendOtBatchCard(batchId: number): Promise<{ ok: boolean; skipped?: string; error?: string }> {
  const db = getDb();
  const v = otBatchView(db, batchId);
  if (!v) return { ok: false, skipped: "not_found" };
  // the branch's own staff group (RESERVA messaging) first, else the company-wide staff group of the system settings (owner 2026-12-13)
  const group = (db.prepare("SELECT staff_group_id g FROM branches WHERE id = ?").get(v.branchId) as { g: string | null } | undefined)?.g?.trim()
    || getSystemSettings().global_staff_group_id?.trim();
  if (!group) return { ok: false, skipped: "no_group" };
  const ch = getPlatformChannel();
  if (!ch?.channel_token?.trim()) return { ok: false, skipped: "platform_oa_not_configured" };
  const base = (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");
  const res = await sendLinePush(ch.channel_token, { to: group, messages: [otBatchFlex(v, ch.channel_secret ?? "", base) as never] });
  if (res.ok) db.prepare("UPDATE ot_batches SET line_sent_at = ? WHERE id = ?").run(new Date().toISOString(), batchId);
  return { ok: res.ok, error: res.ok ? undefined : (res.error ?? `line_${res.status}`) };
}
