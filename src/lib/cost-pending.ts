// "Complete" COG and COL for the 100% rule card (owner 2026-12-11: "ทำไมค่าแรงมีแค่นี้ COL หายไปไหนหมด · COG ด้วย คำนวณให้ครบ").
// The booked numbers only hold what is already in ACCOUNTA: confirmed bills, and payroll that was calculated → finalized → paid → POSTED. Whatever has
// not got that far is invisible. This adds, as separate labelled pieces so the owner can see where each baht comes from:
//   COG  + bills waiting for review (LINE drafts already put in the วัตถุดิบ category)
//        + purchase requests approved/ordered/received but not billed yet (held)
//   COL  + payroll rounds computed but not yet posted to ACCOUNTA (net + WHT + SSO of the lines, by the days worked at this branch)
//        + days worked that no payroll round covers yet (estimate: part-timers hours × hourly rate, full-timers salary ÷ 30 per day; OT / service charge not included)
// All of it is an estimate until the books catch up; nothing here is written anywhere.

import type Database from "better-sqlite3";
import { getDb } from "./db";
import { PR_SHARE_SQL } from "./purchase-quota";
import { allocateLaborCostByBranch } from "./payroll-branch-cost";
import { branchBaseHourlyRate, pairShifts } from "./payroll-compute";

const round2 = (n: number) => Math.round(n * 100) / 100;
const COMMITTED = ["submitted", "approved", "ordered", "received"];
const bkkDate = (iso: string) => new Date(new Date(iso).getTime() + 7 * 3600_000).toISOString().slice(0, 10);
const dayDiff = (a: string, b: string) => Math.round((new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime()) / 86400_000);

export type PendingPiece = { label: string; amount: number; hint?: string };
export type PendingCosts = {
  cog: PendingPiece[]; col: PendingPiece[]; cogTotal: number; colTotal: number;
  /** days worked in the range that no payroll round covers yet, and whose pay could not be estimated (no salary / hourly rate on file) */
  notRunDays: number; noRatePeople: string[];
};

function branchIdsOf(db: Database.Database, o: { branchId?: number | null; companyId?: number | null }): number[] {
  if (o.branchId != null) return [o.branchId];
  if (o.companyId != null) return (db.prepare("SELECT id FROM branches WHERE company_id = ?").all(o.companyId) as Array<{ id: number }>).map((r) => r.id);
  return (db.prepare("SELECT id FROM branches").all() as Array<{ id: number }>).map((r) => r.id);
}

export function pendingCosts(o: { branchId?: number | null; companyId?: number | null; start: string; end: string; today: string }): PendingCosts {
  const db = getDb();
  const ids = branchIdsOf(db, o);
  const out: PendingCosts = { cog: [], col: [], cogTotal: 0, colTotal: 0, notRunDays: 0, noRatePeople: [] };
  if (ids.length === 0) return out;
  const q = ids.map(() => "?").join(",");
  const gd = (db.prepare("SELECT name FROM accounta_categories WHERE code = 'GD'").get() as { name: string } | undefined)?.name;

  // ── COG ─────────────────────────────────────────────────────────────────────────────────────────────────────
  if (gd) {
    const draft = (db.prepare(`SELECT COALESCE(SUM(amount_total),0) a, COUNT(*) n FROM accounta_expenses WHERE review_status = 'draft' AND category = ? AND branch_id IN (${q}) AND bill_date BETWEEN ? AND ?`).get(gd, ...ids, o.start, o.end)) as { a: number; n: number };
    if (draft.a > 0) out.cog.push({ label: "บิลรอตรวจ (LINE)", amount: round2(draft.a), hint: `${draft.n} บิลที่ส่งเข้ามาแล้วแต่ยังไม่ได้ยืนยันในบัญชี` });
    const held = (db.prepare(`SELECT COALESCE(SUM(share),0) a, COUNT(DISTINCT pr_id) n FROM (${PR_SHARE_SQL}) WHERE category = ? AND branch_id IN (${q}) AND status IN (${COMMITTED.map(() => "?").join(",")}) AND substr(COALESCE(needed_date, created_at),1,10) BETWEEN ? AND ?`).get(gd, ...ids, ...COMMITTED, o.start, o.end)) as { a: number; n: number };
    if (held.a > 0) out.cog.push({ label: "ใบขอซื้อที่ผูกพันแล้ว ยังไม่ลงบิล", amount: round2(held.a), hint: `${held.n} ใบ อนุมัติ/สั่งซื้อ/รับของแล้วแต่ยังไม่ผูกบิล · ถ้าบิลลงบัญชีแล้วแต่ยังไม่ผูกกับใบขอซื้อ อาจนับซ้ำ — ผูกบิลเพื่อให้ตัวเลขถูก` });
  }

  const lab = accruedLabour({ branchIds: ids, start: o.start, end: o.end, today: o.today });
  out.col = lab.pieces; out.notRunDays = lab.notRunDays; out.noRatePeople = lab.noRatePeople;

  out.cogTotal = round2(out.cog.reduce((s, p) => s + p.amount, 0));
  out.colTotal = round2(out.col.reduce((s, p) => s + p.amount, 0));
  return out;
}

export type AccruedLabour = { pieces: PendingPiece[]; total: number; notRunDays: number; noRatePeople: string[] };

/** Labour cost of [start, end] that payroll has not posted to ACCOUNTA yet, REAL TIME (owner 2026-12-11): rounds computed but not posted, plus every day worked
 *  (time clock) that no round covers — part-timers hours × rate, full-timers salary ÷ 30 a day. It is what the month's labour budget ("COL") should already count. */
export function accruedLabour(o: { branchIds: number[]; start: string; end: string; today: string }): AccruedLabour {
  const db = getDb();
  const ids = o.branchIds;
  const out: AccruedLabour = { pieces: [], total: 0, notRunDays: 0, noRatePeople: [] };
  if (ids.length === 0) return out;
  const q = ids.map(() => "?").join(",");
  const periods = db.prepare(
    `SELECT id, branch_id, period_start, period_end, status FROM payroll_periods
      WHERE status != 'cancelled' AND posted_at IS NULL AND period_start <= ? AND period_end >= ?
        AND (branch_id IS NULL OR branch_id IN (${q}))`
  ).all(o.end, o.start, ...ids) as Array<{ id: number; branch_id: number | null; period_start: string; period_end: string; status: string }>;
  let unposted = 0;
  const coveredDays = new Map<number, Set<string>>();   // every period with lines (posted or not) covers its dates for that person
  const cover = (uid: number, s: string, e: string) => { let set = coveredDays.get(uid); if (!set) { set = new Set(); coveredDays.set(uid, set); } for (let d = s; d <= e; d = new Date(new Date(`${d}T00:00:00Z`).getTime() + 86400_000).toISOString().slice(0, 10)) set.add(d); };
  for (const p of periods) {
    const lines = db.prepare("SELECT user_id, net_pay, tax_amount, sso_amount FROM payroll_lines WHERE period_id = ?").all(p.id) as Array<{ user_id: number; net_pay: number; tax_amount: number; sso_amount: number }>;
    const len = dayDiff(p.period_start, p.period_end) + 1;
    const ov = Math.max(0, dayDiff(p.period_start > o.start ? p.period_start : o.start, (p.period_end < o.end ? p.period_end : o.end)) + 1) / len;
    for (const l of lines) {
      const gross = round2((l.net_pay || 0) + (l.tax_amount || 0) + (l.sso_amount || 0));
      if (!(gross > 0)) continue;
      const mine = p.branch_id != null ? gross : allocateLaborCostByBranch(db, l.user_id, p.period_start, p.period_end, gross).filter((s) => ids.includes(s.branchId)).reduce((a, s) => a + s.amount, 0);
      unposted += mine * ov;
      cover(l.user_id, p.period_start, p.period_end);
    }
  }
  // posted rounds also cover their days (already in the booked COL)
  for (const p of db.prepare(`SELECT id, period_start, period_end FROM payroll_periods WHERE status != 'cancelled' AND posted_at IS NOT NULL AND period_start <= ? AND period_end >= ?`).all(o.end, o.start) as Array<{ id: number; period_start: string; period_end: string }>)
    for (const l of db.prepare("SELECT user_id FROM payroll_lines WHERE period_id = ?").all(p.id) as Array<{ user_id: number }>) cover(l.user_id, p.period_start, p.period_end);
  if (unposted > 0) out.pieces.push({ label: "เงินเดือนที่คำนวณแล้ว ยังไม่ลงบัญชี", amount: round2(unposted), hint: "รอบเงินเดือนที่ยังไม่ได้กด “ลงบัญชี” (เงินสุทธิ + ภาษีหัก ณ ที่จ่าย + ประกันสังคม)" });

  const from = new Date(`${o.start}T00:00:00+07:00`).toISOString();
  const toDay = o.end < o.today ? o.end : o.today;
  const to = new Date(`${toDay}T23:59:59+07:00`).toISOString();
  let est = 0;
  const entries = db.prepare(`SELECT user_id, branch_id, ts, type FROM time_entries WHERE branch_id IN (${q}) AND ts >= ? AND ts <= ? ORDER BY ts`).all(...ids, from, to) as Array<{ user_id: number; branch_id: number; ts: string; type: "in" | "out" }>;
  const byUser = new Map<number, typeof entries>();
  for (const e of entries) { const l = byUser.get(e.user_id) ?? []; l.push(e); byUser.set(e.user_id, l); }
  const rateOf = db.prepare("SELECT display_name, employment_type, hourly_rate, monthly_salary FROM users WHERE id = ?");
  const noRate = new Set<string>();
  const dayFraction = new Map<string, number>();
  for (const [uid, list] of byUser) {
    const u = rateOf.get(uid) as { display_name: string; employment_type: string | null; hourly_rate: number | null; monthly_salary: number | null } | undefined;
    if (!u) continue;
    const covered = coveredDays.get(uid);
    const minutesByDay = new Map<string, number>();
    for (const s of pairShifts(list.map((e) => ({ user_id: uid, ts: e.ts, type: e.type }))).shifts) {
      const d = bkkDate(s.startTs);
      if (d < o.start || d > toDay || covered?.has(d)) continue;
      minutesByDay.set(d, (minutesByDay.get(d) ?? 0) + s.durationMinutes);
    }
    if (minutesByDay.size === 0) continue;
    out.notRunDays += minutesByDay.size;
    void dayFraction;
    if (u.employment_type === "ft" && (u.monthly_salary ?? 0) > 0) est += (u.monthly_salary as number) / 30 * minutesByDay.size;
    else {
      const rate = (u.hourly_rate ?? 0) > 0 ? (u.hourly_rate as number) : branchBaseHourlyRate(db, list[0].branch_id, 0);
      if (!(rate > 0)) { noRate.add(u.display_name); continue; }
      est += rate * ([...minutesByDay.values()].reduce((a, m) => a + m, 0) / 60);
    }
  }
  out.noRatePeople = [...noRate];
  if (est > 0) out.pieces.push({ label: "วันทำงานที่ยังไม่มีรอบเงินเดือน (ประมาณการ)", amount: round2(est), hint: "พาร์ทไทม์ = ชั่วโมงทำงาน × ค่าแรงต่อชั่วโมง · พนักงานประจำ = เงินเดือน ÷ 30 ต่อวัน · ยังไม่รวม OT/เซอร์วิสชาร์จ" });

  out.total = round2(out.pieces.reduce((s, p) => s + p.amount, 0));
  return out;
}

