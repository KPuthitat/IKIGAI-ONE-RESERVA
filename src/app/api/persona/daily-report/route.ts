import { isClinicaAutopost } from "@/lib/clinica-accounta";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, userHasBranch } from "@/lib/auth";
import { getDb, logPersonaAction, type Branch, type DailyReportType } from "@/lib/db";
import {
  shiftOpenFlex, shiftCloseFlex, readinessFlex, notifyToStaffGroup
} from "@/lib/line";
import { todayBkk } from "@/lib/time";
import { upsertDailyServiceCharge } from "@/lib/service-charge";
import { upsertBranchDailyRevenue } from "@/lib/ascenda";
import { salesTargetProgress } from "@/lib/sales-target";
import { replaceShiftCloseIncome, ledgerDashboard } from "@/lib/accounta-db";
import { verifyAdminPin } from "@/lib/admin-pin";
import { nameWithPrefix } from "@/lib/name";

// POST /api/persona/daily-report
//
// One endpoint for all 4 daily-report types:
//   shift_open        — เช็คลิสต์ก่อนเริ่มงาน (Phase B, live)
//   shift_close       — เช็คลิสต์หลังเลิกงาน (Phase C, live as of 2026-05)
//   readiness_1130    — รายงานความพร้อมรอบเช้า (live as of 2026-05)
//   readiness_1600    — รายงานความพร้อมรอบบ่าย (live as of 2026-05)
//
// The body always carries `type` + `branch_id` + `data` (JSON blob whose
// shape depends on the type). Server derives `report_date` from
// todayBkk() so staff can't back-date a report. The user_id is taken
// from the session, not the body. The LINE Flex card is pushed to the
// branch's staff_group_id (NOT the session activeBranchId), so
// notifications always land in the right group.
//
// One report per (branch, type, date) — enforced at the DB layer by
// idx_daily_reports_unique_per_day. The route also checks for an
// existing row first so we can return a friendly 409 with the
// previous row's metadata rather than a raw SQLITE_CONSTRAINT.

// Checklist is dynamic — admin can add/edit items at /admin/persona/checklist.
// We store the rendered label alongside the checked state so historical
// reports stay readable even after admin renames or deletes an item.
//
// Optional `note` lets staff explain why an item is being skipped today
// ("ฝนตกหนัก ตั้งป้ายไม่ได้" etc.). When set on an unchecked row, the
// LINE card renders it under the label as a skipped-with-reason
// item rather than a red ✗ "not done".
const ChecklistEntry = z.object({
  label: z.string().min(1).max(200),
  checked: z.boolean(),
  note: z.string().max(500).nullable().optional(),
  /** "checkbox" | "text" | "choice" | "amount" | "section" — staff
   *  form sends this so the LINE renderer can distinguish render kinds.
   *  For choice items, `note` holds the selected option text. For
   *  amount items, `note` holds the formatted "12,345.67" baht value.
   *  For section, neither checked nor note is meaningful (renderer
   *  treats it as a group header). Optional for back-compat with rows
   *  submitted before P5c. */
  kind: z.enum(["checkbox", "text", "choice", "amount", "section"]).optional(),
  /** When true, the row is a child of the previous top-level item.
   *  Staff form orders parents-then-children and sets this flag on
   *  children; the LINE Flex renderer indents accordingly. */
  is_child: z.boolean().optional(),
  /** When true, this is an amount row admin marked as a LINE-card
   *  headline. Multiple rows can carry this; the API extracts them
   *  in submitted order and the Flex builder stacks them above the
   *  checklist body, first biggest. */
  is_headline: z.boolean().optional(),
  /** Optional small-text help displayed under the label on the LINE
   *  card. Passed through from admin's row.description. */
  description: z.string().max(500).nullable().optional()
});

// Per-type data schemas. Each form in the staff UI submits one of these.
const ShiftOpenData = z.object({
  yesterday_closing_amount: z.number().min(0).max(10_000_000).nullable(),
  morning_drawer_amount: z.number().min(0).max(10_000_000).nullable(),
  checklist: z.array(ChecklistEntry).max(50)
});
const ShiftCloseData = z.object({
  closing_drawer_amount: z.number().min(0).max(10_000_000).nullable(),
  // POS-collected Service Charge for the day. Optional (null = staff
  // skipped the field; admin will need to fill via /admin/persona/service-charge).
  // 0 is allowed (e.g. closed for renovation, but you still ran the
  // shift_close form). Cap at 999_999 baht/day — matches the admin route.
  service_charge_amount: z.number().min(0).max(999_999).nullable().optional(),
  // 2026-05-27 — daily revenue for ASCENDA. Lands in branch_daily_revenue
  // (NOT in daily_reports.data — that table is the source of truth for
  // financial figures, and the ASCENDA COL/sales-growth calculators
  // read from there). Optional so staff can skip and admin backfills
  // later via /admin/ascenda/revenue.
  daily_revenue: z.number().min(0).max(10_000_000).nullable().optional(),
  // จำนวนบิล/ใบเสร็จทั้งวัน (owner 2026-06-25) — single total entered next to
  // ยอดขาย at close; mirrored into branch_daily_revenue and shown in the daybook.
  bill_count: z.number().int().min(0).max(100_000).nullable().optional(),
  // Material ordered today (owner 2026-06-21) — stored in daily_reports.data
  // for the close report's quota comparison. null = branch quota feature off.
  material_ordered_today: z.number().min(0).max(10_000_000).nullable().optional(),
  // Per-channel sales breakdown (owner 2026-06-21). When present, the sum
  // must equal daily_revenue exactly — enforced server-side below — and each
  // channel is mirrored into the ACCOUNTA รายรับ ledger.
  channel_amounts: z.array(z.object({
    channel_id: z.number().int().positive().nullable().optional(),
    channel: z.string().trim().min(1).max(60),
    amount: z.number().min(0).max(10_000_000),
    is_credit: z.boolean().optional()
  })).max(40).optional(),
  checklist: z.array(ChecklistEntry).max(50)
});
// Readiness reports (11:30 + 16:00) — 2026-05-21 onward driven entirely
// by the admin checklist. Legacy fields (team_communications, menus_*,
// alcohol_status) are still accepted-and-ignored for back-compat with
// any stale client tabs, but the canonical payload is just the
// checklist array. Migration seeds equivalent defaults per branch so
// admins get the same 4 items they had before.
const ReadinessData = z.object({
  checklist: z.array(ChecklistEntry).max(50).default([]),
  // Tolerated legacy keys — never read by the new code, but Zod would
  // otherwise reject them if a stale browser tab POSTs with the old
  // shape. We use passthrough() conceptually via these optionals.
  team_communications: z.string().max(2000).optional(),
  menus_not_ready: z.string().max(2000).optional(),
  menus_modified: z.string().max(2000).optional(),
  alcohol_status: z.enum(["ok", "blocked"]).optional()
});

const Body = z.object({
  type: z.enum(["shift_open", "shift_close", "readiness_1130", "readiness_1600"]),
  branch_id: z.number().int().positive(),
  data: z.unknown(),    // narrowed per-type below
  /** PIN required only for shift_close — confirms staff identity before
   *  submitting the closing report (amounts + checklist). */
  pin: z.string().optional(),
  /** shift_close only (owner 2026-06-22): submit/edit for a past date within
   *  the 7-day window. Omitted = today. */
  report_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** When editing a date that already has a live report, supersede it instead
   *  of returning 409. The close form sets this when it loaded an existing
   *  report for editing. */
  replace_existing: z.boolean().optional()
});

// 7-day back-date/edit window for shift_close (owner 2026-06-22).
const BACKDATE_DAYS = 7;

// Type-aware data validator. Returns the parsed data on success, or
// a Zod error to send back as 400. Keeps the route handler tidy.
function validateData(
  type: z.infer<typeof Body>["type"],
  data: unknown
): { ok: true; data: unknown } | { ok: false; detail: unknown } {
  let result;
  switch (type) {
    case "shift_open":     result = ShiftOpenData.safeParse(data); break;
    case "shift_close":    result = ShiftCloseData.safeParse(data); break;
    case "readiness_1130":
    case "readiness_1600": result = ReadinessData.safeParse(data); break;
  }
  if (!result.success) return { ok: false, detail: result.error.flatten() };
  return { ok: true, data: result.data };
}

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });

  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_body", detail: parsed.error.flatten() },
      { status: 400 }
    );
  }
  const { type, branch_id, data, pin } = parsed.data;
  // report_date: today by default. shift_close may back-date within the last
  // 7 days (owner 2026-06-22) to fix a past day. Future dates and anything
  // older than the window are rejected.
  const today = todayBkk();
  let report_date = today;
  if (type === "shift_close" && parsed.data.report_date) {
    report_date = parsed.data.report_date;
    const minDate = new Date(Date.now() + 7 * 3600_000 - (BACKDATE_DAYS - 1) * 86400_000)
      .toISOString().slice(0, 10);
    if (report_date > today || report_date < minDate) {
      return NextResponse.json(
        { error: "date_out_of_window", message: `ส่ง/แก้ย้อนหลังได้เฉพาะ ${BACKDATE_DAYS} วันล่าสุด (ตั้งแต่ ${minDate})` },
        { status: 400 }
      );
    }
  }

  // PIN gate — only for shift_close (the financially significant report).
  // shift_open and readiness reports are informational and don't carry
  // cash amounts, so we don't burden staff with PIN entry for those.
  if (type === "shift_close") {
    const pinStr = (pin ?? "").trim();
    if (!pinStr) {
      return NextResponse.json(
        { error: "pin_required", message: "ต้องใส่ PIN ก่อนส่งรายงานปิดกะ" },
        { status: 400 }
      );
    }
    const pinCheck = verifyAdminPin(user.id, pinStr);
    if (!pinCheck.ok) {
      return NextResponse.json(
        { error: pinCheck.reason, message: pinCheck.reason === "no_pin" ? "ยังไม่ได้ตั้ง PIN — ไปตั้งที่หน้าลงเวลา" : "PIN ไม่ถูกต้อง" },
        { status: 401 }
      );
    }
  }

  // Authorization: staff can only submit reports for branches they're
  // assigned to. Stops a curious staff from spoofing a different
  // branch's id in DevTools and pushing into that group.
  if (!userHasBranch(user, branch_id)) {
    return NextResponse.json({ error: "branch_forbidden" }, { status: 403 });
  }

  const v = validateData(type, data);
  if (!v.ok) {
    return NextResponse.json(
      { error: "invalid_data", detail: v.detail },
      { status: 400 }
    );
  }

  const db = getDb();
  const branch = db.prepare("SELECT * FROM branches WHERE id = ?")
    .get(branch_id) as Branch | undefined;
  if (!branch) return NextResponse.json({ error: "branch_not_found" }, { status: 404 });

  // Duplicate guard: one LIVE (non-superseded) report per (branch,
  // type, date). Ties to the unique partial index — we check first
  // so the response includes the existing row's metadata instead of
  // a raw SQLITE_CONSTRAINT.
  const existing = db.prepare(`
    SELECT r.id, r.user_id, r.created_at,
           u.display_name AS opener_name, u.title_prefix AS opener_prefix
    FROM daily_reports r JOIN users u ON r.user_id = u.id
    WHERE r.type = ? AND r.branch_id = ? AND r.report_date = ?
      AND r.superseded_at IS NULL
  `).get(type, branch.id, report_date) as
    | { id: number; user_id: number; created_at: string; opener_name: string; opener_prefix: string | null }
    | undefined;
  const insertedAt = new Date().toISOString();
  // Edit flow (owner 2026-06-22): when the form loaded an existing report for
  // a date and the user re-submits with replace_existing, supersede the live
  // row (keeping it as history) and chain the new one to it. The PIN already
  // recorded who made the edit. Without replace_existing a live row → 409.
  let replacesId: number | null = null;
  if (existing) {
    if (type === "shift_close" && parsed.data.replace_existing) {
      db.prepare("UPDATE daily_reports SET superseded_at = ? WHERE id = ?").run(insertedAt, existing.id);
      replacesId = existing.id;
    } else {
      return NextResponse.json({
        error: "already_submitted",
        existing: {
          id: existing.id,
          opener_name: nameWithPrefix(existing.opener_prefix, existing.opener_name),
          created_at: existing.created_at
        }
      }, { status: 409 });
    }
  }

  // Per-channel model (owner 2026-06-22): the day's total IS the sum of the
  // channels. Make daily_revenue authoritative server-side so it can't drift
  // from the breakdown, then carry on (no reconciliation block).
  if (type === "shift_close") {
    const d = v.data as z.infer<typeof ShiftCloseData> & { daily_revenue?: number | null };
    const chans = d.channel_amounts ?? [];
    if (chans.length > 0) {
      d.daily_revenue = Math.round(chans.reduce((s, c) => s + (Number(c.amount) || 0), 0) * 100) / 100;
    }
  }

  // Chain the new row to whatever it supersedes: the row we just replaced
  // above, or (for the admin-unlock flow) the most recent superseded row.
  const supersededPrev = replacesId == null
    ? (db.prepare(`
        SELECT id FROM daily_reports
        WHERE type = ? AND branch_id = ? AND report_date = ?
          AND superseded_at IS NOT NULL
        ORDER BY id DESC LIMIT 1
      `).get(type, branch.id, report_date) as { id: number } | undefined)
    : undefined;
  const effectiveReplacesId = replacesId ?? supersededPrev?.id ?? null;
  const isRevision = effectiveReplacesId != null;

  const result = db.prepare(`
    INSERT INTO daily_reports
      (type, branch_id, user_id, report_date, data, replaces_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    type as DailyReportType,
    branch.id,
    user.id,
    report_date,
    JSON.stringify(v.data),
    effectiveReplacesId,
    insertedAt,
    insertedAt
  );
  const id = result.lastInsertRowid as number;

  // Activity log — minimal: action + by-user + ref_id pointing at
  // the new daily_reports row. Different action verb for revisions
  // so admin reading the log can tell them apart.
  logPersonaAction(
    user.id,
    isRevision ? `daily_report.resubmit.${type}` : `daily_report.submit.${type}`,
    id
  );

  // Service Charge — when staff submits a shift_close report with the
  // service_charge_amount field set, upsert into daily_service_charge
  // so the monthly SVC engine has the data without a separate admin
  // entry step. Audit:
  //   • daily_service_charge.entered_by_user_id = the closing staff
  //   • persona_activity_log gets svc.daily.create/.update too
  // We tolerate null (staff opted to skip; admin can fill later) and
  // 0 (e.g. closed all day for renovation). A revision overwrites the
  // existing row by date — the entered_by/audit columns preserve the
  // history via persona_activity_log.
  if (type === "shift_close") {
    const d = v.data as z.infer<typeof ShiftCloseData>;
    if (d.service_charge_amount != null) {
      try {
        const svc = upsertDailyServiceCharge({
          branchId: branch.id,
          date: report_date,
          amountBaht: d.service_charge_amount,
          userId: user.id,
          dailyReportId: id
        });
        logPersonaAction(
          user.id,
          svc.created ? "svc.daily.create" : "svc.daily.update",
          svc.id
        );
      } catch (e) {
        // Don't fail the whole report submission on an SVC hiccup;
        // admin can re-enter from /admin/persona/service-charge.
        console.error("svc upsert from shift_close failed", e);
      }
    }
    // ASCENDA daily revenue (2026-05-27). Same fire-and-forget shape
    // as SVC — a hiccup here can't block the shift_close submission,
    // admin can backfill from /admin/ascenda/revenue.
    // A clinic branch whose income is posted from the HIS files (owner 2026-10-04) does
    // not take sales / channels from the close form — the files own them, and writing
    // here too would double the day. The close keeps only the cash count + checklist.
    const filesOwnIncome = isClinicaAutopost(branch.id);
    if (d.daily_revenue != null) {
      try {
        const rev = upsertBranchDailyRevenue({
          branchId: branch.id,
          date: report_date,
          revenue: d.daily_revenue,
          userId: user.id,
          source: "shift_close",
          billCount: d.bill_count ?? null
        });
        logPersonaAction(
          user.id,
          rev.created ? "ascenda.revenue.create" : "ascenda.revenue.update",
          rev.id
        );
      } catch (e) {
        console.error("revenue upsert from shift_close failed", e);
      }
    }
    // Mirror into the ACCOUNTA รายรับ ledger (owner 2026-06-21). Per-channel
    // from the reconciled breakdown; else the single daily total. Already
    // reconciled above, so the channel rows sum to daily_revenue. Fire-and-
    // forget — never blocks the close.
    try {
      const chans = (d.channel_amounts ?? [])
        .filter((c) => c.amount > 0)
        .map((c) => ({ channel: c.channel, amount: c.amount, isOutstanding: !!c.is_credit }));
      const filesCoverDay = filesOwnIncome && !!db.prepare("SELECT 1 FROM accounta_income WHERE branch_id = ? AND source = 'clinic' AND income_date = ? LIMIT 1").get(branch.id, report_date);
      if (filesCoverDay) {
        // the HIS files already posted this day — a second copy from the close would double it
      } else if (chans.length > 0) {
        replaceShiftCloseIncome(branch.id, report_date, user.id, chans);
      } else if (d.daily_revenue != null) {
        replaceShiftCloseIncome(branch.id, report_date, user.id, [{ channel: null, amount: d.daily_revenue }]);
      }
    } catch (e) {
      console.error("รายรับ ledger sync from shift_close failed", e);
    }
  }

  // Build + push the Flex card to the branch staff group. Fire-and-forget
  // so a LINE API hiccup doesn't block the form submission.
  // Each type gets its own Flex builder so admin can tell at a glance
  // which report just landed.
  const normalizeChecklist = (
    items: Array<{
      label: string;
      checked: boolean;
      note?: string | null;
      is_child?: boolean;
      kind?: string;
      is_headline?: boolean;
      description?: string | null;
    }>
  ) =>
    items.map((c) => ({
      label: c.label,
      checked: c.checked,
      note: c.note ?? null,
      is_child: !!c.is_child,
      kind: c.kind,
      is_headline: !!c.is_headline,
      description: c.description ?? null
    }));

  // Pull out ALL headline-amount entries with values so the Flex
  // builder can stack them above the body — first one biggest. The
  // submit-order from the staff form mirrors admin's display_order.
  const headlinesFor = (
    items: Array<{ label: string; note?: string | null; is_headline?: boolean }>
  ): Array<{ label: string; amount: string }> => {
    return items
      .filter((c) => c.is_headline && c.note?.trim())
      .map((c) => ({ label: c.label, amount: (c.note ?? "").trim() }));
  };

  let flex;
  if (type === "shift_open") {
    const d = v.data as z.infer<typeof ShiftOpenData>;
    flex = shiftOpenFlex({
      branchName: branch.name,
      reportDate: report_date,
      openerName: user.display_name,
      yesterdayClosingAmount: d.yesterday_closing_amount,
      morningDrawerAmount: d.morning_drawer_amount,
      checklist: normalizeChecklist(d.checklist),
      headlines: headlinesFor(d.checklist),
      isRevision,
      headerColor: branch.brand_color
    });
  } else if (type === "shift_close") {
    const d = v.data as z.infer<typeof ShiftCloseData>;
    flex = shiftCloseFlex({
      branchName: branch.name,
      reportDate: report_date,
      closerName: user.display_name,
      closingDrawerAmount: d.closing_drawer_amount,
      serviceChargeAmount: d.service_charge_amount ?? null,
      // 2026-05-28: pass daily revenue through so the Flex card's
      // headline block features it alongside closing + SVC. Source
      // of truth is branch_daily_revenue (set elsewhere in this
      // handler) — we forward the in-flight value to the renderer
      // without persisting it in daily_reports.data.
      dailyRevenue: d.daily_revenue ?? null,
      channels: (d.channel_amounts ?? [])
        .filter((c) => c.amount > 0)
        .map((c) => ({ name: c.channel, amount: c.amount, isCredit: !!c.is_credit })),
      // ยอดขายเทียบเป้าเดือนนี้ (owner 2026-07-11). Base the bar on the ledger's
      // month salesRevenue (same source as the ACCOUNTA page + โควตา card) — the
      // shift-close income was mirrored into the ledger above, so it's fresh.
      // null when the branch has no monthly sales target set → card skips the bar.
      salesTarget: (() => {
        const monthSales = ledgerDashboard(branch.id, "month", report_date).salesRevenue;
        const st = salesTargetProgress(branch.id, report_date, monthSales);
        return st.hasTarget
          ? { target: st.monthlyTarget, sales: st.monthToDateSales, pct: st.monthPct }
          : null;
      })(),
      checklist: normalizeChecklist(d.checklist),
      headlines: headlinesFor(d.checklist),
      isRevision,
      headerColor: branch.brand_color,
      // Per-branch override (2026-05-30): admin picks which of the
      // three default money fields render in the red headline box.
      // Columns default to 1 (= include) so legacy behaviour is
      // preserved until admin explicitly toggles a field off in the
      // checklist editor for type=shift_close.
      defaultFieldPrimary: {
        closingDrawer: branch.sc_show_drawer_primary === 1,
        serviceCharge: branch.sc_show_svc_primary === 1,
        dailyRevenue: branch.sc_show_revenue_primary === 1
      },
      // 2026-05-30 extension — admin can rename + reorder. NULL
      // labels stay as the hardcoded Thai defaults inside the Flex
      // builder; orders default to 1/2/3.
      defaultFieldConfig: {
        closingDrawer: {
          label: branch.sc_drawer_label,
          order: branch.sc_drawer_order
        },
        serviceCharge: {
          label: branch.sc_svc_label,
          order: branch.sc_svc_order
        },
        dailyRevenue: {
          label: branch.sc_revenue_label,
          order: branch.sc_revenue_order
        }
      }
    });
  } else {
    // readiness_1130 / readiness_1600 — fully driven by the admin
    // checklist. Slot label + time still come from branch settings so
    // the Flex card reads "รายงานความพร้อมรอบเช้า (11:30 น.)" etc.
    const d = v.data as z.infer<typeof ReadinessData>;
    const isMorning = type === "readiness_1130";
    flex = readinessFlex({
      branchName: branch.name,
      reportDate: report_date,
      reporterName: user.display_name,
      slotLabel: isMorning ? "รอบเช้า" : "รอบบ่าย",
      slotTime: isMorning
        ? branch.readiness_morning_time
        : branch.readiness_afternoon_time,
      checklist: normalizeChecklist(d.checklist ?? []),
      headlines: headlinesFor(d.checklist ?? []),
      isRevision,
      headerColor: branch.brand_color
    });
  }
  // PERSONA notifications route through the NOKHOOK OS LINE OA into
  // the cross-branch shared staff group when configured. Falls back
  // to the per-branch group automatically if the global OA hasn't
  // been set up yet — see notifyToStaffGroup in line.ts.
  notifyToStaffGroup(branch, flex, "global").catch((e) =>
    console.error("notify daily-report error", e)
  );

  return NextResponse.json({ ok: true, id });
}
