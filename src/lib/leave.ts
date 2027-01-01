// Server-side helpers สำหรับระบบลา (PERSONA Phase 1C)
// ไฟล์นี้ใช้ node:fs/node:path → import ได้เฉพาะ server (route.ts / page.tsx)
// ห้าม import จาก "use client" component → ใช้ ./leave-types แทน
import { getDb } from "./db";
import { closureHolidayDaysUsed } from "./holiday-closures";
import fs from "node:fs";
import path from "node:path";
import {
  ALL_LEAVE_TYPES, type LeaveType, type LeaveTypeRow, type PublicHoliday, type QuotaInfo
} from "./leave-types";

export { ALL_LEAVE_TYPES };
export type { LeaveType, LeaveTypeRow, PublicHoliday, QuotaInfo };

export function getAllLeaveTypes(): LeaveTypeRow[] {
  return getDb().prepare(
    "SELECT * FROM leave_types ORDER BY sort_order"
  ).all() as LeaveTypeRow[];
}

/** ประเภทการลาที่พนักงานคนนี้มีสิทธิ์ขอ — กรองตาม gender + employment_type + pre-approval */
export function getEligibleLeaveTypesForUser(user: {
  id: number;
  gender: string | null;
  employment_type: string | null;
}): LeaveTypeRow[] {
  const all = getAllLeaveTypes();
  const unlocked = getDb().prepare(
    "SELECT type FROM leave_unlocks WHERE user_id = ?"
  ).all(user.id) as Array<{ type: string }>;
  const unlockedSet = new Set(unlocked.map((u) => u.type));

  return all.filter((t) => {
    // gender filter — ถ้า user ยังไม่ระบุเพศ ให้ผ่านทุกประเภท (ไม่บล็อก)
    if (user.gender && t.gender_eligibility !== "all" && t.gender_eligibility !== user.gender) {
      return false;
    }
    // employment filter
    if (user.employment_type && t.employment_eligibility !== "all" && t.employment_eligibility !== user.employment_type) {
      return false;
    }
    // ถ้า user ไม่มี employment_type แต่ type นี้ requires PT/FT → ซ่อน
    // ตัวอย่าง pt_emergency จะไม่โผล่ถ้า user ยังไม่ตั้ง employment_type
    if (!user.employment_type && t.employment_eligibility !== "all") {
      return false;
    }
    // pre-approval gate
    if (t.requires_pre_approval && !unlockedSet.has(t.code)) {
      return false;
    }
    return true;
  });
}

/** ชั่วโมงที่ใช้ไปแล้วในปีนี้ — แปลง days → hours (1 day = 8h). yearOverride
 *  (YYYY) วัดปีอื่นได้ (เช่น ตรวจโควตาของใบลาย้อนปี) — default = ปีปัจจุบัน BKK. */
export function getLeaveHoursUsedThisYear(userId: number, type: LeaveType, yearOverride?: string, opts?: { excludeYearEnd?: boolean }): number {
  const year = yearOverride ?? new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 4);
  const row = getDb().prepare(`
    SELECT COALESCE(SUM(
      CASE WHEN hours IS NOT NULL THEN hours ELSE days * 8 END
    ), 0) AS total_hours
    FROM leave_requests
    WHERE user_id = ? AND type = ?
      AND status IN ('pending','approved')
      AND substr(date_from, 1, 4) = ?
  `).get(userId, type, year) as { total_hours: number };
  let hours = Number(row.total_hours) || 0;
  // วันหยุดประเพณีที่ "ใช้สิทธิ์" ตอนมาทำงาน (owner 2026-08-04) — แต่ละวันตัดโควตา
  // 1 วัน (8 ชม.) เหมือนได้ลาหยุดไปแล้ว (แต่มาทำงานได้ 2 เท่าแทน). นับรวมเป็น "ใช้ไป".
  if (type === "holiday") {
    const c = getDb().prepare(`
      SELECT COUNT(*) AS n FROM holiday_work_choices
      WHERE user_id = ? AND choice = 'use' AND substr(work_date, 1, 4) = ?
    `).get(userId, year) as { n: number };
    hours += (Number(c.n) || 0) * 8;
    // days the branch closed for everyone on a public holiday (owner 2027-01-02)
    hours += closureHolidayDaysUsed(userId, year) * 8;
  }
  // days decided at the year end (carried over or taken as money) leave that year's balance (owner 2027-01-02)
  if (!opts?.excludeYearEnd) {
    const y = getDb().prepare("SELECT COALESCE(SUM(carry_days + cash_days), 0) AS d FROM leave_yearend_choices WHERE user_id = ? AND leave_type = ? AND from_year = ? AND status IN ('pending','approved')").get(userId, type, Number(year)) as { d: number };
    hours += (Number(y.d) || 0) * 8;
  }
  return hours;
}

// ── วันหยุดประเพณีแบบสะสมรายเดือน (owner 2026-08-03) ───────────────────────
// กฎหมายให้ 13 วัน/ปี. แทนที่จะให้ก้อนเดียว (คนเข้าครึ่งปีหลังจะได้ไม่เป็นธรรม)
// เราสะสมตามอายุงานจริง ~13/12 ≈ 1.08 วัน/เดือน จากเดือนที่เข้างาน รีเซ็ตต้นปีปฏิทิน.
export const TRADITIONAL_HOLIDAY_ANNUAL_DAYS = 13;

/** จำนวนวันหยุดประเพณีที่ "สะสมได้แล้ว" ในปี `year` ณ วันที่ `asOfBkk` (YYYY-MM-DD, เวลาไทย).
 *  สะสม ANNUAL/12 ต่อเดือน (นับรวมเดือนปัจจุบัน) ตั้งแต่เดือนที่เข้างาน (ถ้าเข้าปีนี้)
 *  หรือ ม.ค. (ถ้าเข้าก่อนปีนี้). Pure — เทสได้. */
export function traditionalHolidayAccruedDays(
  hireDate: string | null, year: number, asOfBkk: string
): number {
  const perMonth = TRADITIONAL_HOLIDAY_ANNUAL_DAYS / 12;
  const asOfYear = Number(asOfBkk.slice(0, 4));
  if (asOfYear < year) return 0;                 // ปีที่ขอ ยังมาไม่ถึง
  const endMonth = asOfYear > year ? 12 : Number(asOfBkk.slice(5, 7));
  let startMonth = 1;
  if (hireDate) {
    const hy = Number(hireDate.slice(0, 4));
    if (hy > year) return 0;                     // ยังไม่ได้เข้างานในปีนี้
    if (hy === year) startMonth = Number(hireDate.slice(5, 7));
  }
  const months = Math.max(0, endMonth - startMonth + 1);
  const accrued = Math.min(TRADITIONAL_HOLIDAY_ANNUAL_DAYS, months * perMonth);
  return Math.round(accrued * 100) / 100;
}

/** Quota override ของ user (ถ้ามี) มิฉะนั้นคืน default จาก leave_types.
 *  พิเศษ: 'holiday' (วันหยุดประเพณีสะสม) คิดตามอายุงาน ไม่ใช่ก้อนคงที่ (owner 2026-08-03). */
export function getEffectiveQuotaDays(
  userId: number, type: LeaveTypeRow, opts?: { year?: number; asOf?: string }
): number | null {
  const row = getDb().prepare(
    "SELECT quota_days FROM user_leave_quotas WHERE user_id = ? AND type = ?"
  ).get(userId, type.code) as { quota_days: number } | undefined;
  const carriedIn = (y: number): number => Number((getDb().prepare("SELECT COALESCE(SUM(carry_days), 0) AS d FROM leave_yearend_choices WHERE user_id = ? AND leave_type = ? AND from_year = ? AND status = 'approved'").get(userId, type.code, y - 1) as { d: number }).d) || 0;
  const nowYearBkk = Number(new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 4));
  const quotaYear = opts?.year ?? nowYearBkk;
  if (row) return row.quota_days + carriedIn(quotaYear);               // admin override ชนะเสมอ (+ days carried in from last year)
  if (type.code === "holiday") {
    const u = getDb().prepare("SELECT hire_date FROM users WHERE id = ?")
      .get(userId) as { hire_date: string | null } | undefined;
    const nowBkk = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
    // Accrual is year-scoped (owner 2026-08-04). opts lets a caller measure a
    // DIFFERENT year — e.g. a backdated leave draws on ITS year's quota, and a
    // completed past year has fully accrued (asOf = its Dec 31).
    const year = opts?.year ?? Number(nowBkk.slice(0, 4));
    const asOf = opts?.asOf ?? nowBkk;
    return traditionalHolidayAccruedDays(u?.hire_date ?? null, year, asOf) + carriedIn(year);
  }
  return type.default_quota_days == null ? null : type.default_quota_days + carriedIn(quotaYear);
}

/** โควตาวันหยุดประเพณีคงเหลือ "สำหรับปีของใบลานั้น" (owner 2026-08-04). ใช้ตอน
 *  ตรวจตอนขอลา — ใบลาย้อนปี/ข้ามปีต้องวัดกับโควตา+ยอดใช้ของปีที่ลาจริง ไม่ใช่ปี
 *  ปัจจุบันเสมอ. ปีที่จบไปแล้ว/ปีอนาคต = สะสมครบทั้งปี (asOf = 31 ธ.ค.); ปีนี้ =
 *  สะสม ณ วันนี้. คืน null ถ้าไม่มีเพดาน. */
export function holidayQuotaRemainingForLeave(
  userId: number, type: LeaveTypeRow, dateFrom: string
): number | null {
  const nowBkk = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const nowYear = Number(nowBkk.slice(0, 4));
  const leaveYear = Number(dateFrom.slice(0, 4));
  const asOf = leaveYear === nowYear ? nowBkk : `${leaveYear}-12-31`;
  const quota = getEffectiveQuotaDays(userId, type, { year: leaveYear, asOf });
  if (quota == null) return null;
  const usedDays = getLeaveHoursUsedThisYear(userId, "holiday", String(leaveYear)) / 8;
  return Math.max(0, quota - usedDays);
}

/** สิทธิ์คงเหลือ — แสดงเป็น "X วัน Y ชั่วโมง" (1 วัน = 8 ชม.) */
export function getQuotaInfo(userId: number, type: LeaveTypeRow): QuotaInfo {
  const usedHours = getLeaveHoursUsedThisYear(userId, type.code);
  const quotaDays = getEffectiveQuotaDays(userId, type);
  if (quotaDays == null) {
    return { type: type.code, quota: null, used: +(usedHours / 8).toFixed(2), remaining: null };
  }
  const quotaHours = quotaDays * 8;
  const remainingHours = Math.max(0, quotaHours - usedHours);
  return {
    type: type.code,
    quota: quotaDays,
    used: +(usedHours / 8).toFixed(2),
    remaining: +(remainingHours / 8).toFixed(4)  // ใช้ทศนิยม 4 ตัว ป้องกัน rounding
  };
}

/** สร้างเลขอ้างอิงรูปแบบ [Prefix]YYYYMM + 2-digit sequence ต่อเดือน (Bangkok)
 *  Leave = "L", Resignation = "R" — ดูเดือนนึงมีคำขอเท่าไหร่ได้ทันที */
export function generateRefNo(table: "leave_requests" | "resignation_requests"): string {
  const prefix = table === "leave_requests" ? "L" : "R";
  const bkkMonth = new Date(Date.now() + 7 * 60 * 60 * 1000)
    .toISOString().slice(0, 7).replace("-", "");
  const pattern = `${prefix}${bkkMonth}%`;
  const row = getDb().prepare(
    `SELECT COUNT(*) AS n FROM ${table} WHERE ref_no LIKE ?`
  ).get(pattern) as { n: number };
  const seq = String(row.n + 1).padStart(2, "0");
  return `${prefix}${bkkMonth}${seq}`;
}

/** Format ชั่วโมงเป็น "X วัน Y ชม." (ปัดเศษให้เป็นจำนวนเต็ม) */
export function formatRemainingHours(hours: number): { days: number; hours: number; totalHours: number } {
  const totalH = Math.round(hours * 2) / 2;
  const fullDays = Math.floor(totalH / 8);
  const restH = Math.round(totalH - fullDays * 8);
  return { days: fullDays, hours: restH, totalHours: totalH };
}

// ── Phase 1C v5: Weekend / weekly off-day extension intent detection ────

export type WeekendExtensionInfo = {
  weekendDates: string[];          // วัน Sat/Sun ในช่วงลา
  onWeeklyOffDay: string[];         // วันที่ตรงกับ weekly_off_day ของพนักงาน (HARD block)
  onPublicHoliday: string[];        // วันที่ตรงกับวันหยุดนักขัตฤกษ์ (special-track)
  hasWeekendLeave: boolean;
  fallsOnUserOffDay: boolean;
  fallsOnPublicHoliday: boolean;
};

/** Parse a CSV like "1,2" into a Set<number> of weekday digits (0..6).
 *  Accepts a single int (legacy) too so callers can pass weekly_off_day fallback. */
export function parseWeeklyOffSet(input: string | number | null | undefined): Set<number> {
  if (input == null) return new Set();
  if (typeof input === "number") return new Set([input]);
  const out = new Set<number>();
  for (const tok of input.split(",")) {
    const n = Number(tok.trim());
    if (Number.isInteger(n) && n >= 0 && n <= 6) out.add(n);
  }
  return out;
}

/**
 * ตรวจการลาที่อาจมีเจตนา "ขยายวันหยุด"
 * - เสาร์/อาทิตย์ + วันหยุดนักขัตฤกษ์ → ขอความร่วมมือให้ลาวันอื่น (special-track)
 * - ตรงกับ weekly_off_days → HARD block (วันหยุดอยู่แล้ว ไม่ต้องลา)
 *
 * Accepts either a CSV string ("1,2"), a single number (legacy weekly_off_day),
 * or null (= no rest-day set).
 */
export function detectWeekendExtension(
  weeklyOff: string | number | null,
  dateFrom: string,
  dateTo: string,
  publicHolidayDates: Set<string>
): WeekendExtensionInfo {
  const offSet = parseWeeklyOffSet(weeklyOff);
  const weekendDates: string[] = [];
  const onWeeklyOffDay: string[] = [];
  const onPublicHoliday: string[] = [];
  const start = new Date(`${dateFrom}T00:00:00Z`);
  const end = new Date(`${dateTo}T00:00:00Z`);
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const dow = d.getUTCDay();
    const ds = d.toISOString().slice(0, 10);
    if (dow === 0 || dow === 6) weekendDates.push(ds);
    if (offSet.has(dow)) onWeeklyOffDay.push(ds);
    if (publicHolidayDates.has(ds)) onPublicHoliday.push(ds);
  }
  return {
    weekendDates,
    onWeeklyOffDay,
    onPublicHoliday,
    hasWeekendLeave: weekendDates.length > 0,
    fallsOnUserOffDay: onWeeklyOffDay.length > 0,
    fallsOnPublicHoliday: onPublicHoliday.length > 0
  };
}

// ── Phase 1C v5: Resignation logic ─────────────────────────────────────

/**
 * คำนวณวันสุดท้ายขั้นต่ำที่ต้องทำงาน = วันสุดท้ายของเดือนถัดจากเดือนที่ยื่น
 * ตัวอย่าง: ยื่น 11 เม.ย. → ทำงานถึง 31 พ.ค.
 */
export function computeMinLastWorkingDay(submissionDateStr: string): string {
  const [y, m] = submissionDateStr.split("-").map(Number);
  // เดือนถัดไป (ใส่ +1) แล้วเอาวันสุดท้ายของเดือนนั้น
  // วันสุดท้าย = วันแรกของเดือน +2 ลบ 1 วัน
  const targetMonthIdx = (m - 1) + 2; // 0-based + 2 months
  const targetYear = y + Math.floor(targetMonthIdx / 12);
  const finalMonthIdx = targetMonthIdx % 12;
  const firstOfNextNext = new Date(Date.UTC(targetYear, finalMonthIdx, 1));
  firstOfNextNext.setUTCDate(firstOfNextNext.getUTCDate() - 1);
  return firstOfNextNext.toISOString().slice(0, 10);
}

// ── File upload helpers ──────────────────────────────────────────────
const UPLOAD_DIR = process.env.LEAVE_UPLOAD_DIR
  || path.join(process.cwd(), "data", "uploads", "leave");

const ALLOWED_TYPES = new Set([
  "image/jpeg", "image/png", "image/webp", "image/heic", "image/heif",
  "application/pdf"
]);
const MAX_BYTES = 3 * 1024 * 1024; // 3MB (Phase 1C v4 — ลดลงเพื่อประหยัด disk)

export async function saveLeaveAttachment(
  userId: number,
  file: File
): Promise<{ ok: true; filename: string } | { ok: false; error: string }> {
  if (file.size > MAX_BYTES) return { ok: false, error: "file_too_large" };
  if (!ALLOWED_TYPES.has(file.type)) return { ok: false, error: "file_type_not_allowed" };

  if (!fs.existsSync(UPLOAD_DIR)) {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  }

  // ชื่อไฟล์: <userId>_<timestamp>_<random>.<ext>
  const origName = file.name || "evidence";
  const extMatch = /\.([a-zA-Z0-9]{1,8})$/.exec(origName);
  const ext = extMatch ? extMatch[1].toLowerCase() : "bin";
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const rand = Math.random().toString(36).slice(2, 8);
  const filename = `${userId}_${ts}_${rand}.${ext}`;

  const buf = Buffer.from(await file.arrayBuffer());
  fs.writeFileSync(path.join(UPLOAD_DIR, filename), buf);

  return { ok: true, filename };
}

export function getAttachmentPath(filename: string): string | null {
  // ป้องกัน path traversal
  if (filename.includes("/") || filename.includes("\\") || filename.includes("..")) {
    return null;
  }
  const full = path.join(UPLOAD_DIR, filename);
  if (!fs.existsSync(full)) return null;
  return full;
}

// ── Phase 1C v3: หยุดยาว + วันหยุดราชการ ─────────────────────────────

export function getAllPublicHolidays(): PublicHoliday[] {
  return getDb().prepare(
    "SELECT date, name_th, name_en, is_workday FROM public_holidays ORDER BY date"
  ).all() as PublicHoliday[];
}

/** วันหยุดที่ "ถือเป็นวันหยุดจริง" (สำหรับใช้ตรวจกฎ) — ไม่รวมวันที่ธุรกิจถือเป็นวันทำงาน เช่น Labor Day */
export function getPublicHolidaySet(): Set<string> {
  return new Set(
    getAllPublicHolidays().filter((h) => !h.is_workday).map((h) => h.date)
  );
}

function addDays(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function daysBetweenInclusive(from: string, to: string): number {
  const f = new Date(`${from}T00:00:00Z`).getTime();
  const t = new Date(`${to}T00:00:00Z`).getTime();
  return Math.max(1, Math.floor((t - f) / 86400000) + 1);
}

export type StretchInfo = {
  leaveDays: number;
  prepended: PublicHoliday[];   // วันหยุดราชการก่อนหน้าวันลา (ติดกัน)
  appended: PublicHoliday[];    // วันหยุดราชการหลังวันลา (ติดกัน)
  totalConsecutive: number;     // รวม leave + prepended + appended
};

/** วิเคราะห์ "หยุดต่อเนื่อง" — leave + วันหยุดราชการที่ติดกัน
 * NOTE: ไม่รวม is_workday=1 (เช่น Labor Day ที่ธุรกิจถือเป็นวันทำงาน) */
export function computeStretch(dateFrom: string, dateTo: string): StretchInfo {
  const holidaysList = getAllPublicHolidays().filter((h) => !h.is_workday);
  const byDate = new Map(holidaysList.map((h) => [h.date, h]));

  const leaveDays = daysBetweenInclusive(dateFrom, dateTo);

  const prepended: PublicHoliday[] = [];
  let cur = addDays(dateFrom, -1);
  while (byDate.has(cur)) {
    prepended.unshift(byDate.get(cur)!);
    cur = addDays(cur, -1);
  }

  const appended: PublicHoliday[] = [];
  cur = addDays(dateTo, 1);
  while (byDate.has(cur)) {
    appended.push(byDate.get(cur)!);
    cur = addDays(cur, 1);
  }

  return {
    leaveDays,
    prepended,
    appended,
    totalConsecutive: leaveDays + prepended.length + appended.length
  };
}

/** อายุงานเป็นปี (ทศนิยม) — null ถ้าไม่มี hire_date */
export function getYearsOfService(hireDate: string | null, asOf?: Date): number | null {
  if (!hireDate || !/^\d{4}-\d{2}-\d{2}$/.test(hireDate)) return null;
  const start = new Date(`${hireDate}T00:00:00Z`).getTime();
  const now = (asOf ?? new Date()).getTime();
  return (now - start) / (365.25 * 86400000);
}

/** นับครั้งที่ใช้ "long-leave" (personal/annual ที่ติดวันหยุด) ของปีนี้ */
export function countLongLeaveUsageThisYear(userId: number): number {
  const year = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 4);
  const rows = getDb().prepare(`
    SELECT date_from, date_to FROM leave_requests
    WHERE user_id = ?
      AND type IN ('personal','annual')
      AND status IN ('pending','approved')
      AND substr(date_from, 1, 4) = ?
  `).all(userId, year) as Array<{ date_from: string; date_to: string }>;

  // นับเฉพาะ request ที่ติดวันหยุดราชการ (อย่างน้อย prepend หรือ append)
  let count = 0;
  for (const r of rows) {
    const s = computeStretch(r.date_from, r.date_to);
    if (s.prepended.length > 0 || s.appended.length > 0) count++;
  }
  return count;
}

export type LongLeaveAnalysis = {
  stretch: StretchInfo;
  daysAdvanceNotice: number;       // วันที่ขอ - วันที่เริ่มลา (>=0)
  longLeaveUsageThisYear: number;  // นับ ก่อน รวม request ปัจจุบัน
  yearsOfService: number | null;
  // กฎ self-service (3 ข้อ):
  withinConsecutiveLimit: boolean;  // total ≤ 3
  withinUsageLimit: boolean;        // count < 2 (ก่อนรวม request นี้)
  withinAdvanceLimit: boolean;      // advance ≥ 7 วัน
  // กฎ hard:
  exceedsMaxConsecutive: boolean;   // total > 5
  meetsAnnualEligibility: boolean | null; // null ถ้าไม่ใช่ลาพักร้อน
  // สถานะรวม
  status: "self_service" | "needs_special_approval" | "blocked";
  blockReason?: "exceeds_max_consecutive" | "annual_requires_one_year";
};

export function analyzeLongLeave(args: {
  userId: number;
  type: LeaveType;
  dateFrom: string;
  dateTo: string;
  hireDate: string | null;
}): LongLeaveAnalysis {
  const stretch = computeStretch(args.dateFrom, args.dateTo);

  const todayBkk = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const advanceDays = Math.floor(
    (new Date(`${args.dateFrom}T00:00:00Z`).getTime() - new Date(`${todayBkk}T00:00:00Z`).getTime())
    / 86400000
  );

  const usageBefore = countLongLeaveUsageThisYear(args.userId);
  const yos = getYearsOfService(args.hireDate);

  const withinConsecutiveLimit = stretch.totalConsecutive <= 3;
  const withinUsageLimit = usageBefore < 2;
  const withinAdvanceLimit = advanceDays >= 7;
  const exceedsMaxConsecutive = stretch.totalConsecutive > 5;
  const isAnnual = args.type === "annual";
  const meetsAnnualEligibility = isAnnual ? (yos != null && yos >= 1) : null;

  let status: LongLeaveAnalysis["status"];
  let blockReason: LongLeaveAnalysis["blockReason"];

  if (exceedsMaxConsecutive) {
    status = "blocked";
    blockReason = "exceeds_max_consecutive";
  } else if (isAnnual && meetsAnnualEligibility === false) {
    status = "blocked";
    blockReason = "annual_requires_one_year";
  } else if (withinConsecutiveLimit && withinUsageLimit && withinAdvanceLimit) {
    status = "self_service";
  } else {
    status = "needs_special_approval";
  }

  return {
    stretch,
    daysAdvanceNotice: advanceDays,
    longLeaveUsageThisYear: usageBefore,
    yearsOfService: yos,
    withinConsecutiveLimit,
    withinUsageLimit,
    withinAdvanceLimit,
    exceedsMaxConsecutive,
    meetsAnnualEligibility,
    status,
    blockReason
  };
}

/** Quota, days used (approved + pending) and days left of one leave type in a calendar year — for showing the balance next to a leave day. quota/remaining null = no ceiling. */
/** Balance of one leave type. With `upToDate` the balance is the RUNNING one: what was left right after the leave of that date, i.e. leaves of the same type that start
 *  LATER in the year are not yet deducted (owner 2027-01-02 — each leave day shows its own "คงเหลือ", not the year-end figure). */
export function leaveBalanceForYear(userId: number, code: string, year: string, upToDate?: string): { quota: number | null; used: number; remaining: number | null } | null {
  const type = getAllLeaveTypes().find((t) => t.code === code);
  if (!type) return null;
  const nowBkk = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const asOf = year === nowBkk.slice(0, 4) ? nowBkk : `${year}-12-31`;
  const quota = getEffectiveQuotaDays(userId, type, { year: Number(year), asOf });
  const used = Math.round((getLeaveHoursUsedThisYear(userId, type.code, year) / 8) * 100) / 100;
  let usedAsOf = used;
  if (upToDate) {
    const later = getDb().prepare(`SELECT COALESCE(SUM(CASE WHEN hours IS NOT NULL THEN hours ELSE days * 8 END), 0) AS h FROM leave_requests
      WHERE user_id = ? AND type = ? AND status IN ('pending','approved') AND substr(date_from, 1, 4) = ? AND date_from > ?`).get(userId, type.code, year, upToDate) as { h: number };
    usedAsOf = Math.max(0, Math.round((used - (Number(later.h) || 0) / 8) * 100) / 100);
  }
  return { quota, used: usedAsOf, remaining: quota == null ? null : Math.max(0, Math.round((quota - usedAsOf) * 100) / 100) };
}
