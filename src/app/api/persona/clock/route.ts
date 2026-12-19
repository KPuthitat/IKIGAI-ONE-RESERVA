import { unpublishedWithAssignments } from "@/lib/roster-lock";
import { missingOutClockInGate } from "@/lib/missing-out";
import { NextResponse } from "next/server";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { getSessionUser } from "@/lib/auth";
import {
  getDb,
  type Branch
} from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { pushClockInCard } from "@/lib/line";
import { getPlatformChannel, isChannelReady } from "@/lib/messaging-channels";
import {
  clockedInElsewhere, detectPunchAnomaly, detectScheduleDeviation,
  type OwlPrompt, type DeviationPrompt
} from "@/lib/attendance-flags";
import { userHasWorkShiftOn, effectiveShiftStartForUserDate, scheduledShiftMinutesForUserDate, actualWorkedMinutesForUserDate, resolveClockBranchId, openClockInBranchForUserOn, workShiftLastEndIso, isPastShiftEnd } from "@/lib/roster";
import { verifyClockCode } from "@/lib/clock-code";
import { saveClockSelfie } from "@/lib/clock-selfie";
import { nowBkkMinutes } from "@/lib/time";
import { svcWorkedMinutesForUserDate, FOOD_CLAWBACK_MIN_MINUTES } from "@/lib/service-charge";
import { earnOnClockIn as earnMealpassOnClockIn, grantDrinkCoupon as grantMealpassDrinkCoupon } from "@/lib/mealpass";
import { hasApprovedEarlyLeave } from "@/lib/early-leave";
import { hasApprovedShiftRequestOn } from "@/lib/shift-requests";

const Body = z.object({
  pin: z.string().regex(/^\d{4}$/),
  // ถ้ามี entry ของ action เดียวกันที่ < 5 นาที server จะถามก่อน
  // ค่า: undefined = ครั้งแรก (server ตอบ needsReplace),
  //      true = แทนที่ด้วยเวลาปัจจุบัน,
  //      false = ใช้เวลาเดิม (no-op)
  replaceTs: z.boolean().optional(),
  // Anti-cheat (TC-2): GPS + QR. Both optional in the body — the
  // server checks branch.geofence_enabled / branch.clock_qr_enabled
  // to decide whether to require them. Sending them when disabled is
  // harmless (we just ignore).
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  // gpsAccuracy is the navigator.geolocation-reported accuracy in
  // metres. We don't reject based on it here, but we widen the
  // geofence by this much so a high-accuracy reading isn't rejected
  // by a strict boundary while a low-accuracy one still has to be
  // clearly inside.
  gpsAccuracy: z.number().min(0).max(10000).optional(),
  qrToken: z.string().max(64).optional(),
  // Selfie captured at clock-in as a base64 data-URL (owner 2026-07-14) — only
  // required when the branch has clock_selfie_enabled. Cap the string generously;
  // saveClockSelfie enforces the real decoded-byte limit + jpeg/webp type.
  selfie: z.string().max(2_000_000).optional(),
  // Explicit clock direction from the split เข้า/ออก buttons (owner
  // 2026-06-09). When omitted, the server auto-decides (back-compat).
  // "transfer" = "ย้ายสาขาระหว่างวัน" (owner 2026-08-02): close the open shift at
  // the current branch and open one at toBranchId in the same instant, so the
  // rest of the day (pay + SVC share) counts at the branch actually worked.
  intent: z.enum(["in", "out", "transfer"]).optional(),
  // Destination branch for an intent="transfer" punch. Required only then.
  toBranchId: z.number().int().positive().optional()
});

const FIVE_MIN_MS = 5 * 60 * 1000;

// Great-circle distance between two lat/lng points, in metres.
// Standard Haversine formula. Earth radius averaged as 6371 km.
function haversineMeters(
  lat1: number, lng1: number, lat2: number, lng2: number
): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const R = 6371000; // metres
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

// GPS-geofence + QR anti-cheat gates for a branch, run against a supplied
// location/QR reading. Returns an error {status, body} to send back, or null
// when every enabled gate passes. Selfie is NOT saved here (the caller persists
// it after the other guards); we only fold selfieRequired into whether GPS is
// forced — matching the original inline logic. Shared by the normal punch path
// and the branch-transfer path so a transfer enforces the DESTINATION branch's
// gates too (owner 2026-08-02) — a transfer can't become a way to punch in at a
// site you're not physically at.
function antiCheatError(
  branchRow: Branch,
  input: { lat?: number; lng?: number; gpsAccuracy?: number; qrToken?: string }
): { status: number; body: Record<string, unknown> } | null {
  const rotatingQr = branchRow.clock_totp_secret != null;
  const selfieRequired = branchRow.clock_selfie_enabled === 1;
  const geofenceRequired = branchRow.geofence_enabled === 1 || rotatingQr || selfieRequired;

  if (geofenceRequired) {
    if (input.lat == null || input.lng == null) {
      return { status: 400, body: { error: "gps_required" } };
    }
    if (branchRow.latitude == null || branchRow.longitude == null) {
      return { status: 500, body: { error: "geofence_misconfigured" } };
    }
    const distance = haversineMeters(
      input.lat, input.lng, branchRow.latitude, branchRow.longitude
    );
    const effectiveRadius = branchRow.geofence_radius_meters + (input.gpsAccuracy ?? 0);
    if (distance > effectiveRadius) {
      return {
        status: 403,
        body: {
          error: "out_of_geofence",
          distanceMeters: Math.round(distance),
          allowedMeters: branchRow.geofence_radius_meters
        }
      };
    }
  }

  if (rotatingQr) {
    if (!input.qrToken) return { status: 400, body: { error: "qr_required" } };
    if (!verifyClockCode(branchRow.clock_totp_secret!, input.qrToken, Date.now())) {
      return { status: 403, body: { error: "qr_expired" } };
    }
  } else if (branchRow.clock_qr_enabled === 1) {
    if (!input.qrToken) return { status: 400, body: { error: "qr_required" } };
    if (!branchRow.clock_qr_token) return { status: 500, body: { error: "qr_misconfigured" } };
    if (input.qrToken !== branchRow.clock_qr_token) {
      return { status: 403, body: { error: "invalid_qr_token" } };
    }
  }

  return null;
}

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });

  const rl = rateLimit(`clock:${user.id}`, 8, 60_000);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "rate_limited", retryAfterSec: Math.ceil(rl.retryAfterMs / 1000) },
      { status: 429 }
    );
  }

  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_pin_format" }, { status: 400 });
  }

  // The clock-in row is tagged with the staff's currently-selected
  // branch (set via /staff/branch-picker). Without an active branch
  // we can't attribute the entry — payroll-by-branch would be wrong.
  // Staff with 0 branches assigned hits this path; admin must fix
  // their assignments before they can clock in.
  if (!user.activeBranchId) {
    return NextResponse.json({ error: "no_active_branch" }, { status: 400 });
  }

  const db = getDb();
  const row = db.prepare("SELECT pin_hash FROM users WHERE id = ?").get(user.id) as
    | { pin_hash: string | null } | undefined;

  if (!row?.pin_hash) {
    return NextResponse.json({ error: "no_pin_set" }, { status: 400 });
  }
  if (!bcrypt.compareSync(parsed.data.pin, row.pin_hash)) {
    return NextResponse.json({ error: "wrong_pin" }, { status: 401 });
  }

  // ── Branch transfer mid-day (owner 2026-08-02, "ย้ายสาขาระหว่างวัน") ─────
  // Close the open shift at the branch the staff is currently punched into and
  // open one at the destination in the SAME instant. The rest of the day (pay +
  // SVC share) then attributes to the branch actually worked, because the two
  // punch pairs land under different branch_ids. Self-contained: it resolves its
  // own source (the open-clock-in branch) and validates the DESTINATION's
  // anti-cheat gates (the staff is physically there now), so it deliberately
  // sits before the normal roster/branch resolution below.
  if (parsed.data.intent === "transfer") {
    const toBranchId = parsed.data.toBranchId;
    if (toBranchId == null) {
      return NextResponse.json({ error: "transfer_target_required" }, { status: 400 });
    }
    const todayBkkT = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
    // Source = where they're currently clocked in (open in, no out today). You
    // can only transfer OUT of a shift you're actually in.
    const sourceBranchId = openClockInBranchForUserOn(user.id, todayBkkT);
    if (sourceBranchId == null) {
      return NextResponse.json({ error: "not_clocked_in" }, { status: 409 });
    }
    if (toBranchId === sourceBranchId) {
      return NextResponse.json({ error: "same_branch" }, { status: 400 });
    }
    const destBranch = db.prepare("SELECT * FROM branches WHERE id = ?")
      .get(toBranchId) as Branch | undefined;
    if (!destBranch) {
      return NextResponse.json({ error: "branch_not_found" }, { status: 404 });
    }
    if (destBranch.status !== "open") {
      return NextResponse.json({ error: "branch_not_available" }, { status: 400 });
    }
    // Enforce the DESTINATION branch's geofence/QR gates — the staff must be on
    // site to transfer in, exactly like a normal clock-in there.
    const gate = antiCheatError(destBranch, parsed.data);
    if (gate) return NextResponse.json(gate.body, { status: gate.status });
    // Selfie (when the destination requires it) — the in@dest carries it.
    let transferSelfiePath: string | null = null;
    if (destBranch.clock_selfie_enabled === 1) {
      if (!parsed.data.selfie) {
        return NextResponse.json({ error: "selfie_required" }, { status: 400 });
      }
      const saved = saveClockSelfie(user.id, parsed.data.selfie);
      if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: 400 });
      transferSelfiePath = saved.filename;
    }
    // Atomic: out@source + in@dest at the same instant, so no gap/overlap and
    // the two branch pairs are each complete.
    const nowIsoT = new Date().toISOString();
    const tx = db.transaction(() => {
      db.prepare("INSERT INTO time_entries (user_id, type, ts, branch_id) VALUES (?, 'out', ?, ?)")
        .run(user.id, nowIsoT, sourceBranchId);
      db.prepare("INSERT INTO time_entries (user_id, type, ts, branch_id, selfie_path) VALUES (?, 'in', ?, ?, ?)")
        .run(user.id, nowIsoT, toBranchId, transferSelfiePath);
    });
    tx();
    return NextResponse.json({
      ok: true, action: "transfer",
      fromBranchId: sourceBranchId, toBranchId, toBranchName: destBranch.name
    });
  }

  // ── Effective clock branch (owner 2026-07-14) ──────────────────
  // A cross-branch rotator shouldn't have to manually switch their active
  // branch before clocking in at the other site. Resolve the branch this
  // punch attributes to from TODAY's roster: if the active branch has a work
  // shift today keep it; else if exactly one OTHER branch is rostered today,
  // auto-pick that; else fall back to the active branch (the no-shift guard
  // below then produces the right "no shift" error). Everything downstream
  // (geofence, per-branch clock state, no-shift guard, the punch's branch_id,
  // meal-coupon + deviation) uses this resolved branch so the whole flow is
  // consistent — including geofence validating against the site they're at.
  const todayBkk = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
  // activeBranchId is guaranteed non-null by the guard above, so the fallback
  // keeps this a number for the downstream per-branch queries.
  const clockBranchId = resolveClockBranchId(user.id, user.activeBranchId, todayBkk) ?? user.activeBranchId;

  // ── Anti-cheat (TC-2): GPS geofence + QR code ──────────────────
  // Fetch the branch row once here — same row drives both checks
  // and is then handed off to the LINE notify path further down.
  // Both gates are admin-toggleable (branches.geofence_enabled /
  // clock_qr_enabled); when off, we skip the corresponding check
  // entirely so existing deployments keep working.
  const branchRow = db.prepare("SELECT * FROM branches WHERE id = ?")
    .get(clockBranchId) as Branch | undefined;
  if (!branchRow) {
    return NextResponse.json({ error: "branch_not_found" }, { status: 404 });
  }

  // Selfie proves WHO, GPS proves WHERE (owner 2026-07-14). The GPS + QR gates
  // (incl. rotating-QR forcing GPS on) live in antiCheatError so the normal
  // punch and the branch-transfer path enforce identical rules; selfieRequired
  // is still read here because the selfie FILE is saved further down.
  const selfieRequired = branchRow.clock_selfie_enabled === 1;
  const gate = antiCheatError(branchRow, parsed.data);
  if (gate) return NextResponse.json(gate.body, { status: gate.status });

  // คำนวณช่วงวันนี้ (Bangkok local) — todayBkk computed above for branch resolve.
  const startIso = new Date(`${todayBkk}T00:00:00+07:00`).toISOString();
  const endIso = new Date(`${todayBkk}T23:59:59+07:00`).toISOString();

  // Per-branch clock state (owner 2026-06-09): only count punches at the
  // resolved clock branch, so a two-branch staff clocks in/out independently at
  // each (clocking out pairs with THIS branch's in, not the other branch's).
  const todays = db.prepare(`
    SELECT id, type, ts FROM time_entries
    WHERE user_id = ? AND branch_id = ? AND ts >= ? AND ts <= ?
    ORDER BY ts ASC
  `).all(user.id, clockBranchId, startIso, endIso) as Array<{ id: number; type: "in" | "out"; ts: string }>;

  const firstIn = todays.find((e) => e.type === "in") ?? null;
  const firstOut = todays.find((e) => e.type === "out") ?? null;

  const nowMs = Date.now();
  const nowIso = new Date().toISOString();
  const inAge = firstIn ? nowMs - new Date(firstIn.ts).getTime() : Infinity;
  const outAge = firstOut ? nowMs - new Date(firstOut.ts).getTime() : Infinity;

  // ตัดสินใจ action + ตรวจ correction window
  let action: "in" | "out";
  let existing: { id: number; ts: string } | null = null;
  const intent = parsed.data.intent;

  if (intent === "out") {
    // Explicit clock-OUT (split buttons). Cannot clock out without a
    // clock-in today — this is the root fix for "ลืมกดเข้า แล้วกดออก
    // กลายเป็นเวลาเข้า" (owner 2026-06-09). Staff must certify the missing
    // clock-in first.
    if (!firstIn) {
      return NextResponse.json({ error: "no_clock_in_today" }, { status: 409 });
    }
    if (firstOut) {
      if (outAge < FIVE_MIN_MS) { action = "out"; existing = { id: firstOut.id, ts: firstOut.ts }; }
      else return NextResponse.json({ error: "already_done_today" }, { status: 409 });
    } else {
      action = "out";
    }
  } else if (intent === "in") {
    // Explicit clock-IN. If already clocked in earlier today (outside the
    // 5-min self-fix), refuse rather than silently flipping to an OUT.
    if (firstIn) {
      if (inAge < FIVE_MIN_MS) { action = "in"; existing = { id: firstIn.id, ts: firstIn.ts }; }
      else return NextResponse.json({ error: "already_clocked_in" }, { status: 409 });
    } else {
      action = "in";
    }
  } else if (!firstIn) {
    // ── Legacy auto-decide (no intent sent) ──
    action = "in";
  } else if (!firstOut) {
    if (inAge < FIVE_MIN_MS) {
      // ยังอยู่ใน 5 นาทีของ "in" → ถามว่าจะแก้ไหม
      action = "in";
      existing = { id: firstIn.id, ts: firstIn.ts };
    } else {
      action = "out";
    }
  } else {
    if (outAge < FIVE_MIN_MS) {
      action = "out";
      existing = { id: firstOut.id, ts: firstOut.ts };
    } else {
      // นอกหน้าต่าง 5 นาทีของ "out" → ครบแล้ว ติดต่อหัวหน้างาน
      return NextResponse.json({ error: "already_done_today" }, { status: 409 });
    }
  }

  // ── No-shift guard (owner 2026-06-13) ──────────────────────────
  // Block a fresh clock-IN when the user has no WORK shift rostered today
  // (no assignment, or a day-off). Applies to everyone (staff + admin).
  // Only gates a brand-new clock-in — clock-out and the 5-min self-correction
  // (existing != null) pass through so someone already at work can finish.
  if (action === "in" && !existing) {
    // Punches must alternate in → out → in … across ALL branches (owner 2026-12-14): a person whose latest punch today, at another branch, is a clock-IN has not
    // clocked out there — no second clock-in until that is fixed (certify the missing clock-out). An earlier day's missing clock-out is the gate below.
    const elsewhere = clockedInElsewhere(user.id, clockBranchId, todayBkk);
    if (elsewhere) {
      return NextResponse.json({ error: "clocked_in_elsewhere", branchName: elsewhere.branchName }, { status: 409 });
    }

    // Working a day off / holiday (owner 2026-10-04): the person must have been
    // APPROVED first — an approved shift request (ขอเพิ่มกะ / สลับวันหยุด) for today.
    // Approving it normally also puts the shift on the roster; this covers an
    // approval recorded without the roster being touched. A pending (or rejected)
    // request, or just an OT request, no longer opens the clock.
    const approvedToday = hasApprovedShiftRequestOn(user.id, todayBkk);
    if (!approvedToday && !userHasWorkShiftOn(user.id, clockBranchId, todayBkk)) {
      const sup = db.prepare(`
        SELECT m.display_name AS name
        FROM users u JOIN users m ON m.id = u.reports_to_user_id
        WHERE u.id = ?
      `).get(user.id) as { name: string | null } | undefined;
      return NextResponse.json(
        { error: "no_shift_today", supervisorName: sup?.name ?? null },
        { status: 403 }
      );
    }

    // Roster not announced yet (owner 2026-12-19): a month's roster must be published before anyone clocks in on it.
    // An approved shift request still opens its own day (that approval is the announcement for that person).
    if (!approvedToday && unpublishedWithAssignments(clockBranchId, todayBkk.slice(0, 7))) {
      return NextResponse.json({ error: "roster_not_published" }, { status: 403 });
    }

    // ── Late clock-IN guard (owner 2026-12-04, 0-minute grace) ──────────
    // A fresh clock-IN once the rostered shift is already over cannot be a real start of work — it
    // leaves a clock-in with no clock-out (12 Nov: "in" at 21:01 for a 11:00–21:00 shift → blocked
    // for 14 days). Send the person to certify the forgotten clock-IN (immediate effect) and then
    // clock OUT. Skipped when an approved extra-shift request covers today (its times are unknown).
    if (!approvedToday) {
      const lastEnd = workShiftLastEndIso(user.id, clockBranchId, todayBkk);
      if (lastEnd && isPastShiftEnd(Date.now(), lastEnd)) {
        const hhmm = new Date(new Date(lastEnd).getTime() + 7 * 3600_000).toISOString().slice(11, 16);
        return NextResponse.json({ error: "late_clock_in", shiftEnd: hhmm, workDate: todayBkk }, { status: 409 });
      }
    }

    // ── Forgotten clock-out gate (owner 2026-06-14, rewritten 2026-11-09) ──
    // Whoever did not clock OUT cannot clock IN again — in every case — until they press
    // รับทราบ (PIN) on the warning letter for that lapse. The letter is issued here if the system
    // has not sent it yet (e.g. the afternoon run, for a day off, already did). Filing a
    // certification is no longer enough on its own; the certification form acknowledges the
    // letter too. Scoped to a fresh clock-in so nobody mid-shift gets stranded.
    const gate = missingOutClockInGate(user.id, clockBranchId, todayBkk);
    if (gate) {
      return NextResponse.json(
        { error: "prior_day_missing_out", workDate: gate.workDate, warningId: gate.warningId, needsCert: gate.needsCert },
        { status: 409 }
      );
    }
  }

  // กัน race: ถ้า client ส่ง replaceTs มา แต่ server ตอนนี้ไม่เห็น existing
  // (อาจเพราะหน้าต่าง 5 นาทีหมดอายุระหว่างที่ user เลือก) → reject ไม่ INSERT มั่ว
  if (parsed.data.replaceTs !== undefined && !existing) {
    return NextResponse.json(
      { error: "correction_window_expired" },
      { status: 409 }
    );
  }

  if (existing) {
    // ครั้งแรก: ยังไม่ส่ง replaceTs → ถาม client
    if (parsed.data.replaceTs === undefined) {
      return NextResponse.json({
        needsReplace: true,
        action,
        existingTs: existing.ts,
        proposedTs: nowIso
      });
    }

    // เลือก "เปลี่ยนเป็นเวลาปัจจุบัน"
    if (parsed.data.replaceTs === true) {
      const tx = db.transaction(() => {
        // audit: บันทึก self-correction
        db.prepare(`
          INSERT INTO time_entries_audit
            (entry_id, entry_user_id, entry_type, entry_ts, action, admin_id, reason, created_at)
          VALUES (?, ?, ?, ?, 'edit', ?, ?, ?)
        `).run(existing!.id, user.id, action, existing!.ts, user.id, "self-correction (5min window)", nowIso);
        db.prepare("UPDATE time_entries SET ts = ? WHERE id = ?").run(nowIso, existing!.id);
      });
      tx();
      return NextResponse.json({ ok: true, action, replaced: true });
    }

    // เลือก "ใช้เวลาเดิม" → ไม่ทำอะไร
    return NextResponse.json({ ok: true, action, replaced: false });
  }

  // Selfie (owner 2026-07-14) — required when the branch enables it. Saved here
  // (just before the INSERT) so a request that failed an earlier guard
  // (no_shift_today / prior_day_missing_out) never leaves an orphan file. Only
  // fresh punches carry a selfie; the 5-min self-correction path above keeps the
  // original row + its selfie.
  let selfiePath: string | null = null;
  if (selfieRequired) {
    if (!parsed.data.selfie) {
      return NextResponse.json({ error: "selfie_required" }, { status: 400 });
    }
    const saved = saveClockSelfie(user.id, parsed.data.selfie);
    if (!saved.ok) {
      return NextResponse.json({ error: saved.error }, { status: 400 });
    }
    selfiePath = saved.filename;
  }

  // ไม่มี existing → INSERT ใหม่ตามปกติ
  // branch_id = the resolved clock branch (roster-aware) so payroll/timesheets
  // attribute hours to the branch actually worked today, even for a rotator
  // who didn't switch their active branch (owner 2026-07-14).
  db.prepare("INSERT INTO time_entries (user_id, type, ts, branch_id, selfie_path) VALUES (?, ?, ?, ?, ?)")
    .run(user.id, action, nowIso, clockBranchId, selfiePath);

  // ── น้องฮูก: forgot-to-punch detection (owner 2026-06-08) ──────────
  // STRICTLY ADVISORY — the punch above already committed. This only
  // records a soft history flag + returns a prompt to nudge the staff to
  // certify the missing punch. Wrapped so a detection bug can NEVER break
  // a clock-in (the CLAUDE.md morning-window rule).
  let owl: OwlPrompt | null = null;
  try {
    owl = detectPunchAnomaly({
      userId: user.id,
      branchId: clockBranchId,
      action,
      todayBkk
    });
  } catch (e) {
    console.warn("[clock] attendance anomaly detection failed:", e);
  }
  // Don't re-nudge to certify a missing punch the staff already filed a cert
  // for (owner 2026-06-14) — avoids a redundant owl right after they certified
  // yesterday's missing clock-out and got unblocked.
  if (owl) {
    const certed = db.prepare(`
      SELECT 1 FROM time_certifications
      WHERE requested_by = ? AND kind = 'missing' AND entry_type = ?
        AND work_date = ? AND status IN ('pending', 'approved')
      LIMIT 1
    `).get(user.id, owl.kind === "missing_out" ? "out" : "in", owl.work_date);
    if (certed) owl = null;
  }

  // Schedule-deviation (late/early vs roster → maybe a shift swap). Only
  // on a fresh clock-IN, and only when no missing-punch nudge already
  // fired (one prompt per punch). Advisory — never blocks the clock-in.
  let swap: DeviationPrompt | null = null;
  if (action === "in" && !owl) {
    try {
      swap = detectScheduleDeviation({
        userId: user.id,
        branchId: clockBranchId,
        todayBkk,
        actualIso: nowIso
      });
    } catch (e) {
      console.warn("[clock] schedule deviation detection failed:", e);
    }
  }

  // ── MEALPASS early-leave warning (owner 2026-08-09; replaces coupons) ──
  // On a fresh clock-OUT, if the staffer took an in-house MEALPASS meal today (a
  // confirmed order that burned credits) but their clamped worked minutes fall
  // short of the ≥8h bar (480 − 30-min grace) and they have no approved
  // early-leave, warn that the credit will be clawed back from SVC — and let the
  // client offer to request approval. Advisory only; wrapped so it can NEVER
  // break the punch. (Meal coupons retired — MEALPASS is the source now.)
  let foodWarning: { credit: number; workedMinutes: number; workDate: string } | null = null;
  if (action === "out" && clockBranchId) {
    try {
      const meal = db.prepare(
        `SELECT credits FROM mealpass_orders
          WHERE user_id = ? AND order_date = ? AND kind = 'meal' AND status = 'confirmed'
            AND credits > 0 LIMIT 1`
      ).get(user.id, todayBkk) as { credits: number } | undefined;
      if (meal && !hasApprovedEarlyLeave(db, user.id, todayBkk)) {
        const worked = svcWorkedMinutesForUserDate(clockBranchId, user.id, todayBkk);
        if (worked < FOOD_CLAWBACK_MIN_MINUTES) {
          foodWarning = { credit: meal.credits, workedMinutes: worked, workDate: todayBkk };
        }
      }
    } catch (e) {
      console.warn("[clock] mealpass clawback warning failed:", e);
    }
  }

  // On a fresh clock-OUT, if the staffer has an APPROVED "work through the break"
  // request today, confirm that their break won't be deducted and the over-8h
  // pays as OT (owner 2026-09-13). Advisory only — informational, never blocks.
  let breakSkipInfo: { breakLabel: string | null } | null = null;
  if (action === "out") {
    try {
      const bs = db.prepare(
        "SELECT break_label FROM break_skip_requests WHERE user_id = ? AND work_date = ? AND status = 'approved' LIMIT 1"
      ).get(user.id, todayBkk) as { break_label: string | null } | undefined;
      if (bs) breakSkipInfo = { breakLabel: bs.break_label };
    } catch (e) {
      console.warn("[clock] break-skip notice failed:", e);
    }
  }

  // Actual worked minutes today (real time at work, no scheduled-end cap) — used
  // by the client's OT-request confirmation to tell a staffer whose day is under
  // 8h that the after-hours part is paid at the regular rate (owner 2026-09-14).
  let workedMinutesToday: number | null = null;
  if (action === "out" && clockBranchId) {
    try {
      workedMinutesToday = actualWorkedMinutesForUserDate(clockBranchId, user.id, todayBkk);
    } catch (e) {
      console.warn("[clock] worked-minutes calc failed:", e);
    }
  }

  // Does today already have an overtime request (pending or approved)? The client ALWAYS asks when someone leaves after the shift end (owner 2026-12-13):
  // with a request → "did you work overtime?", without → "ท่านไม่มีรายชื่อขอทำงานล่วงเวลาในวันนี้".
  let otCovered = false, otCoveredUntil: string | null = null;
  if (action === "out") {
    try {
      const cov = getDb().prepare("SELECT requested_until AS u FROM ot_requests WHERE user_id = ? AND work_date = ? AND requested_until != '' AND status IN ('pending','approved')").get(user.id, todayBkk) as { u: string } | undefined;
      otCovered = !!cov; otCoveredUntil = cov?.u ?? null;
    } catch (e) { console.warn("[clock] ot lookup failed:", e); }
  }

  // ── Fire-and-forget: ส่ง LINE flex confirmation message on clock-in ──
  // Channel: NOKHOOK OS (platform-level OA, shared across all branches).
  // Branch context: ใช้แค่ดึงเวลาพักกลางวัน + ชื่อสาขามาแสดงในข้อความ.
  // ถ้าระบบยังไม่ได้ตั้ง platform OA หรือพนักงานยังไม่ได้ bind LINE userId
  // → เงียบ ไม่ error ไม่ block response ของ clock-in.
  if (action === "in" && clockBranchId) {
    const platform = getPlatformChannel();
    if (isChannelReady(platform)) {
      // Re-use the branchRow already fetched at the anti-cheat
      // gate above — saves a redundant SELECT.
      const branch = branchRow;
      if (branch) {
        // Build the PERSONA deep link from the request — works on any host
        // (production or local) without depending on a possibly-stale env var.
        const proto = req.headers.get("x-forwarded-proto") ?? "https";
        const host = req.headers.get("host") ?? "ikigaimedihealth.com";
        const personaUrl = `${proto}://${host}/staff/persona`;

        void pushClockInCard({
          userId: user.id,
          displayName: user.display_name,
          branch,
          platformChannelToken: platform!.channel_token!,
          personaUrl,
          clockInIsoTs: nowIso
        }).catch(() => { /* swallow — never block clock-in */ });
      }
    }
  }

  // ── MEALPASS: earn + free drink coupon on clock-in (owner 2026-08-09) ──
  // Full (≥8h ROSTERED) shift → today's 60 food credits, usable immediately.
  // ANY clock-in → one free in-store drink coupon (1/day). Wrapped so a bug
  // here can NEVER block the punch.
  if (action === "in" && clockBranchId) {
    try {
      earnMealpassOnClockIn({ userId: user.id, branchId: clockBranchId, dateBkk: todayBkk, actorId: user.id });
      grantMealpassDrinkCoupon(user.id, clockBranchId, todayBkk);
    } catch (e) {
      console.warn("[clock] mealpass earn/coupon failed:", e);
    }
  }

  // Note: the per-clock-event group "who's in / who's not" Flex was
  // removed in TC-6. The personal pushClockInCard above still gives
  // each staff their own confirmation. Executive group now receives
  // one consolidated 4-category roll-call per day at the configured
  // attendance_summary_time, fired from /api/cron — see
  // src/lib/daily-attendance-summary.ts.

  return NextResponse.json({
    ok: true,
    action,
    ...(owl ? { owl } : {}),
    ...(swap ? { swap } : {}),
    ...(foodWarning ? { foodWarning } : {}),
    ...(breakSkipInfo ? { breakSkipInfo } : {}),
    ...(workedMinutesToday != null ? { workedMinutesToday } : {}),
    ...(action === "out" ? { otCovered, otCoveredUntil } : {})
  });
}
