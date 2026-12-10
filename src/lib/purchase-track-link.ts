// Track-and-trace link for a purchase (owner 2026-12-08): the requester sends it to everyone involved and they open the flow chart — where the request is
// now and who it is waiting for — without logging in. The link is SIGNED (no table): it names one memo or one PR, expires after 60 days, and the page it opens
// shows the steps and people only (never amounts or line items). Funding memos (bank accounts, amounts) never get a public link.
import { signValue, verifySignedValue } from "./secret-vault";
import { buildFlow, type Flow } from "./purchase-flow";
import { getDb } from "./db";
import { getPr } from "./purchasing";
import { getMemoDetail, listMemos } from "./memos";
import { listPrs, type Viewer } from "./purchasing";

export const TRACK_DAYS = 60;
export const DEFAULT_PUBLIC_BASE = "https://ikigaimedihealth.com";
/**
 * The public address a shared link must start with. Never the request's own origin: behind Nginx the app sees http://localhost:3010, which opens nowhere for the person who
 * receives the link (owner 2026-12-10). Same env names and default as the LINE notifications.
 */
export function publicBase(env: Record<string, string | undefined> = process.env): string {
  const v = (env.PUBLIC_BASE_URL || env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").trim().replace(/\/+$/, "");
  return /^https?:\/\//.test(v) && !/^https?:\/\/(localhost|127\.|0\.0\.0\.0)/i.test(v) ? v : DEFAULT_PUBLIC_BASE;
}
export const trackUrl = (token: string, env?: Record<string, string | undefined>): string => `${publicBase(env)}/track/${encodeURIComponent(token)}`;
export type TrackKind = "m" | "p";
const PURPOSE = "pf-track";

export function makeTrackToken(kind: TrackKind, id: number, now = Date.now()): string {
  return signValue(`${kind}|${id}|${now + TRACK_DAYS * 86400_000}`, PURPOSE);
}
export function readTrackToken(token: string | null | undefined, now = Date.now()): { kind: TrackKind; id: number; expires: number } | null {
  const v = verifySignedValue(token, PURPOSE);
  if (!v) return null;
  const [kind, id, exp] = v.split("|");
  const n = Number(id), e = Number(exp);
  if ((kind !== "m" && kind !== "p") || !Number.isInteger(n) || n <= 0 || !Number.isFinite(e) || e <= now) return null;
  return { kind, id: n, expires: e };
}

/** Whether this person may make a link for the item: the people who can already see it on the tracker (author / signers / branch admins / executives; the requester of a PR). */
export function mayShare(viewer: Viewer, kind: TrackKind, id: number, branchIds: number[]): boolean {
  if (kind === "m") return listMemos(viewer).some((m) => m.id === id);
  const pr = getPr(id);
  if (!pr) return false;
  return pr.requestedBy === viewer.userId || listPrs({ branchIds }).some((p) => p.id === id);
}

export type TrackView = { flow: Flow; number: string; title: string; branchName: string };
/** What the public page shows, or null when there is nothing to show (unknown id / a funding request). */
export function trackView(kind: TrackKind, id: number): TrackView | null {
  try { return trackViewOf(kind, id); } catch { return null; }   // an unknown id throws in the readers: that is just "no view"
}
function trackViewOf(kind: TrackKind, id: number): TrackView | null {
  if (kind === "m") {
    const m = getMemoDetail(id);
    if (!m || m.kind === "funding") return null;
    const flow = buildFlow({ memoId: id });
    return { flow, number: flow.prNo ? `${m.memoNo} → ${flow.prNo}` : m.memoNo, title: m.subject, branchName: (getDb().prepare("SELECT name FROM branches WHERE id = ?").get(m.branchId) as { name: string } | undefined)?.name ?? "" };
  }
  const pr = getPr(id);
  if (!pr) return null;
  const flow = buildFlow({ prId: id });
  if (flow.kind === "funding") return null;
  return { flow, number: pr.poNo ? `${pr.prNo} → ${pr.poNo}` : pr.prNo, title: pr.title, branchName: pr.branchName };
}
