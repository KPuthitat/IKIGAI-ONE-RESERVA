// Staff accident statistics for the home page (owner 2026-12-05).
//
// Two counters — accidents AT work (e.g. knife cuts) and accidents OUTSIDE work (traffic, e.g. a
// motorcycle fall) — plus "days without an accident". Counting starts on the effective date of the latest
// insurance policy year (a setting, owner 2026-12-05) and resets every 1 Jan after that year. Source = IR
// reports in the two safety categories (an actual incident that was not dismissed), per branch.

import { getDb } from "./db";
import { SAFETY_WORK_KEY, SAFETY_OFFWORK_KEY } from "./ir-vocab";

/** Used until the owner sets the real policy date. */
export const SAFETY_START_DEFAULT = "2026-12-01";

/** The configured first counting day (YYYY-MM-DD), or the default. */
export function getSafetyStartDate(): string {
  try {
    const row = getDb().prepare("SELECT safety_count_start AS d FROM system_settings WHERE id = 1").get() as { d: string | null } | undefined;
    if (row?.d && /^\d{4}-\d{2}-\d{2}$/.test(row.d)) return row.d;
  } catch { /* fall through */ }
  return SAFETY_START_DEFAULT;
}

export function setSafetyStartDate(date: string | null): void {
  getDb().prepare("UPDATE system_settings SET safety_count_start = ? WHERE id = 1").run(date);
}

export type SafetyStats = {
  windowStart: string;          // YYYY-MM-DD the current counting window began
  workCount: number;
  offworkCount: number;
  lastAccidentDate: string | null;
  daysFree: number;             // days since the last accident (or since windowStart when there is none)
};

/** Counting window start for a Bangkok date: 1 Jan of that year, but never before the configured first day
 *  (so in the policy's first year it is the policy date, and from the next 1 Jan it resets to 1 Jan). */
export function safetyWindowStart(todayBkk: string, startDate: string): string {
  const jan1 = `${todayBkk.slice(0, 4)}-01-01`;
  return jan1 > startDate ? jan1 : startDate;
}

function daysBetween(a: string, b: string): number {
  return Math.max(0, Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000));
}

/** Pure: stats from the accident rows (category + occurred date). */
export function computeSafetyStats(rows: Array<{ category: string; date: string }>, todayBkk: string, startDate: string): SafetyStats | null {
  if (todayBkk < startDate) return null;
  const windowStart = safetyWindowStart(todayBkk, startDate);
  let work = 0, off = 0;
  let last: string | null = null;
  for (const r of rows) {
    if (r.date < windowStart || r.date > todayBkk) continue;
    if (r.category === SAFETY_WORK_KEY) work++;
    else if (r.category === SAFETY_OFFWORK_KEY) off++;
    else continue;
    if (last == null || r.date > last) last = r.date;
  }
  return {
    windowStart, workCount: work, offworkCount: off, lastAccidentDate: last,
    daysFree: daysBetween(last ?? windowStart, todayBkk)
  };
}

export function getSafetyStats(branchId: number, todayBkk: string): SafetyStats | null {
  const startDate = getSafetyStartDate();
  if (todayBkk < startDate) return null;
  const rows = getDb().prepare(
    `SELECT category, substr(occurred_at, 1, 10) AS date
       FROM ir_reports
      WHERE branch_id = ? AND category IN (?, ?)
        AND incident_type = 'actual' AND status != 'dismissed'
        AND substr(occurred_at, 1, 10) >= ?`
  ).all(branchId, SAFETY_WORK_KEY, SAFETY_OFFWORK_KEY, safetyWindowStart(todayBkk, startDate)) as Array<{ category: string; date: string }>;
  return computeSafetyStats(rows, todayBkk, startDate);
}

export type SafetyClaims = { claims: number; amount: number };

/** Admin-only: insurance claims on accident reports in the current window (all branches the caller passes). */
export function getSafetyClaims(branchId: number, todayBkk: string): SafetyClaims {
  const row = getDb().prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(insurance_amount), 0) AS amt
       FROM ir_reports
      WHERE branch_id = ? AND category IN (?, ?) AND insurance_claimed = 1 AND status != 'dismissed'
        AND substr(occurred_at, 1, 10) >= ?`
  ).get(branchId, SAFETY_WORK_KEY, SAFETY_OFFWORK_KEY, safetyWindowStart(todayBkk, getSafetyStartDate())) as { n: number; amt: number };
  return { claims: row.n, amount: Math.round(row.amt * 100) / 100 };
}

/** Short safety reminders, rotated by day of the year (the two risks: knife cuts, riding). */
export const SAFETY_TIPS = [
  "ใช้มีดให้คมและจับให้มั่น ตัดบนเขียงที่ไม่ลื่นเสมอ",
  "ห้ามรับมีดจากมือ วางลงบนโต๊ะก่อนส่งต่อ",
  "ขับขี่รถจักรยานยนต์ ต้องสวมหมวกนิรภัยและติดกระดุมให้แน่นทุกครั้ง",
  "ฝนตกถนนลื่น ชะลอความเร็วและเว้นระยะห่างให้มากขึ้น",
  "ง่วงหรือเหนื่อยล้า พักก่อนขับรถกลับบ้าน",
  "มีดบาด ล้างแผลและแจ้งหัวหน้างานทันที อย่ารอให้อักเสบ"
];

export function safetyTipFor(todayBkk: string): string {
  const doy = Math.floor((Date.parse(`${todayBkk}T00:00:00Z`) - Date.parse(`${todayBkk.slice(0, 4)}-01-01T00:00:00Z`)) / 86_400_000);
  return SAFETY_TIPS[doy % SAFETY_TIPS.length];
}
