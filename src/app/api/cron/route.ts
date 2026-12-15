/**
 * Endpoint ที่ external scheduler เรียกทุก 5–10 นาที (cron-job.org / GitHub Actions / Windows Task Scheduler)
 *   POST /api/cron
 *   Header: x-cron-token: <CRON_SECRET>
 *
 * ทำสองอย่าง:
 *   1. ส่ง reminder ก่อนถึงเวลาจอง (รัน window = ภายใน reminder_minutes_before ± 10 นาที, ส่งครั้งเดียวต่อ booking)
 *   2. ลบข้อมูลที่เกินเวลา retention (default 60 วัน)
 */

import { NextResponse } from "next/server";
import { getDb, type Branch, type Booking } from "@/lib/db";
import { notifyReleasedResults, notifyRevisedResults } from "@/lib/annual-checkup-notify";
import { upcomingBirthdays, birthdayReminderFlex, birthdayReminderSent, markBirthdayReminderSent } from "@/lib/birthday-reminder";
import { runSpecialDutyDaily } from "@/lib/special-duty-cron";
import { runSvcLeakAlertDaily } from "@/lib/svc-leak-alert";
import { runGoalDigestWeekly } from "@/lib/corporate-goal";
import { sendMissingOutLetters, notifyManagersOfRepeatedBlocks } from "@/lib/missing-out";
import { runAdvancePoDailyReminder, runBillsDueSoonReminder } from "@/lib/payment-reminders";
import { runSurveyReminders } from "@/lib/survey-line";
import { postDueRecurringExpenses, listDueUnpaidBills, markBillsReminded } from "@/lib/accounta-db";
import {
  notifyCustomer,
  notifyStaff,
  notifyToStaffGroup,
  notifyToHrGroup,
  notifyInventaGroup,
  dailyAttendanceSummaryFlex,
  personaResignationTakenFlex,
  accountaDueBillsFlex,
  sendLinePush
} from "@/lib/line";
import { bookingTablesLabel } from "@/lib/booking-tables";
import { accrueForDate as mealpassAccrueForDate, expireMonth as mealpassExpireMonth, expireStaleMealpassOrders } from "@/lib/mealpass";
import { getPlatformChannel, isChannelReady } from "@/lib/messaging-channels";
import {
  sweepResignationsToTake,
  sweepResignationPurge
} from "@/lib/resignation-sweep";
import { sweepTerminationsToTake } from "@/lib/termination";
import { purgeOldBookings } from "@/lib/retention";
import { purgeOldRecruitaApplications } from "@/lib/recruita-retention";
import { purgeOldClockSelfies } from "@/lib/clock-selfie";
import { bookingStartMs, formatLongDate } from "@/lib/time";
import { autoExpireStaleBookings } from "@/lib/stale-bookings";
import {
  buildDailyAttendanceRoster,
  isDailySummaryDue,
  markDailySummarySent,
  getAttendanceSummaryDueTimes,
  markAttendanceSummarySentTime
} from "@/lib/daily-attendance-summary";
import {
  sendShiftNotifications,
  isShiftNotifyDue,
  markShiftNotifySent
} from "@/lib/shift-notify";
import { reportError } from "@/lib/error-reporter";
import { expireOldRedemptions } from "@/lib/redemption";
import { escalateStaleTier1, getSystemEscalationHours } from "@/lib/approval-tiers";
import { notifyLeaveEvent } from "@/lib/approval-notify";
import {
  rollupYesterday as insignaRollupYesterday,
  recomputeAllChurn as insignaRecomputeAllChurn,
  purgeExpiredReviewInvites,
  resolvePendingBills
} from "@/lib/insigna";
import {
  buildExpiringLotsForBranch,
  isExpiryAlertDue,
  markExpiryAlertSent,
  expiryAlertFlex
} from "@/lib/inventa-expiry-alert";
import {
  buildPendingDigest,
  hasPendingItems,
  pendingDigestFlex,
  isPendingDigestDue,
  markPendingDigestSent
} from "@/lib/pending-digest";

export async function POST(req: Request) {
  const token = req.headers.get("x-cron-token");
  if (!process.env.CRON_SECRET || token !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    return await runCron();
  } catch (e) {
    // Outer safety net — per-loop try/catch above should handle most
    // failures gracefully, but anything that escapes (db unavailable,
    // OOM, etc.) lands here. Report + still return 500 so the
    // external scheduler logs the failure too.
    console.error("cron top-level error", e);
    reportError(e, "cron top-level", {});
    return NextResponse.json({ ok: false, error: "internal" }, { status: 500 });
  }
}

async function runCron(): Promise<NextResponse> {
  const db = getDb();
  // Stamp the heartbeat right at the top so even partially-failing
  // runs are recorded. Diagnostic page reads this to confirm the
  // external scheduler is actually pinging us.
  db.prepare("UPDATE system_settings SET last_cron_run_at = ? WHERE id = 1")
    .run(new Date().toISOString());
  const branches = db.prepare("SELECT * FROM branches").all() as Branch[];
  let remindersSent = 0;
  let attendanceSummariesSent = 0;
  let shiftNotificationsSent = 0;
  let pendingDigestsSent = 0;

  // ── Daily attendance summary (TC-6) ──────────────────────────────
  // Once per day per branch, at the admin-configured
  // attendance_summary_time, push a 4-category roll-call to the
  // global executive group. Idempotent: isDailySummaryDue() short-
  // circuits on the dedupe column, so this runs as often as the
  // external cron pings us (every 5–10 min) without spamming.
  //
  // Skipped silently when:
  //   • branch hasn't configured attendance_summary_time yet
  //   • we already sent today's summary for that branch
  //   • now is before today's configured time
  //
  // Wrapped in try/catch so a single bad branch can't kill the
  // booking-reminder loop below.
  const nowBkk = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const todayBkk = nowBkk.toISOString().slice(0, 10);  // YYYY-MM-DD
  const nowHhmmBkk = nowBkk.toISOString().slice(11, 16); // HH:MM

  // ── Annual check-up: tell people their results are ready (card has no values) ──
  let checkupNotices = 0;
  try {
    checkupNotices = await notifyReleasedResults();
    checkupNotices += await notifyRevisedResults();
  } catch (e) {
    console.error("cron annual check-up notice error", e);
    reportError(e, "cron annual check-up notice", {});
  }

  // ── Recurring expenses (owner 2026-06-30) ────────────────────────
  // Auto-post monthly รายจ่ายประจำ that are due today. Idempotent (last_posted_
  // month guard), so running every cron ping is safe. Isolated try/catch.
  let recurringExpensesPosted = 0;
  try {
    recurringExpensesPosted = postDueRecurringExpenses(todayBkk);
  } catch (e) {
    console.error("cron recurring expenses error", e);
    reportError(e, "cron recurring expenses", {});
  }

  // ── Credit-term due-bill reminder (owner 2026-07-21) ─────────────
  // Once a day (morning), push a digest of unpaid บิลค้างชำระ due today/overdue to
  // the exec group. due_reminded_at stamps each bill so it fires once (cron pings
  // every few minutes); editing/rescheduling a bill re-arms it (updateExpense
  // clears the stamp). Gated ≥09:00 BKK so it lands as a morning heads-up.
  let dueBillsReminded = 0;
  try {
    if (nowHhmmBkk >= "09:00") {
      const due = listDueUnpaidBills(todayBkk);
      if (due.length > 0) {
        await notifyToHrGroup(accountaDueBillsFlex(todayBkk, due.map((b) => ({
          vendorName: b.vendor_name, branchName: b.branch_name, amount: b.amount_total,
          dueDate: b.due_date, overdue: b.due_date < todayBkk
        }))));
        markBillsReminded(due.map((b) => b.id), todayBkk);
        dueBillsReminded = due.length;
      }
    }
  } catch (e) {
    console.error("cron due-bill reminder error", e);
    reportError(e, "cron due-bill reminder", {});
  }

  // ── Payment reminders for accounting (owner 2026-12-16): POs on advance payment still unpaid, and bills falling due in 3 days ──
  let paymentReminders = 0, surveyReminders = 0;
  try {
    if (nowHhmmBkk >= "09:00") surveyReminders = await runSurveyReminders(todayBkk);
  } catch (e) {
    console.error("cron survey reminders error", e);
    reportError(e, "cron survey reminders", {});
  }
  try {
    if (nowHhmmBkk >= "09:00") {
      paymentReminders = await runAdvancePoDailyReminder(todayBkk);
      paymentReminders += await runBillsDueSoonReminder(todayBkk);
    }
  } catch (e) {
    console.error("cron payment reminders error", e);
    reportError(e, "cron payment reminders", {});
  }

  // ── Birthday heads-up to the HR group (owner 2026-10-10) ─────────
  // 3, 2 and 1 day before a colleague's birthday; one card per day, from 09:00 BKK.
  // Marked sent only when there is someone to announce AND a card went out, so a
  // missing HR group never silently burns the day.
  let birthdayRemindersSent = 0;
  try {
    if (nowHhmmBkk >= "09:00" && !birthdayReminderSent(todayBkk)) {
      const people = upcomingBirthdays(todayBkk);
      if (people.length > 0) {
        await notifyToHrGroup(birthdayReminderFlex(people));
        markBirthdayReminderSent(todayBkk, people.length);
        birthdayRemindersSent = people.length;
      }
    }
  } catch (e) {
    console.error("cron birthday reminder error", e);
    reportError(e, "cron birthday reminder", {});
  }

  // ── ตำแหน่งงานค่าตอบแทนพิเศษ daily job (owner 2026-10-11) ─────────
  // Auto-close booking, manager/owner digests, day-before + last-day reminders, and the
  // evidence-photo retention sweep. Idempotent: each message is claimed once.
  let specialDuty: { closed: number; messages: number; swept: number } | null = null;
  try {
    specialDuty = await runSpecialDutyDaily({ today: todayBkk, hhmm: nowHhmmBkk });
  } catch (e) {
    console.error("cron special duty error", e);
    reportError(e, "cron special duty", {});
  }

  // ── Service Charge leak alert (owner 2026-11-30): people about to fall out of SVC — once a day per branch, at its pending-digest time ──
  let svcLeakAlerts: { sent: number; checked: number } | null = null;
  try {
    svcLeakAlerts = await runSvcLeakAlertDaily({ today: todayBkk, hhmm: nowHhmmBkk });
  } catch (e) {
    console.error("cron svc leak alert error", e);
    reportError(e, "cron svc leak alert", {});
  }

  // ── Corporate goal: Monday sales-vs-target digest to the executive group(s) (owner 2026-11-22) ──
  // Only when the owner switched it on; claimed once per week, so a re-run changes nothing.
  try {
    await runGoalDigestWeekly({ today: todayBkk, hhmm: nowHhmmBkk });
  } catch (e) {
    console.error("cron corporate goal digest error", e);
    reportError(e, "cron corporate goal digest", {});
  }

  // ── Forgotten clock-out letters (owner 2026-11-09) ─────────────────
  // From 13:00 Bangkok time: anyone who did not clock out on their last working day and has no
  // shift today gets the warning letter now, so it is acknowledged before their next working
  // day (a clock-in is blocked until it is). Each lapse is sent once; the run is idempotent.
  let missingOutLetters: { checked: number; sent: number } | null = null;
  try {
    missingOutLetters = await sendMissingOutLetters({ today: todayBkk, hhmm: nowHhmmBkk });
  } catch (e) {
    console.error("cron missing-out letters error", e);
    reportError(e, "cron missing-out letters", {});
  }
  // Tell the manager when someone stays blocked from clocking in on a 2nd day (owner 2026-12-04).
  try {
    await notifyManagersOfRepeatedBlocks();
  } catch (e) {
    console.error("cron missing-out manager notify error", e);
    reportError(e, "cron missing-out manager notify", {});
  }

  // Multi-time path: check which configured time slots are due for each branch.
  // Routes to the HR group (recruita_exec_group_id = "NOKHOOK RECRUIT x HR").
  for (const branch of branches) {
    const dueTimes = getAttendanceSummaryDueTimes(branch, nowHhmmBkk, todayBkk);
    if (dueTimes.length === 0) continue;
    for (const t of dueTimes) {
      try {
        const rows = buildDailyAttendanceRoster(branch.id, todayBkk);
        if (rows.length > 0) {
          const flex = dailyAttendanceSummaryFlex({
            branchName: branch.name,
            reportDate: todayBkk,
            rows: rows.map((r) => ({
              displayName: r.displayName,
              titlePrefix: r.titlePrefix,
              category: r.category,
              inTs: r.inTs,
              minutesLate: r.minutesLate,
              leaveType: r.leaveType
            })),
            headerColor: branch.brand_color
          });
          await notifyToHrGroup(flex);
          attendanceSummariesSent += 1;
        }
        // Stamp this specific time as sent (updates sent_log + last_sent_date).
        markAttendanceSummarySentTime(branch.id, todayBkk, t);
      } catch (e) {
        console.error("daily attendance summary error", branch.slug, t, e);
        reportError(e, "cron daily-attendance-summary", {
          branchSlug: branch.slug, branchId: branch.id, date: todayBkk, time: t
        });
      }
    }
  }
  // Legacy single-time fallback for branches that haven't re-saved their
  // settings yet (attendance_summary_times_json is null). Uses the old
  // isDailySummaryDue / markDailySummarySent path.
  for (const branch of branches) {
    if (branch.attendance_summary_times_json) continue; // already handled above
    if (!isDailySummaryDue(branch, nowHhmmBkk, todayBkk)) continue;
    try {
      const rows = buildDailyAttendanceRoster(branch.id, todayBkk);
      if (rows.length > 0) {
        const flex = dailyAttendanceSummaryFlex({
          branchName: branch.name,
          reportDate: todayBkk,
          rows: rows.map((r) => ({
            displayName: r.displayName,
            titlePrefix: r.titlePrefix,
            category: r.category,
            inTs: r.inTs,
            minutesLate: r.minutesLate,
            leaveType: r.leaveType
          })),
          headerColor: branch.brand_color
        });
        await notifyToHrGroup(flex);
        attendanceSummariesSent += 1;
      }
      markDailySummarySent(branch.id, todayBkk);
    } catch (e) {
      console.error("daily attendance summary (legacy) error", branch.slug, e);
      reportError(e, "cron daily-attendance-summary", {
        branchSlug: branch.slug, branchId: branch.id, date: todayBkk
      });
    }
  }

  // ── MEALPASS 2.0 accrual + month-end expiry (owner 2026-08-09) ───
  // Once/day, accrue meal credits for YESTERDAY's confirmed shifts (idempotent
  // via the unique earn index; deduped on system_settings.mealpass_accrued_date
  // so we don't rescan every cron ping). On the 1st of a month, expire the
  // previous month's leftover balances — credits do NOT roll over.
  let mealpassAccrued = 0;
  let mealpassExpired = 0;
  try {
    const yesterdayBkk = new Date(Date.UTC(
      nowBkk.getUTCFullYear(), nowBkk.getUTCMonth(), nowBkk.getUTCDate() - 1
    )).toISOString().slice(0, 10);
    const ss = db.prepare(
      "SELECT mealpass_accrued_date AS ad, mealpass_expired_ym AS ey FROM system_settings WHERE id = 1"
    ).get() as { ad: string | null; ey: string | null } | undefined;
    if (ss?.ad !== yesterdayBkk) {
      mealpassAccrued = mealpassAccrueForDate(yesterdayBkk, db);
      db.prepare("UPDATE system_settings SET mealpass_accrued_date = ? WHERE id = 1").run(yesterdayBkk);
    }
    // Month rolled over (today's month ≠ yesterday's) → expire that finished
    // month once. Accrual above already booked yesterday's last-day earn first.
    const prevYm = yesterdayBkk.slice(0, 7);
    if (prevYm !== todayBkk.slice(0, 7) && ss?.ey !== prevYm) {
      mealpassExpired = mealpassExpireMonth(prevYm, db);
      db.prepare("UPDATE system_settings SET mealpass_expired_ym = ? WHERE id = 1").run(prevYm);
    }
    // Expire pending meal orders whose day has passed (no ledger movement).
    expireStaleMealpassOrders(new Date().toISOString(), db);
  } catch (e) {
    console.error("mealpass accrual/expiry error", e);
    reportError(e, "cron mealpass", { date: todayBkk });
  }

  // ── Per-shift personal LINE reminder ─────────────────────────────
  // Once per day per branch, at branches.shift_notify_time, DM every
  // staff member rostered today (to their personal line_user_id)
  // with their shift time + position. Same idempotency model as the
  // attendance summary: isShiftNotifyDue() short-circuits on the
  // dedupe column so repeated cron pings don't re-send.
  for (const branch of branches) {
    if (!isShiftNotifyDue(branch, nowHhmmBkk, todayBkk)) continue;
    try {
      const { sent } = await sendShiftNotifications(branch, todayBkk);
      shiftNotificationsSent += sent;
      // Stamp even when 0 went out (no roster / no LINE bound) so we
      // don't retry every 5 min for an empty day.
      markShiftNotifySent(branch.id, todayBkk);
    } catch (e) {
      console.error("shift notify error", branch.slug, e);
      reportError(e, "cron shift-notify", {
        branchSlug: branch.slug,
        branchId: branch.id,
        date: todayBkk
      });
    }
  }

  // ── Daily pending-requests digest (owner 2026-06-05) ─────────────
  // Once per day per branch, at branches.pending_digest_time, push a
  // single card to the executive/HR group listing staff requests
  // still waiting on someone — shift-change requests + pending leave
  // that "fell through". Same idempotency model: isPendingDigestDue()
  // short-circuits on the dedupe column. Only pushes when there's at
  // least one pending item, but stamps the date regardless so an
  // empty afternoon isn't retried every 5 minutes.
  for (const branch of branches) {
    if (!isPendingDigestDue(branch, nowHhmmBkk, todayBkk)) continue;
    try {
      const digest = buildPendingDigest(branch.id);
      if (hasPendingItems(digest)) {
        const flex = pendingDigestFlex({
          branchName: branch.name,
          branchId: branch.id,
          reportDate: todayBkk,
          digest,
          headerColor: branch.brand_color
        });
        await notifyToHrGroup(flex);
        pendingDigestsSent += 1;
      }
      markPendingDigestSent(branch.id, todayBkk);
    } catch (e) {
      console.error("pending digest error", branch.slug, e);
      reportError(e, "cron pending-digest", {
        branchSlug: branch.slug,
        branchId: branch.id,
        date: todayBkk
      });
    }
  }

  for (const branch of branches) {
    const reminderWindow = branch.reminder_minutes_before;
    // ดึง booking ที่ยัง confirmed และยังไม่เคยส่ง reminder
    const bookings = db.prepare(`
      SELECT b.* FROM bookings b
      WHERE b.branch_id = ? AND b.status = 'confirmed'
        AND NOT EXISTS (
          SELECT 1 FROM notification_log nl
          WHERE nl.booking_id = b.id AND nl.type = 'reminder' AND nl.audience = 'customer' AND nl.status = 'sent'
        )
    `).all(branch.id) as Booking[];

    for (const b of bookings) {
      const startMs = bookingStartMs(b.booking_date, b.booking_time);
      const minutesUntil = (startMs - Date.now()) / 60_000;
      // ส่งเมื่อใกล้ถึงเวลาในหน้าต่าง [reminderWindow - 10, reminderWindow + 5]
      if (minutesUntil < reminderWindow - 10 || minutesUntil > reminderWindow + 5) continue;
      const tableLabel = b.table_id ? (bookingTablesLabel(b.id) || null) : null;
      try {
        await notifyCustomer(branch, b, "reminder");
        await notifyStaff(branch, b, tableLabel, "reminder");
        remindersSent++;
      } catch (e) {
        console.error("reminder error", e);
        reportError(e, "cron booking-reminder", {
          branchSlug: branch.slug,
          bookingId: b.id,
          bookingRef: b.ref_no
        });
      }
    }
  }

  // Stale-booking cleanup — same logic also runs on every admin page load
  // via autoExpireStaleBookings(), so behaviour is consistent whether the
  // external cron is configured or not. Only confirmed bookings auto-flip
  // to no_show; pending_review stays in admin's queue for manual review.
  const { no_show_count: autoNoShow } = autoExpireStaleBookings();

  // Redemption expiry sweep — flip still-eligible rows older than
  // 6 hours past their booking_time (or visited_at for walk-ins)
  // to 'expired'. Cheap query, idempotent — runs every cron tick.
  let expiredBookings = 0;
  let expiredWalkIns = 0;
  try {
    const r = expireOldRedemptions();
    expiredBookings = r.bookings;
    expiredWalkIns = r.walkIns;
  } catch (e) {
    console.error("redemption expiry sweep error", e);
    reportError(e, "cron redemption-expiry", {});
  }

  // Tier-1 escalation sweep (2026-05 tier-based rewrite). Any pending
  // leave/resignation row sitting at tier 1 longer than the system-
  // wide escalation window gets bumped to tier 2; tier 2 rows are
  // already at the top so they're not escalated further (they sit
  // until an executive acts). Idempotent — runs every cron tick.
  let escalatedLeave = 0;
  let escalatedResign = 0;
  const escHours = getSystemEscalationHours();
  try {
    const l = escalateStaleTier1("leave_requests", escHours);
    escalatedLeave = l.reassigned;
    // Fire owl notifications to all tier-2 members of each branch
    // where a request just escalated. Fire-and-forget — individual
    // failures don't affect the cron summary.
    for (const ev of l.events) {
      notifyLeaveEvent({
        requestId: ev.requestId,
        event: "escalated"
      }).catch((e) => console.warn("leave notify (escalated) failed", e));
    }
  } catch (e) {
    console.error("leave escalation sweep error", e);
    reportError(e, "cron leave-escalation", {});
  }
  try {
    const r = escalateStaleTier1("resignation_requests", escHours);
    escalatedResign = r.reassigned;
    // Resignation notifications follow the same pattern but the
    // helper is leave-specific for now — track as #38 to extend it.
  } catch (e) {
    console.error("resignation escalation sweep error", e);
    reportError(e, "cron resignation-escalation", {});
  }

  // Resignation auto-close (2026-05-28). When a user's approved
  // resignation's proposed_last_day has passed, flip their account
  // to 'resigned' so login is blocked on the NEXT day. Idempotent —
  // re-runs are no-ops. Then DM each newly-closed user a Flex card
  // confirming + pointing them at the admin if they want to come
  // back. Push uses the platform OA (same channel as clock-in DM /
  // shift reminder); skipped silently when the token isn't ready.
  let resignationsClosed = 0;
  let resignationCloseNotified = 0;
  try {
    const { closed, userIds } = sweepResignationsToTake(todayBkk);
    resignationsClosed = closed;
    if (userIds.length > 0) {
      const platform = getPlatformChannel();
      if (isChannelReady(platform) && platform?.channel_token) {
        for (const uid of userIds) {
          try {
            // Pull display name + LINE id + last_day to render the
            // card. Joining branches → user_branches gives us a
            // contact-admin name for the closing line. NULL admin
            // is fine — the card silently omits that line.
            const u = db.prepare(`
              SELECT u.line_user_id,
                     COALESCE(u.nickname_th, u.display_name) AS recipient_name,
                     (SELECT MAX(r.proposed_last_day) FROM resignation_requests r
                       WHERE r.user_id = u.id AND r.status = 'approved') AS last_day,
                     (SELECT a.display_name FROM user_branches ub
                       JOIN users a ON a.id != u.id
                         AND a.role IN ('admin','super_admin')
                         AND a.status = 'active'
                         AND EXISTS (
                           SELECT 1 FROM user_branches ub2
                            WHERE ub2.user_id = a.id
                              AND ub2.branch_id = ub.branch_id
                              AND ub2.is_admin = 1
                         )
                       WHERE ub.user_id = u.id
                       LIMIT 1) AS admin_name
              FROM users u WHERE u.id = ?
            `).get(uid) as {
              line_user_id: string | null;
              recipient_name: string;
              last_day: string | null;
              admin_name: string | null;
            } | undefined;
            if (!u?.line_user_id || !u.last_day) continue;
            const flex = personaResignationTakenFlex({
              recipientName: u.recipient_name,
              lastDay: u.last_day,
              contactAdminName: u.admin_name
            });
            const r = await sendLinePush(platform.channel_token, {
              to: u.line_user_id, messages: [flex]
            });
            if (r.ok) resignationCloseNotified += 1;
          } catch (e) {
            console.warn("resignation take notify failed for uid", uid, e);
          }
        }
      }
    }
  } catch (e) {
    console.error("resignation auto-close sweep error", e);
    reportError(e, "cron resignation-take", {});
  }

  // Termination auto-lock (2026-06-19). When a scheduled involuntary
  // termination's effective_date has passed, flip the account to
  // 'terminated' + kill sessions so login is blocked the next day.
  // No LINE card (owner: admin handles the conversation offline).
  // Idempotent — re-runs find nothing still 'active' + 'scheduled'.
  let terminationsClosed = 0;
  try {
    const { closed } = sweepTerminationsToTake(todayBkk);
    terminationsClosed = closed;
  } catch (e) {
    console.error("termination auto-lock sweep error", e);
    reportError(e, "cron termination-take", {});
  }

  // 1-year purge — DELETE users whose status='resigned' AND
  // resigned_at older than the retention window. Cascades carry
  // the related rows (sessions/leave/etc) away via FK constraints.
  let resignationsPurged = 0;
  try {
    const { purged } = sweepResignationPurge(todayBkk);
    resignationsPurged = purged;
  } catch (e) {
    console.error("resignation purge sweep error", e);
    reportError(e, "cron resignation-purge", {});
  }

  // retention cleanup
  const purged = purgeOldBookings();

  // RECRUITA PDPA retention — delete rejected/withdrawn applications
  // (+ orphaned candidates & their uploaded files) 30 days after they
  // reached that terminal stage. Matches the admin "เหลือ X วันก่อนลบ"
  // countdown. Best-effort: a failure here never blocks the rest of cron.
  let recruitaPurged = { apps: 0, candidates: 0, files: 0 };
  try {
    recruitaPurged = await purgeOldRecruitaApplications();
  } catch (e) {
    console.error("recruita PDPA purge error", e);
    reportError(e, "cron recruita-purge", {});
  }

  // Clock-selfie PDPA retention — unlink selfie files older than the window
  // (default 60 days). One selfie per punch accumulates fast on the small VPS
  // and face images shouldn't be kept longer than needed for dispute review.
  let selfiesPurged = 0;
  try {
    selfiesPurged = purgeOldClockSelfies(Date.now());
  } catch (e) {
    console.error("clock selfie purge error", e);
    reportError(e, "cron selfie-purge", {});
  }

  // Review-invite retention — drop expired invite rows so raw LINE ids
  // (the only PII in review_invites) don't linger past their window.
  let reviewInvitesPurged = 0;
  try {
    reviewInvitesPurged = purgeExpiredReviewInvites();
  } catch (e) {
    console.error("review invite purge error", e);
    reportError(e, "cron review-invite-purge", {});
  }

  // ── INSIGNA nightly jobs ────────────────────────────────────
  // Daily rollup + bulk churn recompute. Both are idempotent (the
  // rollup uses UPSERT on date+channel; churn rewrites churn_risk_score).
  // Gated to once per cron call when the Bangkok hour is past
  // midnight + INSIGNA_SALT is configured — we run on the first tick
  // after 00:30 local each day. Stored as the previous-day rollup so
  // re-runs are harmless.
  //
  // The "ran today?" flag is the most recent rollup_date row; if
  // it's already yesterday's date, we skip. No separate cron-state
  // table needed.
  let insignaRollup = { date: "", rows_written: 0 };
  let insignaChurn = { processed: 0, high_risk: 0 };
  try {
    const nowBkk = new Date(Date.now() + 7 * 60 * 60 * 1000);
    if (nowBkk.getUTCHours() >= 0 && nowBkk.getUTCHours() < 5 && process.env.INSIGNA_SALT) {
      const lastDate = (getDb().prepare(
        "SELECT MAX(rollup_date) AS d FROM insigna_daily_marketing_rollup"
      ).get() as { d: string | null }).d;
      const yesterdayBkk = new Date(Date.UTC(
        nowBkk.getUTCFullYear(), nowBkk.getUTCMonth(), nowBkk.getUTCDate() - 1
      )).toISOString().slice(0, 10);
      if (lastDate !== yesterdayBkk) {
        insignaRollup = insignaRollupYesterday();
        insignaChurn = insignaRecomputeAllChurn();
        // Checkout member links whose receipt file arrived later (owner 2026-10-03).
        resolvePendingBills();
      }
    }
  } catch (e) {
    console.warn("[cron] INSIGNA nightly job failed (non-fatal):", e);
  }

  // ── INVENTA expiry alerts (#92) ─────────────────────────────
  // Once per day per branch, scan inventa_item_lots for expired
  // or critical (≤30d) lots and Flex-message the staff group.
  // Gated at 09:00 Bangkok-local — early enough that the morning
  // crew sees it before the order cutoff, late enough that it
  // doesn't fire while management is still asleep. Idempotent
  // via branches.inventa_expiry_alert_last_sent_date.
  let inventaExpiryAlertsSent = 0;
  if (nowHhmmBkk >= "09:00") {
    for (const branch of branches) {
      try {
        if (!isExpiryAlertDue(branch, todayBkk)) continue;
        const lots = buildExpiringLotsForBranch(branch.id, todayBkk);
        // Even with zero expiring lots, stamp the date so we don't
        // re-scan every 5 minutes for the rest of the day.
        markExpiryAlertSent(branch.id, todayBkk);
        if (lots.length === 0) continue;
        await notifyInventaGroup(branch, expiryAlertFlex(branch, lots));
        inventaExpiryAlertsSent++;
      } catch (e) {
        console.warn("[cron] inventa expiry alert failed", branch.id, e);
        reportError(e, "cron inventa expiry alert", { branchId: branch.id });
      }
    }
  }

  return NextResponse.json({
    ok: true,
    reminders_sent: remindersSent,
    recurring_expenses_posted: recurringExpensesPosted,
    checkup_notices: checkupNotices,
    due_bills_reminded: dueBillsReminded,
    payment_reminders: paymentReminders,
    survey_reminders: surveyReminders,
    attendance_summaries_sent: attendanceSummariesSent,
    mealpass_accrued: mealpassAccrued,
    mealpass_expired: mealpassExpired,
    shift_notifications_sent: shiftNotificationsSent,
    pending_digests_sent: pendingDigestsSent,
    auto_no_show: autoNoShow,
    expired_redemptions_bookings: expiredBookings,
    expired_redemptions_walk_ins: expiredWalkIns,
    escalated_leave_requests: escalatedLeave,
    escalated_resignation_requests: escalatedResign,
    resignations_closed: resignationsClosed,
    resignations_close_notified: resignationCloseNotified,
    resignations_purged: resignationsPurged,
    terminations_closed: terminationsClosed,
    purged_old_bookings: purged,
    recruita_pdpa_purged: recruitaPurged,
    clock_selfies_purged: selfiesPurged,
    review_invites_purged: reviewInvitesPurged,
    insigna_rollup: insignaRollup,
    insigna_churn: insignaChurn,
    inventa_expiry_alerts_sent: inventaExpiryAlertsSent,
    special_duty: specialDuty,
    svc_leak_alerts: svcLeakAlerts,
    missing_out_letters: missingOutLetters
  });
}

// อนุญาต GET เผื่อใช้ทดสอบจาก browser ตอน dev (มี token เหมือนกัน)
export async function GET(req: Request) {
  return POST(req);
}
