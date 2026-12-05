// /admin/persona/settings — per-branch PERSONA settings.
//
// Phase 1 (this file): readiness round times only — admin sets the
// morning + afternoon HH:MM that the staff form and LINE Flex card
// will display for this branch. Server passes the current branch's
// existing values to a client component which posts the edits back.
//
// The active branch comes from the session (set via topbar pill);
// admin switches branches there, not here.

import Link from "next/link";
import type { Metadata } from "next";
import { requireAdmin } from "@/lib/auth";
import { getDb, getSystemSettings, type Branch } from "@/lib/db";
import { getLang } from "@/lib/lang-server";
import { t } from "@/lib/i18n";
import BranchSettingsForm from "./BranchSettingsForm";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "ตั้งค่าสาขา · PERSONA" };

export default function PersonaSettingsPage() {
  const user = requireAdmin();
  const lang = getLang();

  if (!user.activeBranchId) {
    return (
      <div className="card text-sm text-slate-600">
        {t(lang, "admin.notAssignedBranch")}
      </div>
    );
  }

  const db = getDb();
  const branch = db.prepare("SELECT * FROM branches WHERE id = ?")
    .get(user.activeBranchId) as Branch | undefined;
  const hrGroupName = getSystemSettings().recruita_exec_group_name?.trim() || null;
  if (!branch) {
    return <div className="card text-sm text-slate-600">{t(lang, "common.error")}</div>;
  }

  return (
    <div className="space-y-4">
      <div>
        <Link href="/admin/persona" className="text-sm text-slate-500 hover:text-brand">
          ← {t(lang, "common.back")}
        </Link>
      </div>
      <div>
        <h1 className="text-2xl font-bold text-slate-800">
          {t(lang, "admin.persona.settings.title")}
          <span className="ml-2 text-sm font-medium text-brand">· {branch.name}</span>
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          {t(lang, "admin.persona.settings.subtitle")}
        </p>
      </div>

      <BranchSettingsForm
        morningTime={branch.readiness_morning_time}
        afternoonTime={branch.readiness_afternoon_time}
        brandColor={branch.brand_color}
        latitude={branch.latitude}
        longitude={branch.longitude}
        geofenceRadiusMeters={branch.geofence_radius_meters}
        geofenceEnabled={branch.geofence_enabled === 1}
        clockQrToken={branch.clock_qr_token}
        clockQrEnabled={branch.clock_qr_enabled === 1}
        rotatingQrEnabled={branch.clock_totp_secret != null}
        selfieEnabled={branch.clock_selfie_enabled === 1}
        requireServiceCharge={branch.require_service_charge === 1}
        requireYesterdayClosing={branch.require_yesterday_closing === 1}
        requireMorningOpening={branch.require_morning_opening === 1}
        requireTodayClosing={branch.require_today_closing === 1}
        requireDailyRevenue={branch.require_daily_revenue === 1}
        materialQuotaEnabled={branch.material_quota_enabled === 1}
        materialTargetSales={branch.material_target_sales}
        materialBudgetPct={branch.material_budget_pct}
        materialBudgetPct2={branch.material_budget_pct2}
        materialReservePct={branch.material_reserve_pct ?? 0}
        materialPurchaseWeekday={branch.material_purchase_weekday}
        attendanceSummaryTime={branch.attendance_summary_time}
        shiftNotifyTime={branch.shift_notify_time}
        pendingDigestTime={branch.pending_digest_time}
        interviewAddress={branch.interview_address}
        interviewMapUrl={branch.interview_map_url}
        hrGroupName={hrGroupName}
        branchName={branch.name}
      />
    </div>
  );
}
