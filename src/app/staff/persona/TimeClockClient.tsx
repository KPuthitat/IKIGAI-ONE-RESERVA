"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import Mascot from "@/app/components/Mascot";
import { humanizeApiError } from "@/lib/error-messages";
import { useLang } from "@/lib/LangProvider";
import { bkkHHMM, bkkDateIso, snapTo15 } from "@/lib/time";

type TimeEntry = { id: number; type: "in" | "out"; ts: string; branch?: string | null };

// A branch the staff can transfer to mid-day ("ย้ายสาขาระหว่างวัน", owner
// 2026-08-02). Carries the anti-cheat config so the confirm screen can run the
// destination's geofence/QR/selfie gates before the PIN.
export type TransferTarget = {
  id: number;
  name: string;
  geofenceEnabled: boolean;
  geofenceLat: number | null;
  geofenceLng: number | null;
  geofenceRadiusMeters: number;
  qrEnabled: boolean;
  selfieEnabled: boolean;
};

// Great-circle distance in metres (client-side geofence hint only; the server
// re-checks on submit). Module-level so both the clock flow and the transfer
// modal share one implementation.
function haversineMetersClient(
  lat1: number, lng1: number, lat2: number, lng2: number
): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

type Phase = "idle" | "pin" | "saving" | "replace" | "success" | "error" | "ot_ask" | "ot_confirm" | "ot_done" | "owl" | "swap" | "coupon" | "food_warn" | "break_skip_info" | "blocked";

// Meal-coupon pop-up payload from the clock route (owner 2026-07-12).
type CouponInfo = { food: boolean; drink: boolean; redeemBefore: string };

type OwlPrompt = { kind: "missing_in" | "missing_out"; work_date: string };

type SwapCandidate = { user_id: number; name: string; sched_in: string; sched_out: string };
type SwapPrompt = {
  kind: "late_or_swap" | "early_or_swap";
  sched_start: string;
  actual: string;
  work_date: string;
  candidates: SwapCandidate[];
};

type ReplaceState = {
  pin: string;
  action: "in" | "out";
  existingTs: string;
  proposedTs: string;
};

const FIVE_MIN_MS = 5 * 60 * 1000;

// Format timestamp → "HH:MM" Bangkok local. Delegates to the suffix-safe
// helper (owner 2026-06-13) so a ts stored WITHOUT a "Z"/offset (e.g. a
// bare datetime('now') / CURRENT_TIMESTAMP from a non-clock-route insert)
// is still parsed as UTC instead of device-local — the old ad-hoc
// `new Date(ts)+7h` double-shifted those, throwing the date off by a day.
function bkkTime(ts: string): string {
  return bkkHHMM(ts);
}

// Downscale a captured selfie to a small JPEG data-URL so the clock POST stays
// light on the small VPS (owner 2026-07-14). Mirrors the recruita apply
// downscaler; falls back to the raw file (as a data-URL) if canvas fails.
async function selfieToDataUrl(file: File, maxDim = 640, quality = 0.7): Promise<string> {
  const readAsDataUrl = (f: Blob) =>
    new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(f);
    });
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return readAsDataUrl(file);
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", quality)
    );
    return blob ? readAsDataUrl(blob) : readAsDataUrl(file);
  } catch {
    return readAsDataUrl(file);
  }
}

export default function TimeClockClient({
  userName,
  hasPin,
  firstInTs,
  firstOutTs,
  entries,
  branchName,
  geofenceEnabled,
  geofenceLat,
  geofenceLng,
  geofenceRadiusMeters,
  qrEnabled,
  selfieEnabled,
  isPartTime,
  scheduledEnd,
  todayBkk,
  hasShiftToday,
  nickname,
  transferTargets,
  holidayOtStatus
}: {
  userName: string;
  hasPin: boolean;
  firstInTs: string | null;
  firstOutTs: string | null;
  entries: TimeEntry[];
  /** Active-branch name shown in the on-site / off-site banners. */
  branchName: string | null;
  /** Whether the branch admin has enabled GPS anti-cheat. When true
   *  the client requests navigator.geolocation before submission and
   *  the server rejects clock-ins without a fix. */
  geofenceEnabled: boolean;
  /** Branch's configured geofence centre + radius. Used CLIENT-side
   *  to verify the captured GPS fix is actually inside the fence
   *  before showing the green "อยู่ในพื้นที่บริษัท" chip. Previously
   *  the chip turned green as soon as ANY fix was captured, which
   *  was misleading — the server-side fence check only runs on
   *  submit, so users saw "in zone" then got rejected with "out of
   *  zone" after typing their PIN. With the centre+radius mirrored
   *  here we can give honest feedback before they touch the keypad.
   *  Nulls = admin hasn't configured the fence yet → we fall back to
   *  "captured" without claiming in/out (server still enforces). */
  geofenceLat: number | null;
  geofenceLng: number | null;
  geofenceRadiusMeters: number;
  /** Whether the branch admin has enabled QR anti-cheat. When true
   *  the client shows a camera scanner that must produce a token
   *  matching the branch's clock_qr_token before submission. */
  qrEnabled: boolean;
  selfieEnabled: boolean;
  isPartTime: boolean;
  scheduledEnd: string | null;
  todayBkk: string;
  hasShiftToday: boolean;
  nickname: string;
  transferTargets: TransferTarget[];
  /** Holiday/day-off OT request state for today: "none" = can offer to request;
   *  "pending" = filed, awaiting approval; "approved" = approved. Non-"none"
   *  lets the staff clock in even without a rostered shift (owner 2026-08-03). */
  holidayOtStatus: "none" | "pending" | "approved";
}) {
  const router = useRouter();
  const { t, formatDateLong } = useLang();
  const [now, setNow] = useState(new Date());
  const [showTransfer, setShowTransfer] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const bkk = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  const timeStr = bkk.toISOString().slice(11, 19);
  // Pass the Bangkok DATE STRING (not the +7-shifted Date) so the day isn't
  // double-shifted into tomorrow on a UTC+7 device in the evening (owner
  // 2026-06-13 — header showed "อาทิตย์ 14" on Sat 13). formatDateLong parses
  // a YYYY-MM-DD as a plain local date → correct weekday regardless of TZ.
  const dateStr = formatDateLong(bkkDateIso(now.toISOString()));

  if (!hasPin) {
    return <PinSetup onDone={() => router.refresh()} />;
  }

  // ── คำนวณ nextAction + correction window ทุกวินาที (re-render เพราะ now เปลี่ยน)
  const nowMs = now.getTime();
  const inAge = firstInTs ? nowMs - new Date(firstInTs).getTime() : Infinity;
  const outAge = firstOutTs ? nowMs - new Date(firstOutTs).getTime() : Infinity;

  let nextAction: "in" | "out" | "done";
  let inCorrectable = false;
  let outCorrectable = false;

  if (!firstInTs) {
    nextAction = "in";
  } else if (!firstOutTs) {
    if (inAge < FIVE_MIN_MS) {
      nextAction = "in";
      inCorrectable = true;
    } else {
      nextAction = "out";
    }
  } else {
    if (outAge < FIVE_MIN_MS) {
      nextAction = "out";
      outCorrectable = true;
    } else {
      nextAction = "done";
    }
  }

  // Split เข้า/ออก buttons (owner 2026-06-09): เข้างาน is available when a
  // clock-in is still expected (or within the 5-min in-correction window);
  // ออกงาน only once a clock-in exists and the day isn't finished. The
  // server enforces the same rule (no clock-out without a clock-in).
  // Normally เข้างาน needs a rostered work shift; a non-rejected holiday-OT
  // request (called in on a day off) also unlocks it (owner 2026-08-03).
  const canIn = (hasShiftToday || holidayOtStatus !== "none") && nextAction === "in";
  const canOut = !!firstInTs && nextAction !== "done";

  // Cert prompt for a MISSING clock-in shows ONLY from 30 min before the
  // shift end onward (owner 2026-06-14). A normal/late staff mid-shift just
  // clocks in — no prompt. Near clock-out time, if they still have no
  // clock-in, they clearly worked but forgot to punch in (so ออกงาน is
  // disabled) → show the cert prompt. No shift / no scheduled end → never.
  const nowMinBkk = (() => {
    const [h, m] = timeStr.split(":").map(Number);
    return h * 60 + m;
  })();
  const endMinBkk = scheduledEnd
    ? (() => { const [h, m] = scheduledEnd.split(":").map(Number); return h * 60 + m; })()
    : null;
  const showCertPrompt =
    !firstInTs && hasShiftToday && endMinBkk != null && nowMinBkk >= endMinBkk - 30;

  const statusBadge: "in" | "out" | "done" =
    nextAction === "done"
      ? "done"
      : firstInTs && !firstOutTs
        ? "out"  // working now (ระหว่าง in กับ out)
        : "in";  // ยังไม่ทำงาน

  // กลุ่ม entries ตาม day สำหรับประวัติ — bkkDateIso is suffix-safe so a
  // ts without a "Z" doesn't get double-shifted into the wrong day.
  const byDay: Record<string, TimeEntry[]> = {};
  for (const e of entries) {
    const d = bkkDateIso(e.ts);
    (byDay[d] ||= []).push(e);
  }
  const days = Object.keys(byDay).sort().reverse();

  return (
    <div className="space-y-4">
      <div className="card text-center">
        <div className="text-sm text-slate-500">{dateStr}</div>
        <div className="text-5xl font-bold tracking-wider text-slate-800 mt-2 tabular-nums">
          {timeStr}
        </div>
        <div className="mt-4">
          <StatusBadge state={statusBadge} />
        </div>
        <p className="text-xs text-slate-400 mt-2">{userName}</p>

        <div className="mt-5">
          {nextAction === "done" ? (
            <div className="bg-slate-50 border border-slate-200 rounded-2xl py-6 px-4">
              <div className="text-3xl mb-2">✓</div>
              <div className="text-sm text-slate-600 whitespace-pre-line">
                {t("staff.persona.alreadyDoneToday")}
              </div>
            </div>
          ) : (
            <ClockAction
              key={`${nextAction}-${firstInTs ?? ""}-${firstOutTs ?? ""}`}
              action={nextAction}
              canIn={canIn}
              canOut={canOut}
              hasClockIn={!!firstInTs}
              hasShiftToday={hasShiftToday}
              holidayOtStatus={holidayOtStatus}
              nickname={nickname}
              showCertPrompt={showCertPrompt}
              correctable={nextAction === "in" ? inCorrectable : outCorrectable}
              onSuccess={() => router.refresh()}
              branchName={branchName}
              geofenceEnabled={geofenceEnabled}
              geofenceLat={geofenceLat}
              geofenceLng={geofenceLng}
              geofenceRadiusMeters={geofenceRadiusMeters}
              qrEnabled={qrEnabled}
              selfieEnabled={selfieEnabled}
              isPartTime={isPartTime}
              scheduledEnd={scheduledEnd}
              todayBkk={todayBkk}
            />
          )}
        </div>
      </div>

      {/* ย้ายสาขาระหว่างวัน (owner 2026-08-02) — only while a shift is open (clocked
          in, not yet out) and there is another open branch to move to. */}
      {!!firstInTs && !firstOutTs && transferTargets.length > 0 && (
        <button
          onClick={() => setShowTransfer(true)}
          className="w-full card flex items-center justify-center gap-2 py-4 text-sm font-bold text-sky-700 hover:bg-sky-50 transition active:scale-[.99]"
        >
          {t("staff.persona.transfer.button")}
        </button>
      )}
      {showTransfer && (
        <BranchTransferModal
          targets={transferTargets}
          onClose={() => setShowTransfer(false)}
          onSuccess={() => { setShowTransfer(false); router.refresh(); }}
        />
      )}

      <div className="card">
        <h2 className="font-semibold mb-3">{t("staff.persona.history7")}</h2>
        {days.length === 0 ? (
          <div className="text-slate-500 text-sm text-center py-4">{t("staff.persona.noHistory")}</div>
        ) : (
          <div className="space-y-3">
            {days.map((d) => {
              const dayEntries = byDay[d];
              const totalMins = computeTotalMinutes(dayEntries);
              // Branch this day was worked at — tagged only when it differs from
              // the home/active branch, so a "ไปช่วยอีกสาขา" day stands out.
              const dayBranch = dayEntries.find((e) => e.branch)?.branch ?? null;
              const crossBranch = !!dayBranch && !!branchName && dayBranch !== branchName;
              return (
                <div key={d} className="border-b border-slate-100 pb-2 last:border-b-0">
                  <div className="flex justify-between items-center text-sm">
                    <span className="font-medium">
                      {formatDateLong(d)}
                      {crossBranch && (
                        <span className="pill pill-sky ml-1.5 align-middle">
                          {dayBranch}
                        </span>
                      )}
                    </span>
                    <span className="text-slate-500 text-xs">
                      {totalMins > 0
                        ? t("staff.persona.totalHM", { h: Math.floor(totalMins / 60), m: totalMins % 60 })
                        : ""}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 mt-1">
                    {dayEntries.slice().sort((a, b) => a.ts.localeCompare(b.ts)).map((e) => (
                      <span
                        key={e.id}
                        className={`pill ${e.type === "in" ? "pill-emerald" : "pill-amber"}`}
                      >
                        {e.type === "in" ? t("staff.persona.entry.in") : t("staff.persona.entry.out")}{" "}
                        {bkkTime(e.ts)}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function StatusBadge({ state }: { state: "in" | "out" | "done" }) {
  const { t } = useLang();
  if (state === "in") {
    return (
      <span className="inline-block px-3 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-600">
        {t("staff.persona.notWorking")}
      </span>
    );
  }
  if (state === "out") {
    return (
      <span className="inline-block px-3 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-700">
        {t("staff.persona.workingNow")}
      </span>
    );
  }
  return (
    <span className="inline-block px-3 py-1 rounded-full text-xs font-bold bg-slate-200 text-slate-500">
      {t("staff.persona.todayDone")}
    </span>
  );
}

// ── Clock action ─────────────────────────────────────────────────────
function ClockAction({
  action,
  canIn,
  canOut,
  hasClockIn,
  showCertPrompt,
  correctable,
  onSuccess,
  branchName,
  geofenceEnabled,
  geofenceLat,
  geofenceLng,
  geofenceRadiusMeters,
  qrEnabled,
  selfieEnabled,
  isPartTime,
  scheduledEnd,
  todayBkk,
  hasShiftToday,
  holidayOtStatus,
  nickname
}: {
  action: "in" | "out";
  canIn: boolean;
  canOut: boolean;
  hasClockIn: boolean;
  showCertPrompt: boolean;
  correctable: boolean;
  onSuccess: () => void;
  branchName: string | null;
  geofenceEnabled: boolean;
  geofenceLat: number | null;
  geofenceLng: number | null;
  geofenceRadiusMeters: number;
  qrEnabled: boolean;
  selfieEnabled: boolean;
  isPartTime: boolean;
  scheduledEnd: string | null;
  todayBkk: string;
  hasShiftToday: boolean;
  holidayOtStatus: "none" | "pending" | "approved";
  nickname: string;
}) {
  const { t } = useLang();
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("idle");
  const [pin, setPin] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [actualAction, setActualAction] = useState<"in" | "out">(action);
  // Which button the user pressed (split เข้า/ออก) — sent to the server as
  // `intent` and used for the PIN-screen copy.
  const [chosenIntent, setChosenIntent] = useState<"in" | "out">(action);
  const [replaceState, setReplaceState] = useState<ReplaceState | null>(null);
  const [owlPrompt, setOwlPrompt] = useState<OwlPrompt | null>(null);
  // Meal-coupon pop-up shown after an eligible lunch clock-in (owner 2026-07-12).
  const [couponInfo, setCouponInfo] = useState<CouponInfo | null>(null);
  // Food-credit early-leave warning (owner 2026-07-30) — shown on a clock-out
  // that leaves the ≥8h shift early after redeeming the free lunch.
  const [foodWarn, setFoodWarn] = useState<{ credit: number; workedMinutes: number; workDate: string } | null>(null);
  const [breakSkipInfo, setBreakSkipInfo] = useState<{ breakLabel: string | null } | null>(null);
  // Forgotten clock-out gate: explain WHY clock-in is blocked and what to do, before sending the
  // person to the certification / warning-letter page (owner 2026-12-04).
  const [clockBlock, setClockBlock] = useState<{ workDate: string; href: string; needsCert: boolean; lateInEnd?: string } | null>(null);
  const [foodWarnBusy, setFoodWarnBusy] = useState(false);
  const [foodWarnRequested, setFoodWarnRequested] = useState(false);
  // Shift-swap / late-early prompt (owner 2026-06-08).
  const [swapPrompt, setSwapPrompt] = useState<SwapPrompt | null>(null);
  const [swapStep, setSwapStep] = useState<"ask" | "pickFriend">("ask");
  const [swapFriend, setSwapFriend] = useState<number | "">("");
  const [swapBusy, setSwapBusy] = useState(false);
  const [swapErr, setSwapErr] = useState<string | null>(null);

  // OT prompt (anyone clocking out after their scheduled end — PT or FT).
  const [otStep, setOtStep] = useState<"ask" | "enter">("ask");
  const [otUntil, setOtUntil] = useState("");
  const [otClockOut, setOtClockOut] = useState("");   // the actual clock-out time (HH:MM, BKK)
  const [otWorkedMin, setOtWorkedMin] = useState<number | null>(null); // actual worked minutes today
  const [otBusy, setOtBusy] = useState(false);
  const [otErr, setOtErr] = useState<string | null>(null);
  const [otCovered, setOtCovered] = useState<string | null>(null);   // the request that already covers today (its end time) → ask "did you work overtime?"
  const [otReason, setOtReason] = useState("");   // why the person worked late without being on the list (owner 2026-12-13)

  function finishOt() {
    setPhase("success");
    setTimeout(onSuccess, 1500);
  }
  async function answerOt(worked: boolean) {
    setOtBusy(true); setOtErr(null);
    try {
      const res = await fetch(apiUrl("/api/persona/ot-requests/confirm"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ work_date: todayBkk, worked }) });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j?.ok) finishOt(); else setOtErr(humanizeApiError(j, t("common.error")));
    } catch { setOtErr(t("common.error")); } finally { setOtBusy(false); }
  }
  async function submitOt() {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(otUntil)) {
      setOtErr(t("staff.persona.ot.needTime"));
      return;
    }
    if (otReason.trim().length < 5) {
      setOtErr("กรุณาระบุเหตุผลที่ต้องทำงานล่วงเวลา (อย่างน้อย 5 ตัวอักษร)");
      return;
    }
    const until = snapTo15(otUntil, "nearest");   // enforce the 15-min grid
    setOtBusy(true);
    setOtErr(null);
    try {
      const res = await fetch(apiUrl("/api/persona/ot-requests"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ work_date: todayBkk, requested_until: until, reason: otReason.trim() })
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j?.ok) setPhase("ot_done");
      else setOtErr(humanizeApiError(j, t("common.error")));
    } catch {
      setOtErr(t("common.error"));
    } finally {
      setOtBusy(false);
    }
  }

  // Resolve a schedule-deviation prompt: record late / early / swap.
  async function submitResolve(resolution: "late" | "early" | "swap", friendId?: number) {
    if (!swapPrompt) return;
    setSwapBusy(true);
    setSwapErr(null);
    try {
      const res = await fetch(apiUrl("/api/persona/attendance-resolve"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          work_date: swapPrompt.work_date,
          resolution,
          ...(friendId ? { friend_user_id: friendId } : {})
        })
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j?.ok) {
        setSwapErr(
          j?.error === "friend_no_shift" ? "เพื่อนคนนี้ไม่มีกะในวันนี้"
          : j?.error === "friend_required" ? "กรุณาเลือกเพื่อน"
          : t("common.error")
        );
        return;
      }
      setPhase("success");
      setTimeout(onSuccess, 1500);
    } catch {
      setSwapErr(t("common.error"));
    } finally {
      setSwapBusy(false);
    }
  }

  // GPS state (captured on-demand when geofenceEnabled). Stored as
  // numbers + accuracy so the API can widen the allowed radius by
  // the GPS uncertainty (avoids false rejects from a noisy reading).
  const [gpsCoords, setGpsCoords] = useState<{
    lat: number;
    lng: number;
    accuracy: number;
  } | null>(null);
  const [gpsStatus, setGpsStatus] = useState<string | null>(null);

  // QR token captured from the in-shop poster (when qrEnabled).
  const [qrToken, setQrToken] = useState<string | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);

  // Selfie captured from the front camera (when selfieEnabled). Stored as a
  // downscaled JPEG data-URL that we attach to the clock POST.
  const [selfie, setSelfie] = useState<string | null>(null);
  const [selfieBusy, setSelfieBusy] = useState(false);

  // Sub-phase tracking inside the "pin" stage — we surface a single
  // ClockAction component that walks the user through GPS → QR →
  // PIN in order, depending on which gates are enabled.
  const [showQrScanner, setShowQrScanner] = useState(false);

  // Whether each gate has been satisfied (or is irrelevant). Note
  // gpsReady here is just "did we get a position fix"; the actual
  // in-fence check happens in inZone (below) and is folded into
  // gatesReady further down so the keypad refuses input when we
  // KNOW the user will be rejected.
  const gpsReady = !geofenceEnabled || gpsCoords != null;
  const qrReady = !qrEnabled || qrToken != null;
  const selfieReady = !selfieEnabled || selfie != null;

  // ── Client-side geofence check (haversine) ────────────────────────
  // Run on every captured fix so the chip shows in/out of zone
  // BEFORE the user types their PIN. Same formula as the server's
  // /api/persona/clock route — we mirror the calculation here so
  // the answers line up. Returns:
  //   true  — fix is inside (or fence not configured / disabled)
  //   false — fix is outside the configured fence
  //
  // We widen the effective radius by the GPS accuracy reading
  // (same widening the server applies) so a noisy 30m-accuracy
  // fix at the edge of a 100m fence still reads "in zone" instead
  // of flickering. Without this widening the chip can flip back
  // and forth on every refresh as the accuracy varies.
  function haversineMeters(
    lat1: number, lng1: number, lat2: number, lng2: number
  ): number {
    const R = 6371000;
    const toRad = (d: number) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2
      + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  // null = "we don't know yet" (no GPS fix or fence misconfigured) —
  // chip shows pending/amber. true/false = definitive in/out → chip
  // shows green/red.
  const inZone: boolean | null =
    !geofenceEnabled                ? true   // gate off entirely
    : !gpsCoords                    ? null   // no fix yet
    : geofenceLat == null || geofenceLng == null
                                    ? null   // admin hasn't set centre
    : haversineMeters(gpsCoords.lat, gpsCoords.lng, geofenceLat, geofenceLng)
        <= geofenceRadiusMeters + gpsCoords.accuracy;

  // Geofence chip should show red when EITHER:
  //   - we computed locally that the user is outside the fence, OR
  //   - the server already rejected a submit with out_of_geofence
  // The second case used to be the only signal — but it only fired
  // AFTER the user wasted a PIN entry. Adding the first lets us warn
  // before they touch the keypad.
  const geofenceErrorActive =
    inZone === false
    || (!!errorMsg && errorMsg === t("staff.persona.gps.outOfRange"));

  // Gates are ready when every enabled gate is satisfied. For the
  // geofence we require BOTH a captured fix AND a local in-zone
  // verdict — refusing keypad input until we're confident the
  // server will accept saves the user from tapping their PIN just
  // to be told they're in the wrong place.
  const geofenceSatisfied = !geofenceEnabled || inZone === true;
  const gatesReady = geofenceSatisfied && qrReady && selfieReady;

  // Kick off GPS capture as soon as the user opens the clock-in flow.
  // Phones can take 5-10s to acquire a fresh fix outdoors / indoors;
  // by starting in parallel with PIN entry the wait is often
  // invisible. Runs only when geofenceEnabled and we haven't captured
  // yet (or had an error).
  function captureGps() {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGpsStatus(t("staff.persona.gps.notSupported"));
      return;
    }
    setGpsStatus(t("staff.persona.gps.locating"));
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsCoords({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy
        });
        // No accuracy-meters string here — the chip's ✓ icon and the
        // simplified "อยู่ในพื้นที่บริษัท" label carry the signal
        // already. Keeping setGpsStatus null avoids the redundant
        // line of text right next to the chip on the same screen.
        setGpsStatus(null);
        // Clear any lingering geofence error so the chip flips from
        // red to green cleanly once the user moves into range and
        // taps retry. Other error kinds (wrong_pin, rate_limited)
        // we leave alone — they're not GPS-related.
        setErrorMsg((prev) =>
          prev === t("staff.persona.gps.outOfRange") ? null : prev
        );
      },
      (err) => {
        const map: Record<number, string> = {
          1: "staff.persona.gps.errPermission",
          2: "staff.persona.gps.errUnavailable",
          3: "staff.persona.gps.errTimeout"
        };
        setGpsStatus(t(map[err.code] || "staff.persona.gps.errGeneric"));
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 }
    );
  }

  // When the user taps Clock In / Out, kick off the parallel
  // captures so by the time they finish the PIN keypad the gates
  // are usually green.
  function onTapClockButton(intent: "in" | "out") {
    setChosenIntent(intent);
    setPhase("pin");
    if (geofenceEnabled && !gpsCoords) captureGps();
  }

  async function callApi(currentPin: string, replaceTs?: boolean) {
    // Gate check just before submit — surfacing the unmet gate
    // inline keeps the PIN screen "almost ready" instead of failing
    // silently at the server.
    if (geofenceEnabled && !gpsCoords) {
      setErrorMsg(t("staff.persona.gps.required"));
      setPhase("pin");
      setPin("");
      return;
    }
    if (qrEnabled && !qrToken) {
      setErrorMsg(t("staff.persona.qr.required"));
      setPhase("pin");
      setPin("");
      return;
    }
    if (selfieEnabled && !selfie) {
      setErrorMsg("กรุณาถ่ายเซลฟี่ก่อนลงเวลา");
      setPhase("pin");
      setPin("");
      return;
    }

    setPhase("saving");
    setErrorMsg(null);
    try {
      const body: Record<string, unknown> = { pin: currentPin, intent: chosenIntent };
      if (replaceTs !== undefined) body.replaceTs = replaceTs;
      if (gpsCoords) {
        body.lat = gpsCoords.lat;
        body.lng = gpsCoords.lng;
        body.gpsAccuracy = gpsCoords.accuracy;
      }
      if (qrToken) body.qrToken = qrToken;
      if (selfie) body.selfie = selfie;
      const res = await fetch(apiUrl("/api/persona/clock"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        if (data.error === "wrong_pin") setErrorMsg(t("staff.persona.pinWrong"));
        else if (data.error === "rate_limited") setErrorMsg(t("staff.persona.tooManyAttempts", { n: data.retryAfterSec ?? 60 }));
        else if (data.error === "already_done_today") setErrorMsg(t("staff.persona.alreadyDoneToday"));
        else if (data.error === "no_clock_in_today") setErrorMsg("ยังไม่ได้ลงเวลาเข้างานวันนี้ — กรุณาไปรับรองเวลาเข้าก่อน");
        else if (data.error === "clocked_in_elsewhere") setErrorMsg(`ลงเวลาเข้างานที่${data.branchName ? ` ${data.branchName}` : "สาขาอื่น"}ไว้แล้วแต่ยังไม่ได้ลงเวลาออก — ต้องมีเวลาออกก่อนจึงเข้างานใหม่ได้ กรุณายื่นรับรองเวลาออกงานก่อน`);
        else if (data.error === "already_clocked_in") setErrorMsg("วันนี้ลงเวลาเข้างานไปแล้ว");
        else if (data.error === "roster_not_published") setErrorMsg("ตารางเวรเดือนนี้ยังไม่ได้ประกาศ จึงยังลงเวลาเข้างานไม่ได้ กรุณาแจ้งผู้ดูแลสาขาให้ประกาศตารางก่อน");
        else if (data.error === "no_shift_today") setErrorMsg(
          data.supervisorName
            ? `วันนี้คุณไม่มีกะงาน — ถ้าต้องการมาทำงาน ให้ส่ง "ขอเพิ่มกะ" และรอการอนุมัติจากหัวหน้างาน (${data.supervisorName}) ก่อน`
            : "วันนี้คุณไม่มีกะงาน — ถ้าต้องการมาทำงาน ให้ส่ง \"ขอเพิ่มกะ\" และรอการอนุมัติจากหัวหน้างานก่อน"
        );
        else if (data.error === "prior_day_missing_out") {
          // A forgotten clock-out blocks clock-in until the warning letter is acknowledged
          // (owner 2026-11-09). Still no certification for that day → the certification form
          // (it acknowledges the same letter with the PIN); otherwise the letter itself.
          // Explain first (owner 2026-12-04): people were blocked ~26 times over 14 days
          // without understanding why.
          setClockBlock({
            workDate: data.workDate,
            needsCert: !!data.needsCert || !data.warningId,
            href: data.needsCert || !data.warningId
              ? `/staff/persona/time-certification?missing=1&type=out&date=${data.workDate}`
              : `/staff/persona/discipline/${data.warningId}`
          });
          setPin("");
          setPhase("blocked");
          return;
        }
        else if (data.error === "late_clock_in") {
          // Shift already over (owner 2026-12-04): a fresh "เข้างาน" now would be a clock-in with no
          // clock-out. Send the person to certify the forgotten clock-IN (immediate) and then clock out.
          setClockBlock({
            workDate: data.workDate, needsCert: false, lateInEnd: data.shiftEnd,
            href: `/staff/persona/time-certification?missing=1&type=in&date=${data.workDate}`
          });
          setPin("");
          setPhase("blocked");
          return;
        }
        else if (data.error === "gps_required") setErrorMsg(t("staff.persona.gps.required"));
        else if (data.error === "out_of_geofence") {
          // Simplified copy — distance/radius detail dropped per
          // owner feedback. Staff only need the yes/no signal; the
          // forced GPS re-capture below already handles "you moved
          // closer, try again" without us having to print numbers.
          setErrorMsg(t("staff.persona.gps.outOfRange"));
          // Force re-capture — a stale reading from elsewhere on the
          // way to the shop shouldn't keep the staff stuck. Clear
          // gpsCoords so the next attempt asks the browser fresh.
          setGpsCoords(null);
        }
        else if (data.error === "qr_required") setErrorMsg(t("staff.persona.qr.required"));
        else if (data.error === "invalid_qr_token") {
          setErrorMsg(t("staff.persona.qr.invalid"));
          setQrToken(null);
        }
        else if (data.error === "geofence_misconfigured" || data.error === "qr_misconfigured") {
          setErrorMsg(t("staff.persona.errorMisconfigured"));
        }
        else setErrorMsg(t("staff.persona.errorClock"));
        setPhase("error");
        setPin("");
        setTimeout(() => setPhase("pin"), 2500);
        return;
      }

      // Server ขอ confirm replace (เจอ entry < 5 นาที)
      if (data.needsReplace) {
        setReplaceState({
          pin: currentPin,
          action: data.action,
          existingTs: data.existingTs,
          proposedTs: data.proposedTs
        });
        setPhase("replace");
        return;
      }

      // success
      if (data.action === "in" || data.action === "out") {
        setActualAction(data.action);
      }
      // น้องฮูก forgot-to-punch nudge takes priority — it routes the
      // staff to certify the missing punch (owner 2026-06-08).
      if (data.owl && (data.owl.kind === "missing_in" || data.owl.kind === "missing_out")) {
        setOwlPrompt(data.owl as OwlPrompt);
        setPhase("owl");
        return;
      }
      // Schedule-deviation prompt (late/early vs swap) — clock-in only.
      if (data.swap && (data.swap.kind === "late_or_swap" || data.swap.kind === "early_or_swap")) {
        setSwapPrompt(data.swap as SwapPrompt);
        setSwapStep("ask");
        setSwapFriend("");
        setSwapErr(null);
        setPhase("swap");
        return;
      }
      // OT prompt — staff clocked out past their scheduled shift end by
      // more than the 5-min grace (so the time would otherwise be cut at
      // the scheduled end). Applies to BOTH PT and FT now (owner 2026-06-15):
      // OT is approval-gated for everyone, so anyone who works late must be
      // able to file the OT request here. The pay engine pays it at the
      // regular rate up to 8h and the OT rate only beyond 8h.
      if (data.action === "out" && scheduledEnd) {
        const bkkNow = new Date(Date.now() + 7 * 60 * 60 * 1000);
        const nowMins = bkkNow.getUTCHours() * 60 + bkkNow.getUTCMinutes();
        const [eh, em] = scheduledEnd.split(":").map(Number);
        const schedMins = (eh || 0) * 60 + (em || 0);
        if (nowMins > schedMins + 5) {
          // Prefill the OT request with the ACTUAL clock-out time — not the
          // scheduled end. Requesting "until the shift end" would extend the paid
          // window by nothing, so the late minutes wouldn't be paid (owner
          // 2026-09-14: a half-day staffer who worked on lost their extra hours).
          const nowHHMM = `${String(bkkNow.getUTCHours()).padStart(2, "0")}:${String(bkkNow.getUTCMinutes()).padStart(2, "0")}`;
          setOtStep("ask");
          setOtClockOut(nowHHMM);
          // OT is requested on a 15-min grid (owner 2026-09-18). Floor the default
          // to the completed quarter — exactly what the pay engine credits.
          setOtUntil(snapTo15(nowHHMM, "floor"));
          setOtWorkedMin(typeof data.workedMinutesToday === "number" ? data.workedMinutesToday : null);
          setOtErr(null);
          setOtReason("");
          setOtCovered(data.otCovered ? String(data.otCoveredUntil ?? "") : null);
          setPhase(data.otCovered ? "ot_confirm" : "ot_ask");
          return;
        }
      }
      // Break-skip confirmation (owner 2026-09-13) — clocked out on a day with an
      // approved "work through the break" request: reassure that the break won't
      // be deducted and the over-8h pays as OT. Informational only.
      if (data.action === "out" && data.breakSkipInfo) {
        setBreakSkipInfo(data.breakSkipInfo as { breakLabel: string | null });
        setPhase("break_skip_info");
        return;
      }
      // Food-credit early-leave warning (owner 2026-07-30) — clocked out of the
      // ≥8h shift early after redeeming the free lunch. Warn + offer to request
      // approval (an approval exempts the SVC clawback).
      if (data.action === "out" && data.foodWarning) {
        setFoodWarn(data.foodWarning as { credit: number; workedMinutes: number; workDate: string });
        setFoodWarnRequested(false);
        setPhase("food_warn");
        return;
      }
      // Meal coupon issued for an eligible lunch clock-in → show the coupon
      // pop-up instead of the plain success flash (owner 2026-07-12).
      if (data.action === "in" && data.coupon) {
        setCouponInfo(data.coupon as CouponInfo);
        setPhase("coupon");
        return;
      }
      setPhase("success");
      setTimeout(onSuccess, 1500);
    } catch {
      setErrorMsg(t("staff.persona.errorClock"));
      setPhase("error");
      setTimeout(() => setPhase("pin"), 2500);
    }
  }

  // Staff asks a supervisor to approve leaving early (owner 2026-07-30). An
  // approved request exempts the day's food-credit SVC clawback. Best-effort —
  // the punch already committed, this only files the request.
  async function requestEarlyLeaveApproval() {
    if (!foodWarn || foodWarnBusy) return;
    setFoodWarnBusy(true);
    try {
      const res = await fetch(apiUrl("/api/persona/early-leave-requests"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ work_date: foodWarn.workDate })
      });
      if (res.ok) setFoodWarnRequested(true);
    } catch { /* swallow — advisory only */ }
    setFoodWarnBusy(false);
  }

  function pressDigit(d: string) {
    if (phase !== "pin") return;
    if (pin.length >= 4) return;
    const next = pin + d;
    setPin(next);
    if (next.length === 4) callApi(next);
  }
  function backspace() {
    if (phase !== "pin") return;
    setPin((p) => p.slice(0, -1));
  }

  // FB2 (owner 2026-06-10): a one-tap location check on the idle screen so
  // staff can see "in/out of clock-in area" up front, replacing the wordy
  // grey GPS/QR paragraph. Captures one fix into gpsCoords (which also
  // pre-satisfies the geofence gate for the PIN flow) → inZone renders.
  function checkLocation() {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGpsStatus("อุปกรณ์นี้ไม่รองรับการตรวจตำแหน่ง");
      return;
    }
    setGpsStatus("กำลังตรวจตำแหน่ง…");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsCoords({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy
        });
        setGpsStatus(null);
      },
      () => setGpsStatus("อ่านตำแหน่งไม่ได้ — กรุณาเปิดสิทธิ์ตำแหน่ง (Location)"),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
  }

  // ── Idle: ปุ่มหลัก ─────────────────────────
  if (phase === "idle") {
    return (
      <>
        {/* Split เข้า/ออก buttons (owner 2026-06-09). ออกงาน is disabled
            until a clock-in exists — staff who forgot to clock in must
            certify it first instead of clocking out (which used to record
            their leave time as a clock-IN). */}
        {!hasShiftToday && holidayOtStatus === "none" && (
          <div className="mb-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-center space-y-2">
            <p className="text-base font-bold text-amber-900">
              วันนี้ไม่มีชื่อพี่{nickname}ในตารางงาน
            </p>
            <p className="text-sm text-amber-800">
              รบกวนพี่{nickname} ติดต่อหัวหน้างานก่อนเข้าทำงานครับ
            </p>
            {/* โดนเรียกเข้างานวันหยุด (owner 2026-08-03) — ขออนุมัติ OT แล้วจึงกดเข้างานได้ */}
            <HolidayOtRequest todayBkk={todayBkk} onDone={() => router.refresh()} />
          </div>
        )}
        {!hasShiftToday && holidayOtStatus !== "none" && (
          <div className="mb-3 rounded-xl border border-sky-300 bg-sky-50 p-4 text-center space-y-1">
            <p className="text-base font-bold text-sky-900">
              {holidayOtStatus === "approved"
                ? "อนุมัติ OT วันหยุดแล้ว — กดเข้างานได้เลย"
                : "ส่งคำขอ OT วันหยุดแล้ว — รอหัวหน้าอนุมัติ (กดเข้างานไว้ก่อนได้)"}
            </p>
            <p className="text-xs text-sky-700">
              ค่าตอบแทนของวันนี้จะจ่ายเมื่อหัวหน้าอนุมัติ OT เรียบร้อย
            </p>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <button
            onClick={() => onTapClockButton("in")}
            disabled={!canIn}
            className={`py-5 rounded-2xl text-lg font-bold transition active:scale-95 ${
              canIn
                ? "bg-emerald-500 hover:bg-emerald-600 text-white shadow-[0_4px_16px_rgba(16,185,129,.4)]"
                : "bg-slate-100 text-slate-400 cursor-not-allowed"
            }`}
          >
            {t("staff.persona.clockIn")}
          </button>
          <button
            onClick={() => onTapClockButton("out")}
            disabled={!canOut}
            className={`py-5 rounded-2xl text-lg font-bold transition active:scale-95 ${
              canOut
                ? "bg-amber-500 hover:bg-amber-600 text-white shadow-[0_4px_16px_rgba(245,158,11,.4)]"
                : "bg-slate-100 text-slate-400 cursor-not-allowed"
            }`}
          >
            {t("staff.persona.clockOut")}
          </button>
        </div>
        {showCertPrompt && (
          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-2">
            <p className="text-sm font-bold text-amber-800">ยังไม่ได้ลงเวลาเข้างานวันนี้</p>
            <p className="text-xs text-amber-700 leading-relaxed">
              หากลืมกดเข้า กรุณารับรองเวลาเข้าก่อน จึงจะลงเวลาออกได้
            </p>
            <a href={`/staff/persona/time-certification?missing=1&type=in&date=${todayBkk}`}
              className="inline-block text-sm font-bold bg-amber-500 hover:bg-amber-600 text-white px-4 py-2 rounded-full">
              ไปรับรองเวลาเข้า
            </a>
          </div>
        )}
        {correctable && (
          <p className="text-xs text-slate-500 mt-2">
            {t("staff.persona.correctable")}
          </p>
        )}
        {/* FB2: concise in/out-area status (replaces the long GPS/QR text).
            Owner 2026-06-10: no emoji, just the plain in/out message. */}
        {geofenceEnabled && (
          <div className="mt-3">
            {inZone === true ? (
              <span className="inline-flex items-center text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-full px-3 py-1.5">
                อยู่ในพื้นที่ลงเวลา{branchName ? ` (${branchName})` : ""}
              </span>
            ) : inZone === false ? (
              <span className="inline-flex items-center text-xs font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-full px-3 py-1.5">
                ไม่อยู่ในพื้นที่ลงเวลา{branchName ? ` (${branchName})` : ""}
              </span>
            ) : (
              <button type="button" onClick={checkLocation}
                className="inline-flex items-center text-xs font-medium text-slate-600 bg-slate-50 border border-slate-200 rounded-full px-3 py-1.5 hover:bg-slate-100">
                {gpsStatus ?? "ตรวจว่าอยู่ในพื้นที่ลงเวลาไหม"}
              </button>
            )}
          </div>
        )}
        {!geofenceEnabled && qrEnabled && (
          <p className="text-xs text-slate-400 mt-3">
            ต้องสแกน QR ที่จุดลงเวลาของ{branchName ? ` ${branchName}` : "สาขา"} ก่อนลงเวลา
          </p>
        )}
      </>
    );
  }

  // ── Replace dialog ──────────────────────────
  if (phase === "replace" && replaceState) {
    const existingHHMM = bkkTime(replaceState.existingTs);
    const proposedHHMM = bkkTime(replaceState.proposedTs);
    const isIn = replaceState.action === "in";
    return (
      <div className="bg-amber-50 border-2 border-amber-300 rounded-2xl p-4 space-y-3 text-left">
        <div className="text-sm text-amber-900 font-medium">
          {isIn
            ? t("staff.persona.replace.bodyIn", { existing: existingHHMM, proposed: proposedHHMM })
            : t("staff.persona.replace.bodyOut", { existing: existingHHMM, proposed: proposedHHMM })}
        </div>
        <div className="grid grid-cols-2 gap-2 pt-2">
          <button
            onClick={() => callApi(replaceState.pin, false)}
            className="py-3 rounded-xl bg-white border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50 active:scale-95 transition"
          >
            {t("staff.persona.replace.keep", { time: existingHHMM })}
          </button>
          <button
            onClick={() => callApi(replaceState.pin, true)}
            className="py-3 rounded-full bg-amber-500 hover:bg-amber-600 text-white text-sm font-bold active:scale-95 transition"
          >
            {t("staff.persona.replace.use", { time: proposedHHMM })}
          </button>
        </div>
      </div>
    );
  }

  // ── Overtime already requested for today (by the supervisor or the person): still ask whether it was worked (owner 2026-12-13) ──
  if (phase === "ot_confirm") {
    return (
      <div className="bg-rose-50 border-2 border-rose-200 rounded-2xl p-4 space-y-3 text-left">
        <div className="text-sm text-slate-800 leading-relaxed">
          <b>ท่านมีรายชื่อขอทำงานล่วงเวลาของวันนี้ — ต้องการขอทำงานล่วงเวลาหรือไม่</b>
          <div className="mt-1 text-xs text-slate-600">
            {otClockOut && <>ออกงานเวลา <b className="text-slate-800">{otClockOut} น.</b>{scheduledEnd && <> · เลิกกะ {scheduledEnd} น.</>}<br /></>}
            {otCovered ? <>มีคำขอทำงานล่วงเวลาของวันนี้ถึง {otCovered} น. ค่าล่วงเวลาจะจ่ายเมื่อได้รับอนุมัติ โดยนับถึงเวลาที่ขอเท่านั้น</> : <>มีคำขอทำงานล่วงเวลาของวันนี้อยู่แล้ว</>}
          </div>
        </div>
        {otErr && <p className="text-rose-600 text-sm text-center">{otErr}</p>}
        <div className="grid grid-cols-2 gap-2">
          <button onClick={() => answerOt(false)} disabled={otBusy} className="py-3 rounded-xl bg-white border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50 active:scale-95 transition disabled:opacity-50">ไม่ขอ ออกงานตามปกติ</button>
          <button onClick={() => answerOt(true)} disabled={otBusy} className="py-3 rounded-xl bg-brand text-white text-sm font-bold active:scale-95 transition disabled:opacity-50">{otBusy ? t("common.submitting") : "ขอทำงานล่วงเวลา"}</button>
        </div>
      </div>
    );
  }

  // ── OT prompt (late clock-out, PT or FT) ──────────
  if (phase === "ot_ask") {
    return (
      <div className="bg-rose-50 border-2 border-rose-200 rounded-2xl p-4 space-y-3 text-left">
        <div className="text-sm text-slate-800 leading-relaxed">
          <b>ท่านไม่มีรายชื่อขอทำงานล่วงเวลาในวันนี้ — ท่านได้ทำงานล่วงเวลาจริงหรือไม่</b>
          <div className="mt-1 text-xs text-slate-600">ถ้าทำงานล่วงเวลาจริง ต้องใส่เหตุผลก่อนส่งคำขอ ถ้าไม่ได้ทำ ให้ออกจากงานโดยไม่ขอทำงานล่วงเวลา</div>
        </div>
        <textarea className="input w-full" rows={2} maxLength={500} value={otReason} onChange={(e) => setOtReason(e.target.value)} placeholder="เหตุผลที่ต้องทำงานล่วงเวลา (จำเป็นต้องกรอกถ้าส่งคำขอ)" />
        {otStep === "ask" ? (
          <div className="space-y-2 pt-1">
            {otClockOut && (
              <div className="text-xs text-slate-600 text-center">
                ออกงานเวลา <b className="text-slate-800">{otClockOut} น.</b>
                {scheduledEnd && <> · เลิกกะ {scheduledEnd} น.</>}
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={finishOt}
                disabled={otBusy}
                className="py-3 rounded-xl bg-white border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50 active:scale-95 transition disabled:opacity-50"
              >
                ออกจากงานโดยไม่ขอทำงานล่วงเวลา
              </button>
              <button
                onClick={submitOt}
                disabled={otBusy}
                className="py-3 rounded-xl bg-brand text-white text-sm font-bold active:scale-95 transition disabled:opacity-50"
              >
                {otBusy ? t("common.submitting") : "ส่งคำขอพร้อมเหตุผล"}
              </button>
            </div>
            {otErr && <p className="text-rose-600 text-sm text-center">{otErr}</p>}
            <button
              onClick={() => setOtStep("enter")}
              className="btn-sm is-ghost !min-h-[44px] w-full !text-[13px]"
            >
              แก้เวลาที่ทำถึง
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            <label className="text-xs text-slate-600">{t("staff.persona.ot.untilLabel")}</label>
            <input
              type="time"
              step={900}
              value={otUntil}
              onChange={(e) => setOtUntil(e.target.value)}
              className="input text-center text-lg"
            />
            <p className="text-xs text-amber-700">
              {t("staff.persona.ot.warnAfter")}
            </p>
            {otErr && <p className="text-rose-600 text-sm">{otErr}</p>}
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                onClick={finishOt}
                disabled={otBusy}
                className="py-3 rounded-xl bg-white border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50 disabled:opacity-50"
              >
                {t("staff.persona.ot.skip")}
              </button>
              <button
                onClick={submitOt}
                disabled={otBusy}
                className="py-3 rounded-xl bg-brand text-white text-sm font-bold disabled:opacity-50"
              >
                {otBusy ? t("common.submitting") : t("staff.persona.ot.submit")}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ── OT request submitted (owner 2026-09-14) ────
  // Confirm success; if the day's actual worked time is under 8h, reassure that
  // the after-hours part is paid at the REGULAR rate (OT rate is only >8h/day).
  if (phase === "ot_done") {
    const under8h = otWorkedMin != null && otWorkedMin < 480;
    return (
      <div className="bg-emerald-50 border-2 border-emerald-200 rounded-2xl p-4 space-y-3 text-left">
        <div className="text-base font-bold text-emerald-800 text-center">✓ ขอทำงานล่วงเวลาสำเร็จ</div>
        {under8h && (
          <div className="text-sm text-slate-700 leading-relaxed text-center">
            เวลาทำงานของพี่{nickname} ไม่ถึง 8 ชั่วโมง ส่วนที่เกินมาหลังเวลาทำงานปกติ จะนับเป็นชั่วโมงทำงานปกติครับ
          </div>
        )}
        <button
          onClick={onSuccess}
          className="w-full py-3 rounded-xl bg-brand text-white text-sm font-bold active:scale-95 transition"
        >
          รับทราบ
        </button>
      </div>
    );
  }

  // ── Food-credit early-leave warning (owner 2026-07-30) ────
  // Shown on a clock-out that leaves the ≥8h shift early after redeeming the
  // free lunch. Warns of the SVC clawback + offers to request approval.
  if (phase === "food_warn" && foodWarn) {
    const hrs = Math.floor(foodWarn.workedMinutes / 60);
    const mins = foodWarn.workedMinutes % 60;
    return (
      <div className="bg-rose-50 border-2 border-rose-200 rounded-2xl p-4 space-y-3 text-left">
        <div className="text-base font-bold text-rose-800 text-center">กลับก่อนครบกะ</div>
        <div className="text-sm text-slate-700 leading-relaxed">
          วันนี้เบิกอาหารกลางวันไปแล้ว แต่ทำงานจริง <b>{hrs} ชม. {mins} นาที</b> (ไม่ถึง 8 ชม.) —
          ค่าอาหาร <b>฿{foodWarn.credit}</b> จะถูกหักคืนจาก Service Charge เว้นแต่ได้รับอนุมัติให้ออกก่อน
        </div>
        {foodWarnRequested ? (
          <>
            <div className="text-sm text-emerald-700 font-medium text-center">✓ ส่งคำขออนุมัติแล้ว รอหัวหน้าอนุมัติ</div>
            <button
              onClick={onSuccess}
              className="w-full py-3 rounded-xl bg-brand text-white text-sm font-bold active:scale-95 transition"
            >
              เสร็จสิ้น
            </button>
          </>
        ) : (
          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              onClick={onSuccess}
              className="py-3 rounded-xl bg-white border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50 active:scale-95 transition"
            >
              รับทราบ
            </button>
            <button
              onClick={requestEarlyLeaveApproval}
              disabled={foodWarnBusy}
              className="py-3 rounded-xl bg-rose-600 text-white text-sm font-bold active:scale-95 transition disabled:opacity-50"
            >
              {foodWarnBusy ? "กำลังส่ง…" : "ขออนุมัติออกก่อน"}
            </button>
          </div>
        )}
      </div>
    );
  }

  // ── Break-skip confirmation (owner 2026-09-13) ────
  // Shown on clock-out when today's "work through the break" request is approved.
  // Informational: the break isn't deducted and the over-8h pays as OT.
  // ── Clock-in blocked by a forgotten clock-out (owner 2026-12-04) ────
  if (phase === "blocked" && clockBlock?.lateInEnd) {
    return (
      <div className="bg-amber-50 border-2 border-amber-300 rounded-2xl p-4 space-y-3 text-left">
        <div className="text-base font-bold text-amber-900 text-center">เลยเวลาเลิกงานแล้ว</div>
        <div className="text-sm text-slate-700 leading-relaxed">
          เวรวันนี้เลิกเวลา <b>{clockBlock.lateInEnd} น.</b> การกด "เข้างาน" ตอนนี้จะกลายเป็นเวลาเข้าที่ไม่มีเวลาออก
          และจะทำให้ลงเวลาวันถัดไปไม่ได้
        </div>
        <div className="text-sm text-slate-700 leading-relaxed">
          ถ้าวันนี้ลืมกดเข้างานตอนเช้า ให้ <b>รับรองเวลาเข้า</b> (มีผลทันที) แล้วกลับมากด <b>ออกงาน</b>
        </div>
        <button
          onClick={() => router.push(clockBlock.href)}
          className="w-full py-3 rounded-xl bg-brand text-white text-sm font-bold active:scale-95 transition"
        >
          ไปรับรองเวลาเข้า
        </button>
        <button
          onClick={() => { setPhase("idle"); setClockBlock(null); }}
          className="w-full py-2 text-sm text-slate-500"
        >
          ปิด
        </button>
      </div>
    );
  }

  if (phase === "blocked" && clockBlock) {
    const [, mm, dd] = clockBlock.workDate.split("-");
    return (
      <div className="bg-amber-50 border-2 border-amber-300 rounded-2xl p-4 space-y-3 text-left">
        <div className="text-base font-bold text-amber-900 text-center">ยังลงเวลาเข้างานไม่ได้</div>
        <div className="text-sm text-slate-700 leading-relaxed">
          ระบบไม่พบเวลาออกงานของวันที่ <b>{dd}/{mm}</b> จึงยังลงเวลาเข้างานวันนี้ไม่ได้ ไม่ใช่ระบบขัดข้อง
        </div>
        <ol className="text-sm text-slate-700 leading-relaxed list-decimal pl-5 space-y-1">
          {clockBlock.needsCert && <li>ยื่นรับรองเวลาออกงานของวันที่ {dd}/{mm}</li>}
          <li>กดรับทราบใบเตือนด้วย PIN</li>
          <li>กลับมาลงเวลาเข้างานอีกครั้ง (ทำเสร็จแล้วลงเวลาได้ทันที)</li>
        </ol>
        <button
          onClick={() => router.push(clockBlock.href)}
          className="w-full py-3 rounded-xl bg-brand text-white text-sm font-bold active:scale-95 transition"
        >
          {clockBlock.needsCert ? "ไปยื่นรับรองเวลา" : "ไปอ่านและรับทราบใบเตือน"}
        </button>
        <button
          onClick={() => { setPhase("idle"); setClockBlock(null); }}
          className="w-full py-2 text-sm text-slate-500"
        >
          ปิด
        </button>
        <div className="text-xs text-slate-500 text-center">
          ถ้าทำไม่สำเร็จ แจ้งหัวหน้าแผนกวันนี้ อย่ารอถึงวันถัดไป
        </div>
      </div>
    );
  }

  if (phase === "break_skip_info" && breakSkipInfo) {
    return (
      <div className="bg-emerald-50 border-2 border-emerald-200 rounded-2xl p-4 space-y-3 text-left">
        <div className="text-base font-bold text-emerald-800 text-center">วันนี้ทำงานช่วงพัก (อนุมัติแล้ว)</div>
        <div className="text-sm text-slate-700 leading-relaxed text-center">
          วันนี้พี่{nickname}ทำงานช่วงพัก
          {breakSkipInfo.breakLabel ? <> ({breakSkipInfo.breakLabel})</> : null}
          {" "}เวลาพักจะไม่ถูกหัก และเวลาที่เกิน 8 ชม. จะจ่ายเป็นค่าล่วงเวลา (OT) ให้อัตโนมัติ
        </div>
        <button
          onClick={onSuccess}
          className="w-full py-3 rounded-xl bg-brand text-white text-sm font-bold active:scale-95 transition"
        >
          รับทราบ
        </button>
      </div>
    );
  }

  // ── Meal coupon pop-up (owner 2026-07-12) ────
  // Shown right after an eligible lunch-shift clock-in. Announces the
  // lunch + drink coupons and routes the staff to the redeem screen.
  if (phase === "coupon" && couponInfo) {
    return (
      <div className="bg-amber-50 border-2 border-amber-200 rounded-2xl p-4 space-y-3 text-left">
        <div className="text-base font-bold text-amber-900 text-center">
          {couponInfo.food && couponInfo.drink
            ? "คุณได้รับคูปองอาหารกลางวัน + เครื่องดื่ม"
            : couponInfo.food
              ? "คุณได้รับคูปองอาหารกลางวัน"
              : "คุณได้รับคูปองเครื่องดื่ม"}
        </div>
        <div className="text-sm text-slate-700 leading-relaxed text-center">
          เบิกได้ที่หน้า “คูปองของฉัน” · ใช้ก่อน <b>{couponInfo.redeemBefore} น.</b> ของวันนี้ ไม่งั้นคูปองหมดอายุ
        </div>
        <div className="grid grid-cols-2 gap-2 pt-1">
          <button
            onClick={onSuccess}
            className="py-3 rounded-xl bg-white border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50 active:scale-95 transition"
          >
            ไว้ทีหลัง
          </button>
          <button
            onClick={() => router.push("/staff/persona/coupons")}
            className="py-3 rounded-xl bg-amber-500 text-white text-sm font-bold active:scale-95 transition"
          >
            ไปเบิกเลย
          </button>
        </div>
      </div>
    );
  }

  // ── น้องฮูก: forgot-to-punch nudge ──────────
  // Shown right after the punch commits when an incomplete day is
  // detected. Soft, formal copy (no disciplinary language) + a route to
  // certify the missing punch (owner 2026-06-08).
  if (phase === "owl" && owlPrompt) {
    const isOut = owlPrompt.kind === "missing_out";
    const certType = isOut ? "out" : "in";
    const [yy, mm, dd] = owlPrompt.work_date.split("-");
    const dateLabel = `${dd}/${mm}/${Number(yy) + 543}`;
    return (
      <div className="bg-sky-50 border-2 border-sky-200 rounded-2xl p-4 space-y-3 text-left">
        <div className="text-sm font-bold text-sky-900">น้องฮูกแจ้งเตือน</div>
        <div className="text-sm text-slate-700 leading-relaxed">
          {isOut
            ? `พี่ครับ น้องฮูกมาช่วยเตือนนิดนึงนะครับ — เมื่อวันที่ ${dateLabel} ยังไม่ได้ลงเวลาออกงาน กดปุ่มไปรับรองเวลาออกได้เลยครับ เดี๋ยวน้องช่วยจัดการให้ ทั้งนี้การลงเวลาไม่ครบจะถูกบันทึกเป็นสถิติและอาจมีผลทางวินัย ไม่ได้ปล่อยผ่านนะครับ คราวหน้าอย่าลืมลงเวลาออกทุกครั้งนะครับ`
            : `พี่ครับ น้องฮูกเห็นว่าวันนี้มีลงเวลาออก แต่ยังไม่มีเวลาเข้างานนะครับ กดไปรับรองเวลาเข้าได้เลยครับ เดี๋ยวน้องช่วยจัดการให้ ทั้งนี้การลงเวลาไม่ครบจะถูกบันทึกเป็นสถิติและอาจมีผลทางวินัยนะครับ`}
        </div>
        <div className="grid grid-cols-2 gap-2 pt-1">
          <button
            onClick={onSuccess}
            className="py-3 rounded-xl bg-white border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50 active:scale-95 transition"
          >
            รับทราบ
          </button>
          <button
            onClick={() =>
              router.push(
                `/staff/persona/time-certification?missing=1&type=${certType}&date=${owlPrompt.work_date}`
              )
            }
            className="py-3 rounded-xl bg-brand text-white text-sm font-bold active:scale-95 transition"
          >
            ไปรับรองเวลา
          </button>
        </div>
      </div>
    );
  }

  // ── น้องฮูก: late/early vs shift-swap ────────
  if (phase === "swap" && swapPrompt) {
    const isLate = swapPrompt.kind === "late_or_swap";
    return (
      <div className="bg-sky-50 border-2 border-sky-200 rounded-2xl p-4 space-y-3 text-left">
        <div className="text-sm font-bold text-sky-900">น้องฮูกสอบถาม</div>
        <div className="text-sm text-slate-700 leading-relaxed">
          ตามตารางเวรพี่เข้างาน <b>{swapPrompt.sched_start}</b> น. แต่ลงเวลาจริง <b>{swapPrompt.actual}</b> น.
          {isLate ? " — พี่มาสาย หรือสลับกะกับเพื่อนครับ?" : " (ก่อนเวลา) — พี่ขออนุมัติ OT (มาก่อนเวลา) หรือสลับกะกับเพื่อนครับ?"}
        </div>
        {swapErr && <div className="text-rose-600 text-sm">{swapErr}</div>}
        {swapStep === "ask" ? (
          <>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                onClick={() => submitResolve(isLate ? "late" : "early")}
                disabled={swapBusy}
                className="py-3 rounded-xl bg-white border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50 active:scale-95 transition disabled:opacity-50"
              >
                {isLate ? "มาสาย" : "มาก่อนเวลา · ขอ OT"}
              </button>
              <button
                onClick={() => { setSwapStep("pickFriend"); setSwapErr(null); }}
                disabled={swapBusy}
                className="py-3 rounded-xl bg-brand text-white text-sm font-bold active:scale-95 transition disabled:opacity-50"
              >
                สลับกะกับเพื่อน
              </button>
            </div>
            {isLate && (
              <a href={`/staff/persona/late-excusal?date=${swapPrompt.work_date}`}
                className="btn-sm is-ghost !min-h-[44px] w-full !whitespace-normal !text-center !text-[13px] !text-brand">
                มาสายเพราะมีเหตุจำเป็น — ขออนุโลม (กรอกเหตุผลให้หัวหน้าพิจารณา)
              </a>
            )}
          </>
        ) : swapPrompt.candidates.length === 0 ? (
          <div className="space-y-2">
            <p className="text-sm text-amber-700">
              ไม่พบเพื่อนที่มีกะในวันนี้ — รบกวนแจ้งแอดมินเพื่อปรับเวลาให้
            </p>
            <button onClick={onSuccess} className="btn-secondary w-full text-sm">ปิด</button>
          </div>
        ) : (
          <div className="space-y-2">
            <label className="text-xs text-slate-600">
              สลับกะกับใคร? (ระบบจะลงเวลาตามกะของเพื่อนคนนั้นให้)
            </label>
            <p className="text-xs text-rose-600 leading-relaxed">
              การสลับกะกันเองโดยไม่แจ้งล่วงหน้าจะถูกบันทึกเป็นสถิติ และอาจมีผลทางวินัย
            </p>
            <select
              className="input"
              value={swapFriend}
              onChange={(e) => setSwapFriend(e.target.value ? Number(e.target.value) : "")}
            >
              <option value="">— เลือกเพื่อน —</option>
              {swapPrompt.candidates.map((c) => (
                <option key={c.user_id} value={c.user_id}>
                  {c.name} (กะ {c.sched_in}–{c.sched_out})
                </option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                onClick={() => { setSwapStep("ask"); setSwapErr(null); }}
                disabled={swapBusy}
                className="py-3 rounded-xl bg-white border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50 disabled:opacity-50"
              >
                ย้อนกลับ
              </button>
              <button
                onClick={() => swapFriend ? submitResolve("swap", swapFriend) : setSwapErr("กรุณาเลือกเพื่อน")}
                disabled={swapBusy}
                className="py-3 rounded-xl bg-brand text-white text-sm font-bold disabled:opacity-50"
              >
                {swapBusy ? t("common.submitting") : "ยืนยัน"}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ── Success ─────────────────────────────────
  if (phase === "success") {
    return (
      <div className="bg-emerald-50 border border-emerald-200 rounded-2xl py-5 flex flex-col items-center gap-2">
        <Mascot pose={actualAction === "in" ? "thumbs" : "wai"} size={150} />
        <div className="text-emerald-800 font-bold">
          {actualAction === "in" ? t("staff.persona.success.in") : t("staff.persona.success.out")}
        </div>
      </div>
    );
  }

  // ── PIN keypad (phase = pin | saving | error) ──
  return (
    <div className="space-y-3">
      <div className="text-sm text-slate-600">
        {chosenIntent === "in" ? t("staff.persona.pinPrompt.in") : t("staff.persona.pinPrompt.out")}
      </div>

      {/* Anti-cheat gate status — single centered banner per gate.
          GateChip now has 3 visual states for the geofence:
            • ready (green) — gpsCoords captured + no error
            • error (red)   — out_of_geofence error pending
            • pending (amber) — initial / re-checking
          That collapses what used to be "chip + duplicate errorMsg line"
          into one source of truth so the user never sees contradictory
          green/red messages at the same time. */}
      {(geofenceEnabled || qrEnabled || selfieEnabled) && (
        <div className="flex flex-col items-center gap-1.5">
          {geofenceEnabled && (
            <GateChip
              tone={
                // Use the locally-computed inZone so the chip's
                // green/red answer comes from haversine, NOT from
                // "did we get a fix". geofenceErrorActive already
                // folds in both inZone=false and the server's
                // out_of_geofence error, so this branch order is:
                //   error  → user is outside fence (local or server)
                //   ready  → inside fence (locally verified)
                //   pending → no fix yet, or fence misconfigured
                geofenceErrorActive ? "error"
                  : inZone === true ? "ready"
                  : "pending"
              }
              label={
                geofenceErrorActive
                  ? t("staff.persona.gps.outOfRange")
                  : inZone === true
                    ? t("staff.persona.gps.ready")
                    : (gpsStatus ?? t("staff.persona.gps.waitingForLocation"))
              }
              actionLabel={inZone === true ? null : t("staff.persona.gps.retry")}
              onAction={captureGps}
            />
          )}
          {qrEnabled && (
            <GateChip
              tone={qrToken ? "ready" : "pending"}
              label={
                qrToken
                  ? t("staff.persona.qr.ready")
                  : (qrError ?? t("staff.persona.qr.scanPrompt"))
              }
              actionLabel={qrToken ? t("staff.persona.qr.rescan") : t("staff.persona.qr.openScanner")}
              onAction={() => {
                setQrError(null);
                setShowQrScanner(true);
              }}
            />
          )}
          {selfieEnabled && (
            <>
              <GateChip
                tone={selfie ? "ready" : "pending"}
                label={
                  selfieBusy ? "กำลังเตรียมรูป…"
                    : selfie ? "ถ่ายเซลฟี่แล้ว"
                    : "ถ่ายเซลฟี่เพื่อยืนยันตัวตน"
                }
                actionLabel={selfieBusy ? null : selfie ? "ถ่ายใหม่" : "ถ่ายเซลฟี่"}
                onAction={() => document.getElementById("clock-selfie-input")?.click()}
              />
              <input
                id="clock-selfie-input"
                type="file"
                accept="image/*"
                capture="user"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = ""; // allow re-selecting the same file
                  if (!file) return;
                  setSelfieBusy(true);
                  try {
                    setSelfie(await selfieToDataUrl(file));
                  } catch {
                    setErrorMsg("ถ่ายเซลฟี่ไม่สำเร็จ ลองใหม่");
                  } finally {
                    setSelfieBusy(false);
                  }
                }}
              />
            </>
          )}
        </div>
      )}

      <div className="flex justify-center gap-3">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className={`w-3.5 h-3.5 rounded-full border-2 ${
              i < pin.length ? "bg-brand border-brand" : "border-slate-300"
            }`}
          />
        ))}
      </div>
      {/* Don't repeat the geofence error here — the chip above is
          already in red showing the same thing. Other error kinds
          (wrong PIN, rate-limited, etc.) still render here. */}
      {errorMsg && !geofenceErrorActive && (
        <div className="text-red-600 text-sm font-medium whitespace-pre-line text-center">{errorMsg}</div>
      )}
      <Keypad
        onDigit={pressDigit}
        onBackspace={backspace}
        disabled={phase !== "pin" || !gatesReady}
        variant="light"
      />
      {!gatesReady && (
        <p className="text-xs text-amber-700 text-center">
          {t("staff.persona.gatesPending")}
        </p>
      )}
      <button
        onClick={() => { setPhase("idle"); setPin(""); setErrorMsg(null); }}
        disabled={phase === "saving"}
        className="w-full py-2 text-sm text-slate-500 hover:text-slate-700"
      >{t("common.cancel")}</button>

      {/* QR scanner modal — mounted only when needed to keep the
          html5-qrcode library out of the initial page bundle. */}
      {showQrScanner && (
        <QrScannerModal
          onScanned={(token) => {
            setQrToken(token);
            setShowQrScanner(false);
            setQrError(null);
          }}
          onClose={() => setShowQrScanner(false)}
          onError={(msg) => setQrError(msg)}
        />
      )}
    </div>
  );
}

// Single gate status chip — used for both GPS and QR checkpoints
// on the PIN screen. Receives `tone` (3-state visual: green ready,
// red error, amber pending) + a label describing the current state,
// plus an optional inline action button (retry GPS, rescan QR).
//
// Earlier API was a `ready` boolean (2 states only); we extended to
// 3 tones so the geofence chip can render the out-of-zone error
// directly here instead of duplicating it as a separate red text
// below the PIN dots.
function GateChip({
  tone,
  label,
  actionLabel,
  onAction
}: {
  tone: "ready" | "pending" | "error";
  label: string;
  actionLabel: string | null;
  onAction: () => void;
}) {
  const cls =
    tone === "ready"   ? "bg-emerald-50 border-emerald-200 text-emerald-800"
    : tone === "error" ? "bg-rose-50 border-rose-300 text-rose-700"
    :                    "bg-amber-50 border-amber-200 text-amber-800";
  const icon =
    tone === "ready"   ? "✓"
    : tone === "error" ? "✗"
    :                    "○";
  return (
    <div className={`flex items-center gap-2 text-xs px-3 py-2 rounded-lg border w-full ${cls}`}>
      <span className="font-bold">{icon}</span>
      <span className="flex-1 text-center">{label}</span>
      {actionLabel && (
        <button
          type="button"
          onClick={onAction}
          className="rounded-lg px-2 py-1.5 text-xs font-semibold underline hover:no-underline whitespace-nowrap"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

// QR scanner modal — lazy-imports html5-qrcode on mount. Stops the
// camera on unmount + on a successful scan to avoid hot devices.
function QrScannerModal({
  onScanned,
  onClose,
  onError
}: {
  onScanned: (token: string) => void;
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const { t } = useLang();
  const [starting, setStarting] = useState(true);
  useEffect(() => {
    let html5Qr: { stop: () => Promise<void>; clear: () => void } | null = null;
    let cancelled = false;
    (async () => {
      try {
        const mod = await import("html5-qrcode");
        if (cancelled) return;
        const scanner = new mod.Html5Qrcode("qr-reader-region");
        html5Qr = scanner;
        await scanner.start(
          { facingMode: "environment" },
          { fps: 10, qrbox: 220 },
          (decoded) => {
            // Stop camera before bubbling up; calling onScanned
            // would unmount us anyway, but stopping first avoids
            // a brief "camera still on" frame on slow phones.
            void scanner.stop().then(() => {
              scanner.clear();
              onScanned(decoded.trim());
            });
          },
          () => { /* swallow per-frame "no QR found" noise */ }
        );
        setStarting(false);
      } catch (err) {
        const m = err instanceof Error ? err.message : "camera unavailable";
        onError(t("staff.persona.qr.cameraError", { message: m }));
        onClose();
      }
    })();
    return () => {
      cancelled = true;
      if (html5Qr) {
        void html5Qr.stop().catch(() => { /* ignore */ });
        html5Qr.clear();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex flex-col items-center justify-center p-4">
      <div className="bg-white rounded-2xl p-4 w-full max-w-sm space-y-3">
        <div className="text-center">
          <h3 className="font-bold text-slate-800 text-sm">
            {t("staff.persona.qr.modalTitle")}
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            {t("staff.persona.qr.modalHelp")}
          </p>
        </div>
        <div
          id="qr-reader-region"
          className="rounded-xl overflow-hidden bg-slate-900 aspect-square"
        />
        {starting && (
          <p className="text-xs text-slate-500 text-center">
            {t("staff.persona.qr.starting")}
          </p>
        )}
        <button
          type="button"
          onClick={onClose}
          className="btn-secondary w-full text-sm"
        >
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

// ── ย้ายสาขาระหว่างวัน (owner 2026-08-02) ───────────────────────────────
// Full-screen flow: pick destination → read the warning → clear the
// destination's anti-cheat gates (GPS / QR / selfie) → confirm with PIN.
// Posts intent="transfer" to the clock route, which closes the current
// branch's shift and opens one at the destination in the same instant.
function BranchTransferModal({
  targets,
  onClose,
  onSuccess
}: {
  targets: TransferTarget[];
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { t } = useLang();
  const [target, setTarget] = useState<TransferTarget | null>(null);
  const [phase, setPhase] = useState<"pick" | "confirm" | "saving" | "success" | "error">("pick");
  const [pin, setPin] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lng: number; accuracy: number } | null>(null);
  const [gpsStatus, setGpsStatus] = useState<string | null>(null);
  const [qrToken, setQrToken] = useState<string | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [selfie, setSelfie] = useState<string | null>(null);
  const [selfieBusy, setSelfieBusy] = useState(false);

  const geofenceEnabled = target?.geofenceEnabled ?? false;
  const qrEnabled = target?.qrEnabled ?? false;
  const selfieEnabled = target?.selfieEnabled ?? false;

  // Client-side geofence hint (server re-checks on submit). null = unknown.
  const inZone: boolean | null =
    !geofenceEnabled ? true
    : !gpsCoords ? null
    : target?.geofenceLat == null || target?.geofenceLng == null ? null
    : haversineMetersClient(gpsCoords.lat, gpsCoords.lng, target.geofenceLat, target.geofenceLng)
        <= target.geofenceRadiusMeters + gpsCoords.accuracy;

  const geofenceSatisfied = !geofenceEnabled || inZone === true;
  const qrReady = !qrEnabled || qrToken != null;
  const selfieReady = !selfieEnabled || selfie != null;
  const gatesReady = geofenceSatisfied && qrReady && selfieReady;

  function captureGps() {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGpsStatus(t("staff.persona.gps.notSupported"));
      return;
    }
    setGpsStatus(t("staff.persona.gps.locating"));
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy });
        setGpsStatus(null);
        setErrorMsg((prev) => (prev === t("staff.persona.gps.outOfRange") ? null : prev));
      },
      (err) => {
        const map: Record<number, string> = {
          1: "staff.persona.gps.errPermission",
          2: "staff.persona.gps.errUnavailable",
          3: "staff.persona.gps.errTimeout"
        };
        setGpsStatus(t(map[err.code] || "staff.persona.gps.errGeneric"));
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 }
    );
  }

  function choose(tg: TransferTarget) {
    setTarget(tg);
    setPin("");
    setErrorMsg(null);
    setGpsCoords(null);
    setQrToken(null);
    setSelfie(null);
    setPhase("confirm");
    if (tg.geofenceEnabled) captureGps();
  }

  async function submit(currentPin: string) {
    if (!target) return;
    if (geofenceEnabled && !gpsCoords) { setErrorMsg(t("staff.persona.gps.required")); setPin(""); return; }
    if (qrEnabled && !qrToken) { setErrorMsg(t("staff.persona.qr.required")); setPin(""); return; }
    if (selfieEnabled && !selfie) { setErrorMsg("กรุณาถ่ายเซลฟี่ก่อนยืนยัน"); setPin(""); return; }

    setPhase("saving");
    setErrorMsg(null);
    try {
      const body: Record<string, unknown> = { pin: currentPin, intent: "transfer", toBranchId: target.id };
      if (gpsCoords) { body.lat = gpsCoords.lat; body.lng = gpsCoords.lng; body.gpsAccuracy = gpsCoords.accuracy; }
      if (qrToken) body.qrToken = qrToken;
      if (selfie) body.selfie = selfie;
      const res = await fetch(apiUrl("/api/persona/clock"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        if (data.error === "wrong_pin") setErrorMsg(t("staff.persona.pinWrong"));
        else if (data.error === "rate_limited") setErrorMsg(t("staff.persona.tooManyAttempts", { n: data.retryAfterSec ?? 60 }));
        else if (data.error === "not_clocked_in") setErrorMsg(t("staff.persona.transfer.notClockedIn"));
        else if (data.error === "gps_required") setErrorMsg(t("staff.persona.gps.required"));
        else if (data.error === "out_of_geofence") { setErrorMsg(t("staff.persona.gps.outOfRange")); setGpsCoords(null); }
        else if (data.error === "qr_required") setErrorMsg(t("staff.persona.qr.required"));
        else if (data.error === "qr_expired" || data.error === "invalid_qr_token") { setErrorMsg(t("staff.persona.qr.invalid")); setQrToken(null); }
        else if (data.error === "geofence_misconfigured" || data.error === "qr_misconfigured") setErrorMsg(t("staff.persona.errorMisconfigured"));
        else setErrorMsg(t("staff.persona.transfer.error"));
        setPhase("error");
        setPin("");
        setTimeout(() => setPhase("confirm"), 2500);
        return;
      }
      setPhase("success");
      setTimeout(onSuccess, 1500);
    } catch {
      setErrorMsg(t("staff.persona.transfer.error"));
      setPhase("error");
      setPin("");
      setTimeout(() => setPhase("confirm"), 2500);
    }
  }

  function pressDigit(d: string) {
    if (phase !== "confirm") return;
    if (!gatesReady) return;
    if (pin.length >= 4) return;
    const next = pin + d;
    setPin(next);
    if (next.length === 4) submit(next);
  }
  function backspace() {
    if (phase !== "confirm") return;
    setPin((p) => p.slice(0, -1));
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-3">
      <div className="bg-white rounded-2xl p-4 w-full max-w-sm space-y-3 max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-slate-800 text-sm">{t("staff.persona.transfer.title")}</h3>
          <button onClick={onClose} aria-label="ปิด" className="-m-2 flex h-11 w-11 items-center justify-center rounded-full text-lg leading-none text-slate-400 hover:bg-slate-50 hover:text-slate-600">✕</button>
        </div>

        {phase === "success" ? (
          <div className="bg-emerald-50 border border-emerald-200 rounded-2xl py-6 text-center">
            <div className="text-emerald-800 font-bold">
              {t("staff.persona.transfer.success", { branch: target?.name ?? "" })}
            </div>
          </div>
        ) : phase === "pick" ? (
          <>
            <p className="text-sm text-slate-600">{t("staff.persona.transfer.pickPrompt")}</p>
            <div className="space-y-2">
              {targets.map((tg) => (
                <button
                  key={tg.id}
                  onClick={() => choose(tg)}
                  className="w-full text-left px-4 py-3 rounded-xl border border-slate-200 hover:border-sky-400 hover:bg-sky-50 transition font-medium text-slate-800 active:scale-[.99]"
                >
                  {tg.name}
                </button>
              ))}
            </div>
            <button onClick={onClose} className="btn-sm is-ghost !min-h-[44px] w-full">
              {t("common.cancel")}
            </button>
          </>
        ) : (
          <>
            {/* Warning — what changes after the transfer */}
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 leading-relaxed">
              {t("staff.persona.transfer.warning", { branch: target?.name ?? "" })}
            </div>

            {/* Anti-cheat gates for the destination */}
            {(geofenceEnabled || qrEnabled || selfieEnabled) && (
              <div className="flex flex-col items-center gap-1.5">
                {geofenceEnabled && (
                  <GateChip
                    tone={inZone === false ? "error" : inZone === true ? "ready" : "pending"}
                    label={
                      inZone === false ? t("staff.persona.gps.outOfRange")
                        : inZone === true ? t("staff.persona.gps.ready")
                        : (gpsStatus ?? t("staff.persona.gps.waitingForLocation"))
                    }
                    actionLabel={inZone === true ? null : t("staff.persona.gps.retry")}
                    onAction={captureGps}
                  />
                )}
                {qrEnabled && (
                  <GateChip
                    tone={qrToken ? "ready" : "pending"}
                    label={qrToken ? t("staff.persona.qr.ready") : (qrError ?? t("staff.persona.qr.scanPrompt"))}
                    actionLabel={qrToken ? t("staff.persona.qr.rescan") : t("staff.persona.qr.openScanner")}
                    onAction={() => { setQrError(null); setShowQrScanner(true); }}
                  />
                )}
                {selfieEnabled && (
                  <>
                    <GateChip
                      tone={selfie ? "ready" : "pending"}
                      label={selfieBusy ? "กำลังเตรียมรูป…" : selfie ? "ถ่ายเซลฟี่แล้ว" : "ถ่ายเซลฟี่เพื่อยืนยันตัวตน"}
                      actionLabel={selfieBusy ? null : selfie ? "ถ่ายใหม่" : "ถ่ายเซลฟี่"}
                      onAction={() => document.getElementById("transfer-selfie-input")?.click()}
                    />
                    <input
                      id="transfer-selfie-input"
                      type="file"
                      accept="image/*"
                      capture="user"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (!file) return;
                        setSelfieBusy(true);
                        try { setSelfie(await selfieToDataUrl(file)); }
                        catch { setErrorMsg("ถ่ายเซลฟี่ไม่สำเร็จ ลองใหม่"); }
                        finally { setSelfieBusy(false); }
                      }}
                    />
                  </>
                )}
              </div>
            )}

            <div className="text-sm text-slate-600 text-center">{t("staff.persona.transfer.pinPrompt")}</div>
            <div className="flex justify-center gap-3">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className={`w-3.5 h-3.5 rounded-full border-2 ${i < pin.length ? "bg-brand border-brand" : "border-slate-300"}`} />
              ))}
            </div>
            {errorMsg && <div className="text-red-600 text-sm font-medium text-center">{errorMsg}</div>}
            <Keypad onDigit={pressDigit} onBackspace={backspace} disabled={phase !== "confirm" || !gatesReady} variant="light" />
            {!gatesReady && (
              <p className="text-xs text-amber-700 text-center">{t("staff.persona.gatesPending")}</p>
            )}
            <button
              onClick={() => { setTarget(null); setPhase("pick"); setPin(""); setErrorMsg(null); }}
              disabled={phase === "saving"}
              className="w-full py-2 text-sm text-slate-500 hover:text-slate-700"
            >
              {t("common.back")}
            </button>
          </>
        )}

        {showQrScanner && (
          <QrScannerModal
            onScanned={(token) => { setQrToken(token); setShowQrScanner(false); setQrError(null); }}
            onClose={() => setShowQrScanner(false)}
            onError={(msg) => setQrError(msg)}
          />
        )}
      </div>
    </div>
  );
}

// ── ขอ OT วันหยุด / โดนเรียกเข้างานวันหยุด (owner 2026-08-03) ──────────────
// Shown when the staff has no rostered shift today. They file an OT request for
// today (until-time); once it exists the clock route + UI let them clock in, and
// pay for the day is released when an admin approves the request.
function HolidayOtRequest({ todayBkk, onDone }: { todayBkk: string; onDone: () => void }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const [until, setUntil] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(until)) {
      setErr("กรุณาระบุเวลาที่คาดว่าจะทำถึง");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(apiUrl("/api/persona/ot-requests"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ work_date: todayBkk, requested_until: until, reason: "ถูกเรียกเข้างานวันหยุด" })
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j?.ok) onDone();
      else setErr(humanizeApiError(j, t("common.error")));
    } catch {
      setErr(t("common.error"));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-block text-sm font-bold bg-amber-500 hover:bg-amber-600 text-white px-4 py-2 rounded-full active:scale-95 transition"
      >
        โดนเรียกเข้างานวันหยุด — ขออนุมัติค่าล่วงเวลา
      </button>
    );
  }
  return (
    <div className="space-y-2 text-left bg-white rounded-lg border border-amber-200 p-3">
      <p className="text-xs text-slate-600">
        โดนเรียกมาทำงานวันหยุด — ระบุเวลาที่คาดว่าจะทำถึง แล้วส่งขออนุมัติ จากนั้นกดเข้างานได้เลย
        (ค่าตอบแทนจ่ายเมื่อหัวหน้าอนุมัติ)
      </p>
      <label className="text-xs text-slate-600">ทำงานถึงเวลา (โดยประมาณ)</label>
      <input
        type="time"
        value={until}
        onChange={(e) => setUntil(e.target.value)}
        className="input text-center text-lg"
      />
      {err && <p className="text-rose-600 text-sm">{err}</p>}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => { setOpen(false); setErr(null); }}
          disabled={busy}
          className="py-2 rounded-lg bg-white border border-slate-300 text-slate-700 text-sm font-medium disabled:opacity-50"
        >
          {t("common.cancel")}
        </button>
        <button
          type="button"
          onClick={submit}
          disabled={busy}
          className="py-2 rounded-full bg-amber-500 hover:bg-amber-600 text-white text-sm font-bold disabled:opacity-50"
        >
          {busy ? "กำลังส่ง…" : "ส่งขออนุมัติ"}
        </button>
      </div>
    </div>
  );
}

// ── PIN setup form ───────────────────────────────────────────────────
function PinSetup({ onDone }: { onDone: () => void }) {
  const { t } = useLang();
  const [step, setStep] = useState<"enter" | "confirm">("enter");
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function pressDigit(d: string) {
    if (busy) return;
    if (step === "enter") {
      if (pin.length >= 4) return;
      const next = pin + d;
      setPin(next);
      if (next.length === 4) {
        setStep("confirm");
        setErr(null);
      }
    } else {
      if (confirmPin.length >= 4) return;
      const next = confirmPin + d;
      setConfirmPin(next);
      if (next.length === 4) {
        if (next !== pin) {
          setErr(t("staff.persona.setupPin.mismatch"));
          setPin("");
          setConfirmPin("");
          setStep("enter");
        } else {
          save(next);
        }
      }
    }
  }
  function backspace() {
    if (step === "enter") setPin((p) => p.slice(0, -1));
    else setConfirmPin((p) => p.slice(0, -1));
  }

  async function save(p: string) {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(apiUrl("/api/persona/set-pin"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: p })
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setErr(humanizeApiError(j, t("common.error")));
        setPin("");
        setConfirmPin("");
        setStep("enter");
        return;
      }
      onDone();
    } catch {
      setErr(t("common.error"));
    } finally {
      setBusy(false);
    }
  }

  const currentLen = step === "enter" ? pin.length : confirmPin.length;

  return (
    <div className="card text-center">
      <h2 className="text-lg font-bold text-slate-800">{t("staff.persona.setupPin.title")}</h2>
      <p className="text-sm text-slate-500 mt-1">{t("staff.persona.setupPin.subtitle")}</p>
      <div className="mt-6 mb-3">
        <div className="text-xs text-slate-500 mb-2">
          {step === "enter" ? t("staff.persona.setupPin.enter") : t("staff.persona.setupPin.confirm")}
        </div>
        <div className="flex justify-center gap-3">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className={`w-3.5 h-3.5 rounded-full border-2 ${
                i < currentLen ? "bg-brand border-brand" : "border-slate-300"
              }`}
            />
          ))}
        </div>
      </div>
      {err && <div className="text-red-600 text-sm mb-3">{err}</div>}
      <Keypad onDigit={pressDigit} onBackspace={backspace} disabled={busy} variant="light" />
    </div>
  );
}

function Keypad({
  onDigit, onBackspace, disabled, variant
}: {
  onDigit: (d: string) => void;
  onBackspace: () => void;
  disabled: boolean;
  variant: "light" | "dark";
}) {
  const rows: Array<Array<string | null>> = [
    ["1", "2", "3"],
    ["4", "5", "6"],
    ["7", "8", "9"],
    [null, "0", "⌫"]
  ];
  const baseDigit = variant === "dark"
    ? "bg-white/[.1] text-white hover:bg-white/[.18]"
    : "bg-slate-100 text-slate-800 hover:bg-slate-200";
  const baseDel = variant === "dark"
    ? "bg-white/[.06] text-white/60 hover:bg-white/[.1]"
    : "bg-slate-50 text-slate-500 hover:bg-slate-100";
  return (
    <div className="grid grid-cols-3 gap-2.5 max-w-[280px] mx-auto">
      {rows.flat().map((k, i) => {
        if (k === null) return <div key={i} />;
        const isDel = k === "⌫";
        return (
          <button
            key={i}
            type="button"
            disabled={disabled}
            onClick={() => (isDel ? onBackspace() : onDigit(k))}
            className={`h-14 rounded-xl text-xl font-light transition active:scale-95 ${
              isDel ? baseDel : baseDigit
            } ${disabled ? "opacity-50" : ""}`}
          >
            {k}
          </button>
        );
      })}
    </div>
  );
}

function computeTotalMinutes(entries: TimeEntry[]): number {
  const sorted = entries.slice().sort((a, b) => a.ts.localeCompare(b.ts));
  let total = 0;
  let lastIn: number | null = null;
  for (const e of sorted) {
    if (e.type === "in") lastIn = new Date(e.ts).getTime();
    else if (e.type === "out" && lastIn !== null) {
      total += Math.floor((new Date(e.ts).getTime() - lastIn) / 60000);
      lastIn = null;
    }
  }
  return Math.max(0, total);
}
