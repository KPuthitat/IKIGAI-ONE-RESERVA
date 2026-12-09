"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import { useLang } from "@/lib/LangProvider";
import Switch from "@/app/components/Switch";

// Client form for editing per-branch PERSONA settings. Today this
// covers just the 2 readiness round times — staff form subtitles +
// LINE Flex card titles consume these. Both are HH:MM type=time
// inputs so mobile gets the native time picker.
//
// "Reset" button reverts both fields to the system defaults
// (11:30 / 16:00) — common case when a branch wants the original
// rounds back after experimenting.

const DEFAULT_MORNING = "11:30";
const DEFAULT_AFTERNOON = "16:00";

// Default CI hex used when admin hasn't picked a brand colour yet.
// Matches COLOR_INK_700 in line.ts so the preview chip and the
// fallback Flex header agree visually.
const DEFAULT_BRAND_COLOR = "#1a1a2e";

/** Small badge showing which LINE group a notification will be sent to.
 *  Pulls the configured group name from system-settings; if not set, shows
 *  a neutral placeholder so the admin knows to configure it. */
function HrGroupChip({ name }: { name: string | null }) {
  return name
    ? <span className="text-[10px] px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 font-medium whitespace-nowrap">
        ส่งถึงกลุ่ม: {name}
      </span>
    : <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 font-medium whitespace-nowrap">
        ส่งถึงกลุ่ม HR (ตั้งชื่อกลุ่มที่ System Settings)
      </span>;
}

export default function BranchSettingsForm({
  morningTime,
  afternoonTime,
  brandColor,
  latitude,
  longitude,
  geofenceRadiusMeters,
  geofenceEnabled,
  clockQrToken,
  clockQrEnabled,
  rotatingQrEnabled,
  selfieEnabled,
  requireServiceCharge,
  requireYesterdayClosing,
  requireMorningOpening,
  requireTodayClosing,
  requireDailyRevenue,
  materialQuotaEnabled,
  materialTargetSales,
  materialBudgetPct,
  materialBudgetPct2,
  materialReservePct,
  materialPurchaseWeekday,
  attendanceSummaryTime,
  shiftNotifyTime,
  pendingDigestTime,
  interviewAddress,
  interviewMapUrl,
  hrGroupName,
  branchName
}: {
  morningTime: string;
  afternoonTime: string;
  brandColor: string | null;
  latitude: number | null;
  longitude: number | null;
  geofenceRadiusMeters: number;
  geofenceEnabled: boolean;
  clockQrToken: string | null;
  clockQrEnabled: boolean;
  rotatingQrEnabled: boolean;
  selfieEnabled: boolean;
  requireServiceCharge: boolean;
  requireYesterdayClosing: boolean;
  requireMorningOpening: boolean;
  requireTodayClosing: boolean;
  requireDailyRevenue: boolean;
  materialQuotaEnabled: boolean;
  materialTargetSales: number;
  materialBudgetPct: number;
  materialBudgetPct2: number | null;
  materialReservePct: number;
  materialPurchaseWeekday: number;
  attendanceSummaryTime: string | null;
  shiftNotifyTime: string | null;
  pendingDigestTime: string | null;
  interviewAddress: string | null;
  interviewMapUrl: string | null;
  hrGroupName: string | null;  // label from system_settings.recruita_exec_group_name
  branchName: string;
}) {
  const router = useRouter();
  const { t } = useLang();

  const [morning, setMorning] = useState(morningTime);
  const [afternoon, setAfternoon] = useState(afternoonTime);
  // Brand colour stored as nullable hex. Empty string in the input
  // means "use default" — we normalise to null on submit.
  const [color, setColor] = useState<string>(brandColor || "");
  // RECRUITA per-branch interview venue (owner 2026-07-06).
  const [ivAddress, setIvAddress] = useState<string>(interviewAddress || "");
  const [ivMapUrl, setIvMapUrl] = useState<string>(interviewMapUrl || "");

  // ── Time Clock anti-cheat fields ─────────────────────────────────
  // GPS coords as strings so the input can be empty (NULL on save).
  // Browser's geolocation API returns numbers; we stringify on capture.
  const [lat, setLat] = useState<string>(latitude == null ? "" : String(latitude));
  const [lng, setLng] = useState<string>(longitude == null ? "" : String(longitude));
  const [radius, setRadius] = useState<number>(geofenceRadiusMeters);
  const [geoOn, setGeoOn] = useState<boolean>(geofenceEnabled);
  const [qrToken, setQrToken] = useState<string>(clockQrToken || "");
  const [qrOn, setQrOn] = useState<boolean>(clockQrEnabled);
  // Rotating QR (owner 2026-07-14) — door display shows a 30s code; forces GPS.
  const [rotOn, setRotOn] = useState<boolean>(rotatingQrEnabled);
  // Selfie at clock-in (owner 2026-07-14) — own-device anti-cheat; forces GPS.
  const [selfieOn, setSelfieOn] = useState<boolean>(selfieEnabled);
  // require_service_charge toggle (added 2026-05-23). When ON, the
  // shift_close staff form shows a mandatory "ยอดเซอร์วิสชาร์จ"
  // field that feeds the staff-share calculator. When OFF, the
  // field is hidden and admin backfills back-office.
  const [svcRequired, setSvcRequired] = useState<boolean>(requireServiceCharge);
  // Required-financial-checklist toggles (2026-05-25). DEFAULT ON in
  // schema so every existing branch picks them up; admin flips off
  // when not needed (e.g. cashless-only branch).
  const [yClosingReq, setYClosingReq] = useState<boolean>(requireYesterdayClosing);
  const [mOpeningReq, setMOpeningReq] = useState<boolean>(requireMorningOpening);
  const [tClosingReq, setTClosingReq] = useState<boolean>(requireTodayClosing);
  // require_daily_revenue toggle (2026-05-28). When ON, the shift_close
  // form shows the optional "ยอดขายวันนี้" field which feeds
  // branch_daily_revenue + appears as a headline figure on the LINE
  // Flex card. OFF = field hidden, admin backfills via /admin/ascenda.
  const [dailyRevReq, setDailyRevReq] = useState<boolean>(requireDailyRevenue);
  // Material-purchase quota (owner 2026-06-21). X = monthly sales target,
  // Y = max material %, weekday = the one weekly buying day. Strings for the
  // numeric inputs so the field can be cleared while typing.
  const [matQuotaOn, setMatQuotaOn] = useState<boolean>(materialQuotaEnabled);
  const [matPct, setMatPct] = useState<string>(String(materialBudgetPct || ""));
  const [matPct2, setMatPct2] = useState<string>(materialBudgetPct2 == null ? "" : String(materialBudgetPct2));
  const [matReserve, setMatReserve] = useState<string>(materialReservePct ? String(materialReservePct) : "");
  const [matWeekday, setMatWeekday] = useState<number>(materialPurchaseWeekday);
  // Daily attendance summary times — comma-separated HH:MM values,
  // e.g. "08:30,17:00". Routes to the HR group. Legacy single-time
  // field is kept for backwards compat but superseded by this.
  const [summaryTimes, setSummaryTimes] = useState<string>(() => {
    // Prefer the new JSON array field if present
    if (typeof attendanceSummaryTime === "string" && attendanceSummaryTime.startsWith("[")) {
      try {
        const arr = JSON.parse(attendanceSummaryTime) as string[];
        return arr.join(", ");
      } catch { /* fall through */ }
    }
    return attendanceSummaryTime || "";
  });
  // Per-shift personal LINE reminder time. Empty = auto off.
  const [shiftNotify, setShiftNotify] = useState<string>(
    shiftNotifyTime || ""
  );
  // Daily pending-requests digest time (owner 2026-06-05) — HH:MM
  // Bangkok. Empty = digest off. Sends a summary of staff requests
  // still waiting (shift-change + pending leave) to the exec/HR group.
  const [pendingDigest, setPendingDigest] = useState<string>(
    pendingDigestTime || ""
  );
  // Per-section status text for the geolocate button (success/error
  // feedback after the navigator.geolocation callback returns).
  const [geoStatus, setGeoStatus] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Pristine = same as last saved values. Disables Save when there's
  // nothing to write, which keeps the activity log from filling up
  // with no-op entries when admin clicks Save twice in a row.
  const pristine =
    morning === morningTime &&
    afternoon === afternoonTime &&
    (color || null) === (brandColor || null) &&
    lat === (latitude == null ? "" : String(latitude)) &&
    lng === (longitude == null ? "" : String(longitude)) &&
    radius === geofenceRadiusMeters &&
    geoOn === geofenceEnabled &&
    (qrToken || null) === (clockQrToken || null) &&
    qrOn === clockQrEnabled &&
    rotOn === rotatingQrEnabled &&
    selfieOn === selfieEnabled &&
    svcRequired === requireServiceCharge &&
    yClosingReq === requireYesterdayClosing &&
    mOpeningReq === requireMorningOpening &&
    tClosingReq === requireTodayClosing &&
    dailyRevReq === requireDailyRevenue &&
    matQuotaOn === materialQuotaEnabled &&
    matPct === String(materialBudgetPct || "") &&
    matPct2 === (materialBudgetPct2 == null ? "" : String(materialBudgetPct2)) &&
    matReserve === (materialReservePct ? String(materialReservePct) : "") &&
    matWeekday === materialPurchaseWeekday &&
    (summaryTimes || null) === (attendanceSummaryTime || null) &&
    (shiftNotify || null) === (shiftNotifyTime || null) &&
    (pendingDigest || null) === (pendingDigestTime || null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    setBusy(true);
    try {
      // Parse lat/lng from string inputs. Empty string → null (the
      // server treats null as "geofence centre unset"). Non-empty
      // strings that don't parse as numbers fall through to NaN
      // which the Zod schema on the server rejects with a clear
      // error message — caught here below.
      const latNum = lat.trim() === "" ? null : Number(lat.trim());
      const lngNum = lng.trim() === "" ? null : Number(lng.trim());

      const res = await fetch(apiUrl("/api/admin/persona/branch-settings"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          readiness_morning_time: morning,
          readiness_afternoon_time: afternoon,
          brand_color: color.trim() || null,
          latitude: latNum,
          longitude: lngNum,
          geofence_radius_meters: radius,
          geofence_enabled: geoOn,
          clock_qr_token: qrToken.trim() || null,
          clock_qr_enabled: qrOn,
          rotating_qr_enabled: rotOn,
          clock_selfie_enabled: selfieOn,
          require_service_charge: svcRequired,
          require_yesterday_closing: yClosingReq,
          require_morning_opening: mOpeningReq,
          require_today_closing: tClosingReq,
          require_daily_revenue: dailyRevReq,
          material_quota_enabled: matQuotaOn,
          material_budget_pct: Number(matPct) || 0,
          material_budget_pct2: matPct2.trim() === "" ? null : (Number(matPct2) || null),
          material_reserve_pct: Math.max(0, Number(matReserve) || 0),
          material_purchase_weekday: matWeekday,
          attendance_summary_times_json: summaryTimes.trim() ? JSON.stringify(
            summaryTimes.split(",").map((t) => t.trim()).filter((t) => /^\d{2}:\d{2}$/.test(t))
          ) : null,
          shift_notify_time: shiftNotify.trim() || null,
          pending_digest_time: pendingDigest.trim() || null,
          interview_address: ivAddress.trim() || null,
          interview_map_url: ivMapUrl.trim() || null
        })
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) {
        setMsg({
          kind: "err",
          text: j.error === "invalid_body"
            ? t("admin.persona.settings.invalidTime")
            : t("common.error")
        });
        return;
      }
      setMsg({ kind: "ok", text: t("admin.persona.settings.saved") });
      // Refresh server props so the form's "pristine" detection
      // resets to the new saved values immediately.
      router.refresh();
    } catch {
      setMsg({ kind: "err", text: t("common.error") });
    } finally {
      setBusy(false);
    }
  }

  function resetDefaults() {
    setMorning(DEFAULT_MORNING);
    setAfternoon(DEFAULT_AFTERNOON);
  }

  // Capture admin's current GPS coordinates and pre-fill the geofence
  // centre. Convenient for setting up a new branch — open the page
  // standing at the shop, tap once, done. Falls back to a helpful
  // message when the browser denies geolocation (insecure context,
  // user previously blocked permission, etc.).
  function captureGps() {
    setGeoStatus(t("admin.persona.settings.timeClock.geofence.locating"));
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGeoStatus(t("admin.persona.settings.timeClock.geofence.notSupported"));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        // 5 decimal places = ~1.1m precision at the equator. More
        // than we need for a 100m geofence; chosen for visual
        // consistency without dropping into scientific notation.
        const la = pos.coords.latitude.toFixed(5);
        const lo = pos.coords.longitude.toFixed(5);
        setLat(la);
        setLng(lo);
        setGeoStatus(
          t("admin.persona.settings.timeClock.geofence.locatedAccuracy", {
            accuracy: String(Math.round(pos.coords.accuracy))
          })
        );
      },
      (err) => {
        const codeMap: Record<number, string> = {
          1: "geofence.errPermission",
          2: "geofence.errUnavailable",
          3: "geofence.errTimeout"
        };
        const key = codeMap[err.code] || "geofence.errGeneric";
        setGeoStatus(t(`admin.persona.settings.timeClock.${key}`));
      },
      // High-accuracy = use GPS hardware when available. Slower
      // (~5-10s on first call) but worth it for a one-time setup
      // that pins where staff have to physically be.
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 }
    );
  }

  // Mint a fresh 16-char URL-safe random token for the clock-in QR
  // poster. Admin prints + posts at the shop; staff scans on
  // clock-in. Rotating regenerates the token, invalidating any
  // previously-printed posters.
  function generateQrToken() {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let out = "";
    const buf = new Uint8Array(16);
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      crypto.getRandomValues(buf);
    } else {
      // Should never hit in a browser, but a Math.random() fallback
      // keeps this function from crashing in an exotic environment.
      for (let i = 0; i < 16; i++) buf[i] = Math.floor(Math.random() * 256);
    }
    for (let i = 0; i < 16; i++) out += alphabet[buf[i] % alphabet.length];
    setQrToken(out);
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="card space-y-4">
        <div>
          <h2 className="font-bold text-slate-800 text-sm">
            {t("admin.persona.settings.readinessTimes.title")}
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            {t("admin.persona.settings.readinessTimes.help", { branch: branchName })}
          </p>
        </div>
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <label className="label">
              {t("admin.persona.settings.readinessTimes.morning")}
            </label>
            <input
              type="time"
              className="input"
              value={morning}
              onChange={(e) => setMorning(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="label">
              {t("admin.persona.settings.readinessTimes.afternoon")}
            </label>
            <input
              type="time"
              className="input"
              value={afternoon}
              onChange={(e) => setAfternoon(e.target.value)}
              required
            />
          </div>
        </div>
        <button
          type="button"
          onClick={resetDefaults}
          className="text-xs text-slate-500 hover:text-brand underline"
        >
          {t("admin.persona.settings.readinessTimes.reset", {
            morning: DEFAULT_MORNING,
            afternoon: DEFAULT_AFTERNOON
          })}
        </button>
      </div>

      {/* Brand colour — drives the LINE Flex header background on
          cards from this branch. Native <input type="color"> for
          the picker; we also accept hex in a sibling text input so
          admin can paste a brand-book value. Empty hex = use the
          system default (slate). */}
      <div className="card space-y-3">
        <div>
          <h2 className="font-bold text-slate-800 text-sm">
            {t("admin.persona.settings.brandColor.title")}
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            {t("admin.persona.settings.brandColor.help", { branch: branchName })}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <input
            type="color"
            className="w-14 h-10 border border-slate-300 rounded cursor-pointer"
            value={color || DEFAULT_BRAND_COLOR}
            onChange={(e) => setColor(e.target.value)}
          />
          <input
            type="text"
            className="input flex-1 text-sm"
            placeholder={DEFAULT_BRAND_COLOR}
            value={color}
            onChange={(e) => setColor(e.target.value)}
            maxLength={20}
          />
          <button
            type="button"
            onClick={() => setColor("")}
            className="text-xs text-slate-500 hover:text-brand underline whitespace-nowrap"
          >
            {t("admin.persona.settings.brandColor.useDefault")}
          </button>
        </div>
        {/* Live preview chip — mimics the Flex card header so admin
            sees what it'll look like before saving. */}
        <div
          className="rounded-lg p-3 text-white text-xs"
          style={{ backgroundColor: color || DEFAULT_BRAND_COLOR }}
        >
          <span className="opacity-70">NOKHOOK OS · PREVIEW</span>
          <div className="font-bold mt-1">{branchName}</div>
        </div>
      </div>

      {/* ── RECRUITA per-branch interview venue ──
          A candidate who applied to this branch interviews HERE, so the
          address + map link the LINE card shows are set per branch (owner
          2026-07-06). Supersedes the single global venue link. */}
      <div className="card space-y-3">
        <div>
          <h2 className="font-bold text-slate-800 text-sm">สถานที่นัดสัมภาษณ์ (RECRUITA)</h2>
          <p className="text-xs text-slate-500 mt-1">
            ผู้สมัครที่สมัครสาขา {branchName} จะเห็นที่อยู่ + ปุ่มนำทางนี้บนการ์ดนัดสัมภาษณ์ทาง LINE
          </p>
        </div>
        <div>
          <label className="label !text-xs">ที่อยู่/สถานที่</label>
          <input type="text" className="input text-sm" value={ivAddress}
            onChange={(e) => setIvAddress(e.target.value)} maxLength={500}
            placeholder={`เช่น ${branchName} ชั้น 2 / ห้องสัมภาษณ์`} />
        </div>
        <div>
          <label className="label !text-xs">ลิงก์แผนที่ (Google Maps)</label>
          <input type="url" inputMode="url" className="input text-sm" value={ivMapUrl}
            onChange={(e) => setIvMapUrl(e.target.value)} maxLength={1000}
            placeholder="https://maps.app.goo.gl/…" />
          <p className="text-[11px] text-slate-400 mt-1">เว้นว่าง = ไม่แสดงปุ่มนำทาง</p>
        </div>
      </div>

      {/* ── Time Clock anti-cheat (GPS geofence + QR code) ──
          Two independent gates that the staff clock-in API enforces
          before accepting a clock-in. Off by default so existing
          deployments keep working until admin opts in. */}
      <div className="card space-y-4">
        <div>
          <h2 className="font-bold text-slate-800 text-sm">
            {t("admin.persona.settings.timeClock.title")}
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            {t("admin.persona.settings.timeClock.help", { branch: branchName })}
          </p>
        </div>

        {/* ── GPS geofence ── */}
        <div className="space-y-2.5 border-l-2 border-slate-200 pl-3">
          <label className="flex items-center gap-2 cursor-pointer">
            <Switch
              checked={geoOn}
              onChange={setGeoOn}
              accent="emerald"
            />
            <span className="text-sm font-bold text-slate-800">
              {t("admin.persona.settings.timeClock.geofence.enableLabel")}
            </span>
          </label>
          <p className="text-[11px] text-slate-500">
            {t("admin.persona.settings.timeClock.geofence.help")}
          </p>
          <div className="grid sm:grid-cols-2 gap-2">
            <div>
              <label className="label text-[11px]">
                {t("admin.persona.settings.timeClock.geofence.latLabel")}
              </label>
              <input
                type="text"
                inputMode="decimal"
                className="input text-sm"
                placeholder="13.7563"
                value={lat}
                onChange={(e) => setLat(e.target.value)}
              />
            </div>
            <div>
              <label className="label text-[11px]">
                {t("admin.persona.settings.timeClock.geofence.lngLabel")}
              </label>
              <input
                type="text"
                inputMode="decimal"
                className="input text-sm"
                placeholder="100.5018"
                value={lng}
                onChange={(e) => setLng(e.target.value)}
              />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={captureGps}
              className="text-xs px-3 py-1.5 rounded border border-slate-300 hover:bg-slate-50 whitespace-nowrap"
            >
              {t("admin.persona.settings.timeClock.geofence.useCurrent")}
            </button>
            {geoStatus && (
              <span className="text-[11px] text-slate-500 truncate">{geoStatus}</span>
            )}
          </div>
          <div>
            <label className="label text-[11px]">
              {t("admin.persona.settings.timeClock.geofence.radiusLabel")}
            </label>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={10}
                max={5000}
                step={10}
                className="input w-32 text-sm"
                value={radius}
                onChange={(e) => setRadius(Number(e.target.value) || 0)}
              />
              <span className="text-xs text-slate-500">
                {t("admin.persona.settings.timeClock.geofence.radiusUnit")}
              </span>
            </div>
          </div>
        </div>

        {/* ── QR code ── */}
        <div className="space-y-2.5 border-l-2 border-slate-200 pl-3">
          <label className="flex items-center gap-2 cursor-pointer">
            <Switch
              checked={qrOn}
              onChange={setQrOn}
              accent="emerald"
            />
            <span className="text-sm font-bold text-slate-800">
              {t("admin.persona.settings.timeClock.qr.enableLabel")}
            </span>
          </label>
          <p className="text-[11px] text-slate-500">
            {t("admin.persona.settings.timeClock.qr.help")}
          </p>
          <div>
            <label className="label text-[11px]">
              {t("admin.persona.settings.timeClock.qr.tokenLabel")}
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                className="input flex-1 text-xs"
                placeholder={t("admin.persona.settings.timeClock.qr.tokenPlaceholder")}
                value={qrToken}
                onChange={(e) => setQrToken(e.target.value)}
                maxLength={64}
              />
              <button
                type="button"
                onClick={generateQrToken}
                className="text-xs px-3 py-1.5 rounded border border-slate-300 hover:bg-slate-50 whitespace-nowrap"
              >
                {t("admin.persona.settings.timeClock.qr.generate")}
              </button>
            </div>
            <p className="text-[10px] text-slate-400 mt-1">
              {t("admin.persona.settings.timeClock.qr.tokenHint")}
            </p>
          </div>
        </div>

        {/* ── QR หมุนรหัส (rotating, owner 2026-07-14) ── */}
        <div className="space-y-2.5 border-l-2 border-amber-300 pl-3">
          <label className="flex items-center gap-2 cursor-pointer">
            <Switch checked={rotOn} onChange={setRotOn} accent="emerald" />
            <span className="text-sm font-bold text-slate-800">
              QR หมุนรหัส (กันแชร์ / กันย้อนเวลา)
            </span>
          </label>
          <p className="text-[11px] text-slate-500">
            เปิดจอโชว์ QR ที่หน้าร้าน รหัสเปลี่ยนทุก 30 วินาที พนักงานสแกนตอนมาถึงเพื่อ
            ลงเวลา · เวลา = ตอนสแกน (ย้อนหลังไม่ได้) และ<b>บังคับเปิด GPS</b>ด้วย
          </p>
          {rotOn && (
            <a
              href="/staff/persona/clock-qr"
              target="_blank"
              rel="noopener"
              className="inline-block text-xs text-brand hover:underline font-medium"
            >
              เปิดจอ QR สำหรับตั้งที่ประตู (เปิดบนแท็บเล็ต/มือถือเก่า ค้างไว้)
            </a>
          )}
          {rotOn && !geoOn && (
            <p className="text-[11px] text-amber-700">
              ยังไม่ได้เปิด GPS geofence ด้านบน — ควรเปิด + ตั้งพิกัดร้าน เพื่อกันลงเวลา
              จากนอกร้าน
            </p>
          )}
        </div>

        {/* ── เซลฟี่ตอนลงเวลา (owner 2026-07-14) — own-device, ไม่ต้องมีอุปกรณ์กลาง ── */}
        <div className="space-y-2.5 border-l-2 border-emerald-300 pl-3">
          <label className="flex items-center gap-2 cursor-pointer">
            <Switch checked={selfieOn} onChange={setSelfieOn} accent="emerald" />
            <span className="text-sm font-bold text-slate-800">
              ถ่ายเซลฟี่ตอนลงเวลา (กันกดแทนกัน)
            </span>
          </label>
          <p className="text-[11px] text-slate-500">
            พนักงานถ่ายเซลฟี่ด้วยมือถือตัวเองตอนลงเวลา (<b>ไม่ต้องมีอุปกรณ์กลาง</b>) เก็บเป็น
            หลักฐานว่าใครลงเวลาจริง · พิสูจน์ครบ ใคร/ที่ไหน/เมื่อไร และ<b>บังคับเปิด GPS</b>ด้วย
          </p>
          <p className="text-[11px] text-slate-400">
            เป็นข้อมูลภาพใบหน้า (PDPA) · ระบบลบรูปอัตโนมัติหลัง 60 วัน · แจ้งพนักงานก่อนเปิดใช้
          </p>
          {selfieOn && !geoOn && (
            <p className="text-[11px] text-amber-700">
              ยังไม่ได้เปิด GPS geofence ด้านบน — ควรเปิด + ตั้งพิกัดร้าน (เซลฟี่กันกดแทน
              แต่ GPS กันลงจากนอกร้าน)
            </p>
          )}
        </div>
      </div>

      {/* ── Shift-close form configuration ────────────────────────
          Lightweight per-branch toggles for fields the shift_close
          staff form shows at the top (above the admin checklist).
          Currently just service-charge — closing-drawer was removed
          2026-05-23 because admin can express it as a checklist
          amount item. */}
      <div className="card space-y-3">
        <div>
          <h2 className="font-bold text-slate-800 text-sm">
            {t("admin.persona.settings.shiftClose.title")}
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            {t("admin.persona.settings.shiftClose.help", { branch: branchName })}
          </p>
        </div>
        <label className="flex items-center gap-2 cursor-pointer">
          <Switch
            checked={svcRequired}
            onChange={setSvcRequired}
            accent="emerald"
          />
          <span className="text-sm font-bold text-slate-800">
            {t("admin.persona.settings.shiftClose.svcRequiredLabel")}
          </span>
        </label>
        <p className="text-[11px] text-slate-500">
          {t("admin.persona.settings.shiftClose.svcRequiredHint")}
        </p>

        {/* ── Required financial-amount checklists (2026-05-25) ── */}
        <div className="border-t border-slate-200 pt-3 mt-2 space-y-2">
          <h3 className="text-sm font-bold text-slate-800">
            {t("admin.persona.settings.amounts.title")}
          </h3>
          <p className="text-[11px] text-slate-500">
            {t("admin.persona.settings.amounts.help")}
          </p>
          <label className="flex items-center gap-2 cursor-pointer">
            <Switch checked={yClosingReq} onChange={setYClosingReq} accent="emerald" />
            <span className="text-sm text-slate-700">
              {t("admin.persona.settings.amounts.yesterdayClosing")}
            </span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <Switch checked={mOpeningReq} onChange={setMOpeningReq} accent="emerald" />
            <span className="text-sm text-slate-700">
              {t("admin.persona.settings.amounts.morningOpening")}
            </span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <Switch checked={tClosingReq} onChange={setTClosingReq} accent="emerald" />
            <span className="text-sm text-slate-700">
              {t("admin.persona.settings.amounts.todayClosing")}
            </span>
          </label>
          {/* require_daily_revenue (2026-05-28) — feeds branch_daily_revenue
              + appears as a headline figure on the shift_close LINE Flex
              card alongside closing/SVC. Optional even when ON — staff
              can skip and admin backfills via /admin/ascenda/revenue. */}
          <label className="flex items-center gap-2 cursor-pointer">
            <Switch checked={dailyRevReq} onChange={setDailyRevReq} accent="emerald" />
            <span className="text-sm text-slate-700">
              ยอดขายวันนี้ (ASCENDA — บนรายงาน)
            </span>
          </label>

          {/* Material-purchase quota (owner 2026-06-21). When on, the
              shift-close report shows today's buying quota; the closer
              records how much was ordered and the card flags over-quota. */}
          <div className="pt-2 mt-1 border-t border-slate-100 space-y-3">
            <label className="flex items-center gap-2 cursor-pointer">
              <Switch checked={matQuotaOn} onChange={setMatQuotaOn} accent="emerald" />
              <span className="text-sm font-medium text-slate-700">
                โควตาสั่งซื้อวัตถุดิบ (แสดงในรายงานปิดกะ)
              </span>
            </label>
            {matQuotaOn && (
              <div className="pl-2 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="label !text-xs">ยอดขายเป้าหมาย/เดือน (X)</label>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[12px] text-slate-600">
                      ตั้งที่ ANALYTICA เท่านั้น (รายเดือนได้) —{" "}
                      <a href="/admin/reporta/settings" className="text-brand underline">ไปตั้งเป้า</a>
                      {materialTargetSales > 0 && <span className="block text-[11px] text-slate-400 mt-0.5">ค่าสำรองเดิม {materialTargetSales.toLocaleString("th-TH")} บาท ใช้เฉพาะเดือนที่ยังไม่ได้ตั้งเป้าใน ANALYTICA</span>}
                    </div>
                  </div>
                  <div>
                    <label className="label !text-xs">%ต้นทุนสินค้าเพดาน (Y)</label>
                    <input type="number" inputMode="decimal" min={0} max={100} className="input"
                      value={matPct} placeholder="เช่น 40"
                      onChange={(e) => setMatPct(e.target.value)} />
                  </div>
                </div>
                <div>
                  <label className="label !text-xs">%ต้นทุนสินค้าเป้าหมาย (แคบกว่า · ทางเลือก)</label>
                  <input type="number" inputMode="decimal" min={0} max={100} className="input sm:!w-1/2"
                    value={matPct2} placeholder="เช่น 35 (เว้นว่าง = ไม่ทำช่วง)"
                    onChange={(e) => setMatPct2(e.target.value)} />
                  <p className="text-[11px] text-slate-400 mt-1">ใส่ค่าที่แคบกว่าเพดาน แล้วโควตาจะแสดงเป็นช่วง + บอกยอดขายที่ต้องได้/วัน</p>
                </div>
                <div>
                  <label className="label !text-xs">เงินสำรอง (% ของยอดคาดการณ์)</label>
                  <input type="number" inputMode="decimal" min={0} max={100} className="input sm:!w-1/2"
                    value={matReserve} placeholder="เช่น 5 (เว้นว่าง = ไม่มีเงินสำรอง)"
                    onChange={(e) => setMatReserve(e.target.value)} />
                  <p className="text-[11px] text-slate-400 mt-1">โควตาเดือน = ยอดคาดการณ์ × (%ต้นทุนสินค้าเพดาน + เงินสำรอง%) เช่น 300,000 × (40% + 5%) = 135,000</p>
                </div>
                <div>
                  <label className="label !text-xs">วันที่สั่งซื้อได้ (สัปดาห์ละครั้ง)</label>
                  <select className="input !w-auto" value={matWeekday}
                    onChange={(e) => setMatWeekday(Number(e.target.value))}>
                    {["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"].map((d, i) => (
                      <option key={i} value={i}>{d}</option>
                    ))}
                  </select>
                </div>
                <p className="text-[11px] text-slate-500">
                  งบวัตถุดิบทั้งเดือน = ยอดขายฐาน × Y% โดยยอดขายฐานคือค่าที่ต่ำกว่าระหว่าง “เป้าของเดือนนั้นใน ANALYTICA” กับ “ยอดขายสะสม + ยอดคาดการณ์ของวันที่เหลือ” ·
                  โควตา = งบที่เหลือ × (ยอดคาดการณ์ของช่วงที่ครอบคลุม ÷ ยอดคาดการณ์ของวันที่เหลือทั้งเดือน) · วัน{["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"][matWeekday]}ซื้อครอบคลุม 7 วันถัดไป วันอื่นซื้อเสริมสำหรับพรุ่งนี้
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Daily attendance summary (TC-6) ──
          One-shot roll-call sent to the executive group at the time
          configured below, splitting today's roster into 4 buckets
          (on time / late / on approved leave / absent). Empty time
          input = feature disabled for this branch. Suggested value
          is the branch's typical shift start + 1 hour. */}
      <div className="card space-y-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="font-bold text-slate-800 text-sm">สรุปการเข้างาน</h2>
            <HrGroupChip name={hrGroupName} />
          </div>
          <p className="text-xs text-slate-500 mt-1">
            ระบบส่งสรุปการเข้างาน 4 ประเภท (ตรงเวลา / สาย / ลา / ขาด) ไปกลุ่ม HR
            ตามเวลาที่ตั้งไว้ — ตั้งค่าได้<b>มากกว่า 1 รอบ</b>ต่อวัน (คั่นด้วยเครื่องหมาย ,)
            เช่น <code className="bg-slate-100 px-1 rounded text-[11px]">08:30, 17:00</code>
          </p>
        </div>
        <div>
          <label className="label text-[11px]">เวลาส่งสรุป (HH:MM) — ใส่ได้หลายรอบ คั่นด้วย ,</label>
          <div className="flex items-center gap-2">
            <input
              type="text"
              className="input flex-1 text-sm"
              value={summaryTimes}
              onChange={(e) => setSummaryTimes(e.target.value)}
              placeholder="เช่น 08:30, 17:00"
            />
            {summaryTimes && (
              <button
                type="button"
                onClick={() => setSummaryTimes("")}
                className="text-xs text-slate-500 hover:text-brand underline whitespace-nowrap"
              >
                ปิด
              </button>
            )}
          </div>
          <p className="text-[10px] text-slate-400 mt-1">
            {summaryTimes.trim()
              ? `เปิดอยู่ — ส่งกลุ่ม HR ตอน: ${summaryTimes}`
              : "ปิดอยู่ — ใส่เวลาเพื่อเปิดการส่งสรุปอัตโนมัติ"}
          </p>
        </div>
      </div>

      <div className="card space-y-3">
        <div>
          <h2 className="font-bold text-slate-800 text-sm">
            แจ้งเตือนเวรงาน (ไลน์ส่วนตัวพนักงาน)
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            ทุกเช้าระบบจะส่งข้อความเข้าไลน์ส่วนตัวของพนักงานที่มีเวรในวันนั้น
            (เวลากะ + ตำแหน่ง) สำหรับสาขา {branchName} — ต้องเชื่อมต่อ LINE ของ
            พนักงานไว้ในข้อมูลพนักงานก่อน
          </p>
        </div>
        <div>
          <label className="label text-[11px]">เวลาส่งอัตโนมัติ (ทุกวัน)</label>
          <div className="flex items-center gap-2">
            <input
              type="time"
              className="input w-36 text-sm"
              value={shiftNotify}
              onChange={(e) => setShiftNotify(e.target.value)}
            />
            {shiftNotify && (
              <button
                type="button"
                onClick={() => setShiftNotify("")}
                className="text-xs text-slate-500 hover:text-brand underline whitespace-nowrap"
              >
                ปิดการส่งอัตโนมัติ
              </button>
            )}
          </div>
          <p className="text-[10px] text-slate-400 mt-1">
            {shiftNotify
              ? `เปิดอยู่ — ส่งทุกวันเวลา ${shiftNotify} น. (กดส่งเองได้ที่หน้าตารางมอบหมายงาน)`
              : "ปิดการส่งอัตโนมัติ — ยังกดส่งเองได้ที่หน้าตารางมอบหมายงาน"}
          </p>
        </div>
      </div>

      {/* Daily pending-requests digest (owner 2026-06-05). Sends one
          card to the executive/HR LINE group summarising staff
          requests still waiting on someone — shift-change requests +
          pending leave — so nothing falls through the cracks. */}
      <div className="card space-y-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="font-bold text-slate-800 text-sm">สรุปคำขอค้างประจำวัน</h2>
            <HrGroupChip name={hrGroupName} />
          </div>
          <p className="text-xs text-slate-500 mt-1">
            ทุกวันระบบจะสรุปคำขอของพนักงานที่ยังรอดำเนินการ — คำขอเปลี่ยนเวลางาน
            และคำขอลางานที่รออนุมัติ — ส่งเข้ากลุ่มไลน์ผู้บริหาร / HR
            สำหรับสาขา {branchName} เพื่อไม่ให้มีคำขอตกหล่น
          </p>
        </div>
        <div>
          <label className="label text-[11px]">เวลาส่งสรุป (ทุกวัน)</label>
          <div className="flex items-center gap-2">
            <input
              type="time"
              className="input w-36 text-sm"
              value={pendingDigest}
              onChange={(e) => setPendingDigest(e.target.value)}
            />
            {pendingDigest && (
              <button
                type="button"
                onClick={() => setPendingDigest("")}
                className="text-xs text-slate-500 hover:text-brand underline whitespace-nowrap"
              >
                ปิดการส่งสรุป
              </button>
            )}
          </div>
          <p className="text-[10px] text-slate-400 mt-1">
            {pendingDigest
              ? `เปิดอยู่ — ส่งทุกวันเวลา ${pendingDigest} น. (ส่งเฉพาะวันที่มีคำขอค้าง)`
              : "ปิดอยู่ — ตั้งเวลาเพื่อให้ระบบสรุปคำขอค้างส่งเข้ากลุ่มผู้บริหารทุกวัน"}
          </p>
        </div>
      </div>

      {msg && (
        <div className={`text-sm text-center ${
          msg.kind === "ok" ? "text-emerald-700" : "text-rose-600"
        }`}>
          {msg.kind === "ok" ? "✓ " : "✗ "}
          {msg.text}
        </div>
      )}

      <button
        type="submit"
        disabled={busy || pristine}
        className="btn-primary w-full text-base py-3.5"
      >
        {busy
          ? t("common.submitting")
          : pristine
            ? t("admin.persona.settings.pristine")
            : t("common.save")}
      </button>
    </form>
  );
}
