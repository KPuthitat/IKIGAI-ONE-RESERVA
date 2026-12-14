// Overtime requests filed by the supervisor (owner 2026-12-13). One request = one day + one area + groups of people
// ("1 hour" / "30 minutes"). Each person becomes one ot_requests row (batch_id), so the approval menu, the payroll and the LINE card
// all read the SAME rows — a decision made in one place shows in the other.

import crypto from "node:crypto";
import type Database from "better-sqlite3";
import { getDb } from "@/lib/db";
import { scheduledShiftEndForUserDate } from "@/lib/roster";
import { isWorkDateInPaidPeriod } from "@/lib/paid-period-lock";
import { payCycleCheck } from "@/lib/pay-cycle-lock";
import { estimateOt, otBudget } from "@/lib/ot-budget";
import { branchPositions, executivesFor } from "@/lib/pr-authority";

export type OtBatchGroup = { minutes: number; userIds: number[] };
export type OtBatchProblem = { userId: number; name: string; error: "no_shift" | "already_approved" | "period_paid" | "pay_cycle_closed" | "past_midnight" };
export type OtBatchResult =
  | { ok: true; batchId: number | null; people: number; estTotal: number; overBudget: boolean; overAmount: number; problems: OtBatchProblem[] }
  | { ok: false; error: "no_people" | "bad_date" | "past_date" | "over_budget_reason_required" | "all_failed" | "too_far"; overAmount?: number; problems?: OtBatchProblem[] };

export const OT_BATCH_PROBLEM_TH: Record<OtBatchProblem["error"], string> = {
  no_shift: "ไม่มีกะในตารางวันนั้น", already_approved: "วันนั้นได้รับอนุมัติแล้ว", period_paid: "อยู่ในรอบเงินเดือนที่จ่ายแล้ว",
  pay_cycle_closed: "เกินรอบจ่ายแล้ว", past_midnight: "เวลาเลยเที่ยงคืน กรุณาแจ้งผู้ดูแลระบบ"
};

const todayBkk = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
/** The person's work area that day = the roster position they are assigned to (owner 2026-12-13: nobody types the area). */
export function rosterAreaOf(db: Database.Database, branchId: number, userId: number, workDate: string): string {
  const r = db.prepare("SELECT p.title FROM roster_assignments ra JOIN roster_positions p ON p.id = ra.position_id WHERE ra.branch_id = ? AND ra.user_id = ? AND ra.assignment_date = ? ORDER BY ra.id LIMIT 1").get(branchId, userId, workDate) as { title: string } | undefined;
  return r?.title?.trim() ?? "";
}
const nameOf = (db: Database.Database, id: number) =>
  (db.prepare("SELECT COALESCE(NULLIF(nickname_th,''), display_name) n FROM users WHERE id = ?").get(id) as { n: string } | undefined)?.n ?? `#${id}`;

/** The people named as the branch's own filers: the owner, its admins, and the branch / department heads and supervisors set there. They may also appoint deputies. */
export function isPrimaryOtFiler(user: { id: number; role: string }, branchId: number | null): boolean {
  if (branchId == null) return false;
  if (user.role === "super_admin") return true;
  const pos = branchPositions(branchId, null);
  if ([...pos.bh, ...pos.dh, ...pos.sup].includes(user.id)) return true;
  return user.role === "admin";
}

/** A deputy appointed for today (owner 2026-12-14: when the supervisor is off, somebody else can file in their place). */
export function isOtDeputy(userId: number, branchId: number, today = todayBkk()): boolean {
  return !!getDb().prepare("SELECT 1 FROM ot_filers WHERE branch_id = ? AND user_id = ? AND from_date <= ? AND (to_date IS NULL OR to_date >= ?) LIMIT 1").get(branchId, userId, today, today);
}

/** Who may file for a branch: the primary filers and today's deputies. */
export function canFileOtBatch(user: { id: number; role: string }, branchId: number | null): boolean {
  if (branchId == null) return false;
  return isPrimaryOtFiler(user, branchId) || isOtDeputy(user.id, branchId);
}

export type OtDeputy = { id: number; userId: number; name: string; fromDate: string; toDate: string | null; addedByName: string | null };
export function listOtDeputies(branchId: number): OtDeputy[] {
  return (getDb().prepare(`SELECT f.id, f.user_id, COALESCE(NULLIF(u.nickname_th,''), u.display_name) AS name, f.from_date, f.to_date, ab.display_name AS added_by
      FROM ot_filers f JOIN users u ON u.id = f.user_id LEFT JOIN users ab ON ab.id = f.added_by
      WHERE f.branch_id = ? AND (f.to_date IS NULL OR f.to_date >= date('now', '+7 hours')) ORDER BY f.from_date, f.id`).all(branchId) as
    Array<{ id: number; user_id: number; name: string; from_date: string; to_date: string | null; added_by: string | null }>)
    .map((r) => ({ id: r.id, userId: r.user_id, name: r.name, fromDate: r.from_date, toDate: r.to_date, addedByName: r.added_by }));
}

function addMinutes(hhmm: string, minutes: number): string | null {
  const [h, m] = hhmm.split(":").map(Number);
  const t = h * 60 + m + minutes;
  if (t >= 24 * 60) return null;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

export function fileOtBatch(
  db: Database.Database,
  a: { branchId: number; filedBy: number; workDate: string; groups: OtBatchGroup[]; overReason?: string | null; dry?: boolean }
): OtBatchResult {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.workDate)) return { ok: false, error: "bad_date" };
  const today = todayBkk();
  if (a.workDate < today) return { ok: false, error: "past_date" };
  const horizon = new Date(new Date(`${today}T00:00:00Z`).getTime() + 30 * 86400_000).toISOString().slice(0, 10);
  if (a.workDate > horizon) return { ok: false, error: "too_far" };

  // one person once: the longest time given wins
  const best = new Map<number, number>();
  for (const g of a.groups) for (const id of g.userIds) if (g.minutes > 0 && g.minutes <= 600) best.set(id, Math.max(best.get(id) ?? 0, Math.round(g.minutes)));
  if (!best.size) return { ok: false, error: "no_people" };

  const problems: OtBatchProblem[] = [];
  const rows: Array<{ userId: number; minutes: number; until: string; cost: number; own: number; area: string }> = [];
  for (const [userId, minutes] of best) {
    const prob = (error: OtBatchProblem["error"]) => problems.push({ userId, name: nameOf(db, userId), error });
    const end = scheduledShiftEndForUserDate(userId, a.branchId, a.workDate);
    if (!end) { prob("no_shift"); continue; }
    const until = addMinutes(end, minutes);
    if (!until) { prob("past_midnight"); continue; }
    if (isWorkDateInPaidPeriod(db, userId, a.workDate)) { prob("period_paid"); continue; }
    if (payCycleCheck(db, { userId, branchId: a.branchId, workDate: a.workDate, today }).closed) { prob("pay_cycle_closed"); continue; }
    const ex = db.prepare("SELECT status, COALESCE(est_cost,0) c FROM ot_requests WHERE user_id = ? AND work_date = ?").get(userId, a.workDate) as { status: string; c: number } | undefined;
    if (ex?.status === "approved") { prob("already_approved"); continue; }
    const cost = estimateOt(userId, a.branchId, a.workDate, null, until).cost;
    rows.push({ userId, minutes, until, cost, own: ex?.status === "pending" ? ex.c : 0, area: rosterAreaOf(db, a.branchId, userId, a.workDate) });
  }
  if (!rows.length) return { ok: false, error: "all_failed", problems };

  const estTotal = Math.round(rows.reduce((s, r) => s + r.cost, 0) * 100) / 100;
  const own = rows.reduce((s, r) => s + r.own, 0);
  const bud = otBudget(a.branchId, a.workDate.slice(0, 7), today);
  const room = bud.headroom == null ? null : bud.headroom + own;
  const overAmount = room != null && estTotal > room + 0.004 ? Math.round((estTotal - room) * 100) / 100 : 0;
  const over = overAmount > 0;
  const reason = a.overReason?.trim() || null;
  if (over && (reason?.length ?? 0) < 5 && !a.dry) return { ok: false, error: "over_budget_reason_required", overAmount, problems };
  if (a.dry) return { ok: true, batchId: null, people: rows.length, estTotal, overBudget: over, overAmount, problems };

  const nowIso = new Date().toISOString();
  const batchId = db.transaction(() => {
    const id = Number(db.prepare(`INSERT INTO ot_batches (branch_id, work_date, area, filed_by, reason, over_budget, over_amount, est_total, created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(a.branchId, a.workDate, [...new Set(rows.map((r) => r.area).filter(Boolean))].join(" · "), a.filedBy, over ? reason : null, over ? 1 : 0, overAmount, estTotal, nowIso).lastInsertRowid);
    for (const r of rows) {
      db.prepare(`
        INSERT INTO ot_requests (user_id, branch_id, work_date, requested_until, status, created_at, batch_id, req_minutes, source, est_cost, over_budget, over_budget_reason, over_quota, over_quota_kind, area)
        VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, 'lead', ?, ?, ?, ?, ?, ?)
        ON CONFLICT (user_id, work_date) DO UPDATE SET
          requested_until = excluded.requested_until, branch_id = excluded.branch_id, status = 'pending', decided_by = NULL, decided_at = NULL, note = NULL,
          batch_id = excluded.batch_id, req_minutes = excluded.req_minutes, source = 'lead', est_cost = excluded.est_cost,
          over_budget = excluded.over_budget, over_budget_reason = excluded.over_budget_reason, over_quota = excluded.over_quota, over_quota_kind = excluded.over_quota_kind, area = excluded.area
      `).run(r.userId, a.branchId, a.workDate, r.until, nowIso, id, r.minutes, r.cost, over ? 1 : 0, over ? reason : null, over ? 1 : 0, over ? "month" : null, r.area || null);
    }
    return id;
  })();
  return { ok: true, batchId, people: rows.length, estTotal, overBudget: over, overAmount, problems };
}

export type OtBatchView = {
  id: number; branchId: number; branchName: string; workDate: string; area: string; filedByName: string; reason: string | null;
  overBudget: boolean; overAmount: number; estTotal: number; pending: number; approved: number; rejected: number;
  groups: Array<{ minutes: number; names: string[] }>;
};

export function otBatchView(db: Database.Database, id: number): OtBatchView | null {
  const b = db.prepare(`SELECT b.*, br.name AS branch_name, COALESCE(NULLIF(u.nickname_th,''), u.display_name) AS by_name FROM ot_batches b JOIN branches br ON br.id = b.branch_id JOIN users u ON u.id = b.filed_by WHERE b.id = ?`).get(id) as
    { id: number; branch_id: number; branch_name: string; work_date: string; area: string; by_name: string; reason: string | null; over_budget: number; over_amount: number; est_total: number } | undefined;
  if (!b) return null;
  const rows = db.prepare(`SELECT o.status, o.req_minutes AS m, COALESCE(NULLIF(u.nickname_th,''), u.display_name) AS name FROM ot_requests o JOIN users u ON u.id = o.user_id WHERE o.batch_id = ? ORDER BY o.req_minutes DESC, u.display_name`).all(id) as Array<{ status: string; m: number; name: string }>;
  const g = new Map<number, string[]>();
  for (const r of rows) g.set(r.m, [...(g.get(r.m) ?? []), r.name]);
  return {
    id: b.id, branchId: b.branch_id, branchName: b.branch_name, workDate: b.work_date, area: b.area, filedByName: b.by_name, reason: b.reason,
    overBudget: !!b.over_budget, overAmount: b.over_amount, estTotal: b.est_total,
    pending: rows.filter((r) => r.status === "pending").length, approved: rows.filter((r) => r.status === "approved").length, rejected: rows.filter((r) => r.status === "rejected").length,
    groups: [...g.entries()].map(([minutes, names]) => ({ minutes, names }))
  };
}

export const minutesLabel = (m: number): string => (m % 60 === 0 ? `${m / 60} ชั่วโมง` : m > 60 ? `${Math.floor(m / 60)} ชั่วโมง ${m % 60} นาที` : `${m} นาที`);

// ── decision (shared by the LINE card; the approval menu uses the per-row route) ──

/** Approve or reject every still-pending row of the request. Rejecting needs a reason (kept in `note`, shown to the supervisor and the staff). */
export function decideOtBatch(db: Database.Database, batchId: number, actorId: number, decision: "approved" | "rejected", reason?: string | null): { changed: number } {
  const nowIso = new Date().toISOString();
  const note = decision === "rejected" ? (reason?.trim() || null) : null;
  const r = db.prepare("UPDATE ot_requests SET status = ?, decided_by = ?, decided_at = ?, note = ? WHERE batch_id = ? AND status = 'pending'").run(decision, actorId, nowIso, note, batchId);
  return { changed: r.changes };
}

// ── LINE card ──

const SEC = 7 * 86400;
const sign = (body: string, secret: string) => crypto.createHmac("sha256", secret).update(body).digest("hex").slice(0, 20);
/** postback data: owl_otb:<batch id>:<expiry>:<sig>. Anyone may press, but only an executive of the branch is let through. */
export function otBatchData(batchId: number, secret: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const body = `owl_otb:${batchId}:${nowSec + SEC}`;
  return `${body}:${sign(body, secret)}`;
}

const fmt = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 2 });
const thDate = (d: string) => {
  const dt = new Date(`${d}T00:00:00Z`);
  const days = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
  const months = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
  return `วัน${days[dt.getUTCDay()]}ที่ ${dt.getUTCDate()} ${months[dt.getUTCMonth()]} ${dt.getUTCFullYear() + 543}`;
};

export function otBatchFlex(v: OtBatchView, secret: string, appUrl: string): { type: "flex"; altText: string; contents: unknown } {
  const people = v.groups.reduce((s, g) => s + g.names.length, 0);
  const text = (t: string, o: Record<string, unknown> = {}) => ({ type: "text", text: t, size: "sm", color: "#1a1a2e", wrap: true, ...o });
  const body: unknown[] = [
    text(`${v.area ? `${v.area} · ` : ""}${people} คน`, { weight: "bold", size: "md" }),
    ...v.groups.flatMap((g) => [text(`ค่าล่วงเวลา ${minutesLabel(g.minutes)} (${g.names.length} คน)`, { weight: "bold", margin: "md" }), text(g.names.join(", "), { color: "#475569" })]),
    text(`ยอดประมาณ ฿${fmt(v.estTotal)}`, { margin: "md" }),
    text(`ผู้ขอ ${v.filedByName}`, { color: "#64748b", size: "xs" })
  ];
  if (v.overBudget) body.push(text(`⚠ การขอค่าล่วงเวลาเกินงบประมาณ ฿${fmt(v.overAmount)}${v.reason ? ` · เหตุผล: ${v.reason}` : ""}`, { color: "#b42318", weight: "bold", margin: "md" }));
  return {
    type: "flex", altText: `ขอทำงานล่วงเวลา ${thDate(v.workDate)} ${people} คน`,
    contents: {
      type: "bubble", size: "giga",
      header: { type: "box", layout: "vertical", backgroundColor: "#4C2FBF", paddingAll: "18px", contents: [
        { type: "text", text: "ขอทำงานล่วงเวลา · รออนุมัติ", color: "#C9BEF5", size: "xxs", weight: "bold" },
        { type: "text", text: thDate(v.workDate), color: "#ffffff", size: "lg", weight: "bold", wrap: true, margin: "sm" }
      ] },
      body: { type: "box", layout: "vertical", spacing: "xs", paddingAll: "18px", contents: body },
      footer: { type: "box", layout: "horizontal", spacing: "sm", contents: [
        { type: "button", style: "secondary", action: { type: "uri", label: "ไม่อนุมัติ (ใส่เหตุผล)", uri: `${appUrl}/admin/persona/ot-approvals?batch=${v.id}` } },
        { type: "button", style: "primary", color: "#15803d", action: { type: "postback", label: "อนุมัติ", data: otBatchData(v.id, secret) } }
      ] }
    }
  };
}

/** The approve button. Returns the text to reply in the group, or null to stay silent (forged / unrelated). */
export function handleOtBatchPostback(db: Database.Database, a: { data: string; lineUserId?: string; secret: string; nowSec?: number }): string | null {
  const p = a.data.split(":");
  if (p.length !== 4 || p[0] !== "owl_otb") return null;
  const good = sign(p.slice(0, 3).join(":"), a.secret);
  if (p[3].length !== good.length || !crypto.timingSafeEqual(Buffer.from(p[3]), Buffer.from(good))) return null;
  if ((a.nowSec ?? Math.floor(Date.now() / 1000)) > Number(p[2])) return "ปุ่มอนุมัติหมดอายุแล้ว กรุณาอนุมัติในเมนูอนุมัติของนกฮูกครับ";
  const batch = db.prepare("SELECT id, branch_id FROM ot_batches WHERE id = ?").get(Number(p[1])) as { id: number; branch_id: number } | undefined;
  if (!batch) return null;
  const u = a.lineUserId ? db.prepare("SELECT id FROM users WHERE line_user_id = ? AND status NOT IN ('disabled','resigned','terminated')").get(a.lineUserId) as { id: number } | undefined : undefined;
  if (!u || !executivesFor(batch.branch_id).includes(u.id)) return "ท่านไม่มีสิทธิ์อนุมัติค่าล่วงเวลาของสาขานี้ครับ ผู้อนุมัติคือผู้บริหารที่ได้รับมอบหมาย";
  const res = decideOtBatch(db, batch.id, u.id, "approved");
  return res.changed ? `อนุมัติค่าล่วงเวลา ${res.changed} คนแล้วครับ` : "คำขอนี้มีผลการอนุมัติแล้วครับ";
}
