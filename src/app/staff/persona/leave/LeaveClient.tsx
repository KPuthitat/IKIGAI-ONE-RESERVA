"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import { humanizeApiError } from "@/lib/error-messages";
import { useLang } from "@/lib/LangProvider";
import type { LeaveType, QuotaInfo, PublicHoliday } from "@/lib/leave-types";
import { useConfirm } from "@/app/components/useConfirm";
import Switch from "@/app/components/Switch";
import ActionBar from "@/app/components/ActionBar";
import Mascot from "@/app/components/Mascot";

export type { LeaveType };
export type LeaveStatus = "pending" | "approved" | "rejected" | "cancelled" | "revision_requested";

export type LeaveRow = {
  id: number;
  type: LeaveType;
  date_from: string;
  date_to: string;
  days: number;
  hours: number | null;
  reason: string | null;
  evidence_filename: string | null;
  status: LeaveStatus;
  decided_by: number | null;
  decided_at: string | null;
  decision_note: string | null;
  created_by: number | null;
  created_at: string;
  is_special_request?: number;
  replaces_id?: number | null;
  resubmitted_as_id?: number | null;
  ref_no?: string | null;                  // เลขอ้างอิง YYYYMMDDxx
  replaces_ref_no?: string | null;          // ref ของคำขอที่ถูกแก้
  resubmitted_as_ref_no?: string | null;    // ref ของคำขอใหม่ที่แก้ไปแล้ว
};

// Map: which leave types require attached evidence?
// (mirror ของ leave_types.requires_evidence — keep in sync กับ db.ts seed)
const TYPES_REQUIRE_EVIDENCE = new Set<LeaveType>([
  "sick", "pt_emergency", "maternity", "sterilization", "ordination", "military"
]);

// Types that may be BACKDATED (no pre-approval needed — you can't notify a
// sudden illness in advance). Mirrors leave_types.requires_pre_approval=0.
// Server enforces a 14-day window; keep BACKDATE_DAYS in sync with it.
const TYPES_ALLOW_BACKDATE = new Set<LeaveType>(["sick", "pt_emergency"]);
const BACKDATE_DAYS = 14;
function backdateMinStr(): string {
  return new Date(Date.now() + 7 * 3600_000 - BACKDATE_DAYS * 86_400_000)
    .toISOString().slice(0, 10);
}

// Format ชั่วโมงเป็น "X วัน Y ชม." หรือ "X วัน" หรือ "Y ชม." (ไม่ใช้ทศนิยม)
function fmtRemaining(remainingDaysDecimal: number, t: (k: any) => string): string {
  const totalH = Math.round(remainingDaysDecimal * 8 * 2) / 2;
  const fullDays = Math.floor(totalH / 8);
  const restH = Math.round(totalH - fullDays * 8);
  if (fullDays > 0 && restH > 0) {
    return t("staff.persona.leave.daysAndHours")
      .replace("{d}", String(fullDays))
      .replace("{h}", String(restH));
  }
  if (fullDays > 0) return t("staff.persona.leave.daysOnly").replace("{d}", String(fullDays));
  return t("staff.persona.leave.hoursOnly").replace("{h}", String(restH));
}

function clientComputeStretch(from: string, to: string, holidayMap: Map<string, PublicHoliday>) {
  const fMs = new Date(`${from}T00:00:00Z`).getTime();
  const tMs = new Date(`${to}T00:00:00Z`).getTime();
  const leaveDays = Math.max(1, Math.floor((tMs - fMs) / 86400000) + 1);
  const addDays = (d: string, n: number) => {
    const x = new Date(`${d}T00:00:00Z`);
    x.setUTCDate(x.getUTCDate() + n);
    return x.toISOString().slice(0, 10);
  };
  const prepended: PublicHoliday[] = [];
  let cur = addDays(from, -1);
  while (holidayMap.has(cur)) { prepended.unshift(holidayMap.get(cur)!); cur = addDays(cur, -1); }
  const appended: PublicHoliday[] = [];
  cur = addDays(to, 1);
  while (holidayMap.has(cur)) { appended.push(holidayMap.get(cur)!); cur = addDays(cur, 1); }
  return { leaveDays, prepended, appended, totalConsecutive: leaveDays + prepended.length + appended.length };
}

function todayBkkStr(): string {
  return new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
function daysBetween(from: string, to: string): number {
  const f = new Date(`${from}T00:00:00Z`).getTime();
  const t = new Date(`${to}T00:00:00Z`).getTime();
  return Math.max(1, Math.floor((t - f) / 86400000) + 1);
}

export default function LeaveClient({
  eligibleTypes,
  quotas,
  requests,
  holidays,
  yearsOfService,
  longLeaveCount,
  weeklyOffDays,
  userGenderSet,
  userEmploymentSet
}: {
  eligibleTypes: LeaveType[];
  quotas: QuotaInfo[];
  requests: LeaveRow[];
  holidays: PublicHoliday[];
  yearsOfService: number | null;
  longLeaveCount: number;
  weeklyOffDays: string | null;       // CSV "1,2" of weekday digits
  userGenderSet: boolean;
  userEmploymentSet: boolean;
}) {
  // Parse CSV → Set once
  const weeklyOffSet = useMemo(() => {
    const s = new Set<number>();
    if (!weeklyOffDays) return s;
    for (const tok of weeklyOffDays.split(",")) {
      const n = Number(tok.trim());
      if (Number.isInteger(n) && n >= 0 && n <= 6) s.add(n);
    }
    return s;
  }, [weeklyOffDays]);
  const router = useRouter();
  const { t, formatDate, lang } = useLang();
  const [pending, startTransition] = useTransition();
  const { confirm, alert, ConfirmDialog } = useConfirm();

  const holidayMap = useMemo(
    () => new Map(holidays.map((h) => [h.date, h])),
    [holidays]
  );

  const [formOpen, setFormOpen] = useState(false);
  const tomorrow = new Date(Date.now() + 86400_000 + 7 * 60 * 60 * 1000)
    .toISOString().slice(0, 10);

  const [type, setType] = useState<LeaveType>(eligibleTypes[0] ?? "sick");
  const [from, setFrom] = useState(tomorrow);
  const [to, setTo] = useState(tomorrow);
  const [usePartial, setUsePartial] = useState(false);
  // Phase 1F.4: ลาเป็นชั่วโมง — ระบุเวลาเริ่ม-สิ้นสุด แล้วระบบคำนวณ hours
  const [partialStart, setPartialStart] = useState<string>("09:00");
  const [partialEnd, setPartialEnd] = useState<string>("12:00");
  // Lunch break ของพนักงาน (เพื่อหักออกจากชั่วโมงลา) — มาตรฐาน 12:00-13:00
  const STAFF_LUNCH_START = 12 * 60;
  const STAFF_LUNCH_END = 13 * 60;
  const [reason, setReason] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [isSpecial, setIsSpecial] = useState(false);
  // ตำแหน่งงานค่าตอบแทนพิเศษ inside the leave (owner 2026-12-20): each day needs a named substitute or "ask the supervisor".
  type DutyDay = { dayId: number; date: string; positionName: string; candidates: Array<{ id: number; name: string }> };
  const [dutyDays, setDutyDays] = useState<DutyDay[]>([]);
  const [dutyChoice, setDutyChoice] = useState<Record<number, string>>({});   // dayId -> "" | "ask" | userId
  const [busy, setBusy] = useState(false);
  const [sentFlash, setSentFlash] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Phase 1C v9 — ลิงก์คำขอใหม่กลับไปที่ revision_requested เดิม
  const [revisingId, setRevisingId] = useState<number | null>(null);

  const fullDays = daysBetween(from, to);
  const evidenceRequired = TYPES_REQUIRE_EVIDENCE.has(type);
  const allowBackdate = TYPES_ALLOW_BACKDATE.has(type);

  // คำนวณชั่วโมงลา (จากช่วงเวลา) − หักช่วงพักกลางวันที่ทับกัน
  const hours = useMemo(() => {
    if (!usePartial || from !== to) return 0;
    const [sh, sm] = partialStart.split(":").map(Number);
    const [eh, em] = partialEnd.split(":").map(Number);
    if (isNaN(sh) || isNaN(eh)) return 0;
    const startM = sh * 60 + sm;
    const endM = eh * 60 + em;
    if (endM <= startM) return 0;
    let totalMin = endM - startM;
    // หัก overlap กับ lunch break
    const overlapStart = Math.max(startM, STAFF_LUNCH_START);
    const overlapEnd = Math.min(endM, STAFF_LUNCH_END);
    if (overlapEnd > overlapStart) totalMin -= (overlapEnd - overlapStart);
    return Math.max(0, +(totalMin / 60).toFixed(1));
  }, [usePartial, from, to, partialStart, partialEnd]);

  // Quota check — ถ้าเหลือไม่เต็มวัน ห้ามขอเต็มวัน (Phase 1C v4 #7)
  const matchedQuota = quotas.find((q) => q.type === type);
  const isFullDayRequest = !(usePartial && from === to);
  const remainingHoursInQuota = matchedQuota?.remaining != null ? matchedQuota.remaining * 8 : null;
  const remainingHasFraction =
    remainingHoursInQuota != null && remainingHoursInQuota > 0 && remainingHoursInQuota < 8;
  const fullDayBlockedByFraction = isFullDayRequest && remainingHasFraction;

  // Stretch analysis (เฉพาะ personal/annual)
  const isLongLeaveType = type === "personal" || type === "annual";
  const stretch = useMemo(
    () => isLongLeaveType ? clientComputeStretch(from, to, holidayMap) : null,
    [isLongLeaveType, from, to, holidayMap]
  );
  const advanceDays = Math.floor(
    (new Date(`${from}T00:00:00Z`).getTime() - new Date(`${todayBkkStr()}T00:00:00Z`).getTime()) / 86400000
  );
  const annualNeedsYos = type === "annual" && (yearsOfService == null || yearsOfService < 1);

  // Phase 1C v7: weekly_off_day check ใช้กับ "ทุกประเภทการลา" (รวม sick)
  // เสาร์/อาทิตย์ + วันหยุดนักขัตฤกษ์ ใช้เฉพาะ personal/annual
  const weekendDates: string[] = useMemo(() => {
    if (!isLongLeaveType) return [];
    const out: string[] = [];
    const start = new Date(`${from}T00:00:00Z`);
    const end = new Date(`${to}T00:00:00Z`);
    for (const d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      const dow = d.getUTCDay();
      if (dow === 0 || dow === 6) out.push(d.toISOString().slice(0, 10));
    }
    return out;
  }, [isLongLeaveType, from, to]);
  const onUserOffDay: string[] = useMemo(() => {
    if (weeklyOffSet.size === 0) return [];
    const out: string[] = [];
    const start = new Date(`${from}T00:00:00Z`);
    const end = new Date(`${to}T00:00:00Z`);
    for (const d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      if (weeklyOffSet.has(d.getUTCDay())) out.push(d.toISOString().slice(0, 10));
    }
    return out;
  }, [from, to, weeklyOffSet]);
  // วันหยุดนักขัตฤกษ์ในช่วงลา (ไม่นับ is_workday=1 เช่น Labor Day)
  const onPublicHoliday: string[] = useMemo(() => {
    if (!isLongLeaveType) return [];
    const out: string[] = [];
    const start = new Date(`${from}T00:00:00Z`);
    const end = new Date(`${to}T00:00:00Z`);
    for (const d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      const ds = d.toISOString().slice(0, 10);
      const h = holidayMap.get(ds);
      if (h && !h.is_workday) out.push(ds);
    }
    return out;
  }, [isLongLeaveType, from, to, holidayMap]);
  // Labor Day (is_workday=1) ที่ตรงในช่วงลา — แสดง note ทุกครั้ง
  const onWorkdayHoliday: PublicHoliday[] = useMemo(() => {
    const out: PublicHoliday[] = [];
    const start = new Date(`${from}T00:00:00Z`);
    const end = new Date(`${to}T00:00:00Z`);
    for (const d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      const ds = d.toISOString().slice(0, 10);
      const h = holidayMap.get(ds);
      if (h && h.is_workday) out.push(h);
    }
    return out;
  }, [from, to, holidayMap]);

  // Phase 1C v8: หัก off-day อัตโนมัติ → ไม่นับเป็นวันลา
  // hard block เฉพาะกรณีที่ทุกวันที่เลือก = off-day ทั้งหมด (เช่น เลือกวันเดียวที่เป็น off-day)
  const adjustedFullDays = Math.max(0, fullDays - onUserOffDay.length);
  const hardBlockedByOffDay = onUserOffDay.length > 0 && adjustedFullDays === 0;
  const hasOffDayDeduction = onUserOffDay.length > 0 && adjustedFullDays > 0;
  const computedDays = usePartial && from === to ? +(hours / 8).toFixed(2) : adjustedFullDays;

  // Special-track required (override ได้) — Phase 1C v8: off-day ไม่ block แล้ว
  const specialTrackRequired: boolean = Boolean(!hardBlockedByOffDay && !annualNeedsYos && isLongLeaveType && stretch && (
    stretch.totalConsecutive > 3 ||
    longLeaveCount >= 2 ||
    advanceDays < 7 ||
    weekendDates.length > 0 ||           // เสาร์/อาทิตย์
    onPublicHoliday.length > 0           // วันหยุดนักขัตฤกษ์
  ));

  useEffect(() => {
    if (!formOpen || !from || !to || from > to) { setDutyDays([]); return; }
    let live = true;
    fetch(apiUrl(`/api/persona/leave/duty-days?from=${from}&to=${to}`))
      .then((r) => r.json()).then((j) => { if (live) setDutyDays(Array.isArray(j.days) ? j.days : []); })
      .catch(() => { if (live) setDutyDays([]); });
    return () => { live = false; };
  }, [formOpen, from, to]);

  function reset() {
    setDutyDays([]); setDutyChoice({});
    setType(eligibleTypes[0] ?? "sick");
    setFrom(tomorrow);
    setTo(tomorrow);
    setUsePartial(false);
    setPartialStart("09:00");
    setPartialEnd("12:00");
    setReason("");
    setFile(null);
    setIsSpecial(false);
    setErr(null);
    setRevisingId(null);
  }

  function startRevise(r: LeaveRow) {
    if (eligibleTypes.includes(r.type)) {
      setType(r.type);
    }
    setFrom(r.date_from);
    setTo(r.date_to);
    if (r.hours && r.date_from === r.date_to) {
      setUsePartial(true);
      // ไม่มี start/end เก็บไว้ — ใช้ default
      setPartialStart("09:00");
      setPartialEnd("12:00");
    } else {
      setUsePartial(false);
    }
    setReason(r.reason || "");
    setFile(null);
    setIsSpecial(false);
    setErr(null);
    setRevisingId(r.id);
    setFormOpen(true);
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!reason.trim()) { setErr(t("staff.persona.leave.err.reason_required")); return; }
    if (from > to) { setErr(t("staff.persona.leave.err.dateRange")); return; }
    if (from < todayBkkStr()) {
      if (!allowBackdate) { setErr(t("staff.persona.leave.err.past_date_not_allowed")); return; }
      if (from < backdateMinStr()) { setErr(t("staff.persona.leave.err.backdate_too_old")); return; }
    }
    if (evidenceRequired && !file) { setErr(t("staff.persona.leave.err.evidenceRequired")); return; }
    if (fullDayBlockedByFraction) { setErr(t("staff.persona.leave.err.fractionalQuota")); return; }
    if (hardBlockedByOffDay) { setErr(t("staff.persona.leave.err.leave_on_weekly_off_day_not_allowed")); return; }
    if (specialTrackRequired && !isSpecial) {
      setErr(t("staff.persona.leave.err.exceeds_rules_use_special_track"));
      return;
    }

    if (dutyDays.some((d) => !dutyChoice[d.dayId])) { setErr("ในช่วงที่ลามีวันตำแหน่งงานค่าตอบแทนพิเศษ กรุณาเลือกผู้ทำงานแทนหรือกดแจ้งหัวหน้างานช่วยจัดคนให้ครบทุกวัน"); return; }

    setBusy(true);
    try {
      const fd = new FormData();
      if (dutyDays.length > 0) {
        fd.append("duty_cover", JSON.stringify(dutyDays.map((d) => ({ day_id: d.dayId, user_id: dutyChoice[d.dayId] === "ask" ? null : Number(dutyChoice[d.dayId]) }))));
      }
      fd.append("type", type);
      fd.append("date_from", from);
      fd.append("date_to", to);
      fd.append("days", String(computedDays));
      if (usePartial && from === to) fd.append("hours", String(hours));
      fd.append("reason", reason);
      if (file) fd.append("file", file);
      if (isSpecial) fd.append("is_special_request", "1");
      if (revisingId != null) fd.append("replaces_id", String(revisingId));

      const res = await fetch(apiUrl("/api/persona/leave"), { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errKey = `staff.persona.leave.err.${data.error}`;
        const translated = t(errKey as any);
        // Prefer an i18n translation; else fall back to the server's
        // human-readable `message` (e.g. approval_chain_not_configured carries
        // a Thai instruction) before ever showing a raw error code.
        setErr(translated === errKey
          ? (data.message || data.error || t("common.error"))
          : translated);
        return;
      }
      if (Array.isArray(data.duty_cover_failed) && data.duty_cover_failed.length > 0) {
        window.alert("ส่งใบลาแล้ว แต่บางวันของตำแหน่งงานพิเศษส่งเรื่องหาคนแทนไม่สำเร็จ กรุณาแจ้งหัวหน้างานให้จัดคนแทนในวันดังกล่าว");
      }
      reset();
      setFormOpen(false);
      setSentFlash(true);
      setTimeout(() => setSentFlash(false), 8000);
      startTransition(() => router.refresh());
    } catch {
      setErr(t("common.error"));
    } finally {
      setBusy(false);
    }
  }

  async function cancelRequest(id: number) {
    const ok = await confirm({
      title: t("staff.persona.leave.confirmCancelTitle"),
      body: <p>{t("staff.persona.leave.confirmCancel")}</p>,
      confirmLabel: t("common.confirm"),
      cancelLabel: t("common.back"),
      variant: "warning"
    });
    if (ok === null) return;
    const res = await fetch(apiUrl(`/api/persona/leave/${id}`), { method: "DELETE" });
    if (res.ok) startTransition(() => router.refresh());
    else {
      const j = await res.json().catch(() => ({}));
      alert({
        title: t("common.error"),
        body: <p>{humanizeApiError(j, t("common.error"))}</p>,
        variant: "danger",
        okLabel: t("common.confirm")
      });
    }
  }

  return (
    <>
      {(!userGenderSet || !userEmploymentSet) && (
        <div className="card bg-amber-50 ring-1 ring-amber-200">
          <p className="text-sm text-amber-900">{t("staff.persona.leave.profileIncomplete")}</p>
        </div>
      )}

      {/* Quota overview — แสดง "X วัน Y ชม." */}
      <div className="card">
        <h2 className="font-semibold text-slate-800 mb-3">
          {t("staff.persona.leave.quotaTitle")}
        </h2>
        {quotas.length === 0 ? (
          <p className="text-slate-500 text-sm">{t("staff.persona.leave.noEligibleTypes")}</p>
        ) : (
          <ul className="space-y-1.5">
            {quotas.map((q) => (
              <li key={q.type} className="flex items-center justify-between text-sm">
                <span className="text-slate-700">{t(`leave.type.${q.type}` as any)}</span>
                <span className="text-slate-500">
                  {q.quota == null
                    ? t("staff.persona.leave.unlimited")
                    : t("staff.persona.leave.remainingOf", {
                        remaining: fmtRemaining(q.remaining ?? 0, t),
                        quota: q.quota
                      })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {sentFlash && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 flex items-center gap-3 text-sm text-emerald-800">
          <Mascot pose="cheer" size={64} className="flex-shrink-0" />
          <span>ส่งคำขอลาแล้ว รอหัวหน้าพิจารณา</span>
        </div>
      )}

      {/* Form — collapsible */}
      <div className="card">
        <button
          type="button"
          onClick={() => setFormOpen((o) => !o)}
          disabled={eligibleTypes.length === 0}
          className="w-full flex items-center justify-between text-left disabled:opacity-50"
        >
          <span className="font-semibold text-slate-800">
            {formOpen ? t("staff.persona.leave.formTitle") : t("staff.persona.leave.newRequest")}
          </span>
          <span className="text-slate-400 text-lg">{formOpen ? "▲" : "▼"}</span>
        </button>

        {formOpen && (
          <form id="leave-form" onSubmit={submit} className="space-y-3 mt-4">
            <div>
              <label className="label">{t("staff.persona.leave.type")}</label>
              <select className="input" value={type} onChange={(e) => setType(e.target.value as LeaveType)}>
                {eligibleTypes.map((tp) => (
                  <option key={tp} value={tp}>{t(`leave.type.${tp}` as any)}</option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="min-w-0">
                <label className="label">{t("staff.persona.leave.from")}</label>
                <input
                  type="date" className="input" value={from}
                  min={allowBackdate ? backdateMinStr() : todayBkkStr()}
                  onChange={(e) => {
                    setFrom(e.target.value);
                    if (e.target.value > to) setTo(e.target.value);
                  }} required
                />
              </div>
              <div className="min-w-0">
                <label className="label">{t("staff.persona.leave.to")}</label>
                <input
                  type="date" className="input" value={to}
                  min={allowBackdate ? backdateMinStr() : from}
                  onChange={(e) => setTo(e.target.value)} required
                />
              </div>
            </div>
            {allowBackdate && (
              <p className="text-[11px] text-slate-500 -mt-1">
                ลาป่วย / ฉุกเฉิน ลงย้อนหลังได้ไม่เกิน {BACKDATE_DAYS} วัน
              </p>
            )}

            {from === to && (
              <div className="space-y-2">
                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <Switch checked={usePartial} onChange={setUsePartial} />
                  {t("staff.persona.leave.partialDay")}
                </label>
                {usePartial && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="min-w-0">
                      <label className="label">{t("staff.persona.leave.partialStart")}</label>
                      <input type="time" step={300} className="input"
                        value={partialStart}
                        onChange={(e) => setPartialStart(e.target.value)} />
                    </div>
                    <div className="min-w-0">
                      <label className="label">{t("staff.persona.leave.partialEnd")}</label>
                      <input type="time" step={300} className="input"
                        value={partialEnd}
                        onChange={(e) => setPartialEnd(e.target.value)} />
                    </div>
                    <p className="sm:col-span-2 text-xs text-slate-500">
                      {t("staff.persona.leave.partialLunchHint")}
                    </p>
                  </div>
                )}
              </div>
            )}

            <div className="text-sm text-slate-500">
              {usePartial && from === to
                ? t("staff.persona.leave.totalHours", { h: hours })
                : t("staff.persona.leave.totalDays", { n: computedDays })}
            </div>

            {fullDayBlockedByFraction && (
              <div className="text-rose-600 text-sm border border-rose-200 bg-rose-50 rounded p-2">
                {t("staff.persona.leave.err.fractionalQuota")}
              </div>
            )}

            {/* HARD BLOCK — เลือกแค่วันที่เป็น off-day ทั้งหมด */}
            {hardBlockedByOffDay && !isLongLeaveType && (
              <div className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm">
                <div className="text-rose-700 font-medium">
                  {t("staff.persona.leave.stretch.weeklyOffDayBlocked")}
                </div>
              </div>
            )}

            {/* INFO — มี off-day ในช่วงลา แต่ยังมีวันอื่นที่ต้องลา */}
            {hasOffDayDeduction && !isLongLeaveType && (
              <div className="rounded-lg border border-sky-300 bg-sky-50 p-3 text-sm text-sky-800">
                {t("staff.persona.leave.stretch.weeklyOffDayInfo", { n: onUserOffDay.length })}
              </div>
            )}

            {/* Labor Day note — แสดงเมื่อช่วงลาตรงกับ is_workday=1 holiday (any type) */}
            {onWorkdayHoliday.length > 0 && (
              <div className="rounded-lg border border-sky-300 bg-sky-50 p-3 text-xs space-y-1">
                {onWorkdayHoliday.map((h) => (
                  <div key={h.date}>
                    <span className="font-medium text-slate-800">
                      {formatDate(h.date)} — {lang === "en" ? h.name_en : h.name_th}
                    </span>
                    <p className="text-sky-800 mt-0.5">
                      {t("staff.persona.leave.laborDayNote")}
                    </p>
                  </div>
                ))}
              </div>
            )}

            {/* Stretch preview (เฉพาะ personal/annual) — แสดงเสมอเพื่อแจ้งเตือน */}
            {isLongLeaveType && stretch && (
              <div className={`rounded-lg border p-3 text-sm space-y-1.5 ${
                hardBlockedByOffDay || annualNeedsYos
                  ? "border-rose-300 bg-rose-50"
                  : specialTrackRequired
                    ? "border-amber-300 bg-amber-50"
                    : "border-emerald-300 bg-emerald-50"
              }`}>
                <div className="font-medium text-slate-800">
                  {t("staff.persona.leave.stretch.title", { n: stretch.totalConsecutive })}
                </div>
                {stretch.prepended.length + stretch.appended.length > 0 && (
                  <div className="text-xs text-slate-600">
                    {t("staff.persona.leave.stretch.includesHolidays")}:
                    <ul className="list-disc list-inside mt-0.5">
                      {[...stretch.prepended, ...stretch.appended].map((h) => (
                        <li key={h.date}>
                          {formatDate(h.date)} — {lang === "en" ? h.name_en : h.name_th}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <ul className="text-xs space-y-0.5 pt-1">
                  <li className={stretch.totalConsecutive <= 3 ? "text-emerald-700" : "text-amber-700"}>
                    {stretch.totalConsecutive <= 3 ? "✓" : "⚠"}{" "}
                    {t("staff.persona.leave.stretch.consecutiveCheck", { n: stretch.totalConsecutive })}
                  </li>
                  <li className={longLeaveCount < 2 ? "text-emerald-700" : "text-amber-700"}>
                    {longLeaveCount < 2 ? "✓" : "⚠"}{" "}
                    {t("staff.persona.leave.stretch.usageCheck", { used: longLeaveCount })}
                  </li>
                  {/* Phase 1C v5 #12 — ลากิจ < 7 วัน แสดงเตือนเสมอ (ไม่ silent) */}
                  <li className={advanceDays >= 7 ? "text-emerald-700" : "text-amber-700"}>
                    {advanceDays >= 7 ? "✓" : "⚠"}{" "}
                    {t("staff.persona.leave.stretch.advanceCheck", { n: advanceDays })}
                  </li>
                  {/* Phase 1C v6 — เสาร์/อาทิตย์ + วันหยุดนักขัตฤกษ์ (special track) */}
                  {weekendDates.length > 0 && (
                    <li className="text-amber-700">
                      {t("staff.persona.leave.stretch.weekendWarning", { n: weekendDates.length })}
                    </li>
                  )}
                  {onPublicHoliday.length > 0 && (
                    <li className="text-amber-700">
                      {t("staff.persona.leave.stretch.publicHolidayWarning", { n: onPublicHoliday.length })}
                    </li>
                  )}
                  {/* Off-day: hard block ถ้าเลือกแค่ off-day, info ถ้ามีวันอื่นด้วย */}
                  {hardBlockedByOffDay && (
                    <li className="text-rose-700 font-medium">
                      {t("staff.persona.leave.stretch.weeklyOffDayBlocked")}
                    </li>
                  )}
                  {hasOffDayDeduction && (
                    <li className="text-sky-700">
                      {t("staff.persona.leave.stretch.weeklyOffDayInfo", { n: onUserOffDay.length })}
                    </li>
                  )}
                  {annualNeedsYos && (
                    <li className="text-rose-700 font-medium">
                      ✗ {t("staff.persona.leave.stretch.annualYosFail", {
                        yos: yearsOfService != null ? yearsOfService.toFixed(1) : "—"
                      })}
                    </li>
                  )}
                </ul>
                {/* Status banner — แสดงเฉพาะเมื่อต้อง action จริง (ไม่ซ้ำกับ ✗ ที่อยู่ในรายการแล้ว) */}
                {(annualNeedsYos || specialTrackRequired || (!hardBlockedByOffDay && stretch.totalConsecutive > 1)) && (
                  <div className="pt-1.5 text-xs font-medium border-t border-slate-200/50 mt-2">
                    {annualNeedsYos
                      ? <span className="text-rose-700">{t("staff.persona.leave.stretch.statusBlocked")}</span>
                      : specialTrackRequired
                        ? <span className="text-amber-700">{t("staff.persona.leave.stretch.statusSpecialApproval")}</span>
                        : <span className="text-emerald-700">{t("staff.persona.leave.stretch.statusSelfService")}</span>}
                  </div>
                )}
              </div>
            )}

            {/* Reason mandatory (Phase 1C v4 #5) */}
            <div>
              <label className="label">
                {t("staff.persona.leave.reason")}
                <span className="text-rose-500 ml-1">*</span>
              </label>
              <textarea
                className="input min-h-[80px]"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={t(`staff.persona.leave.reasonPlaceholder.${type}` as any) === `staff.persona.leave.reasonPlaceholder.${type}`
                  ? t("staff.persona.leave.reasonPlaceholder")
                  : t(`staff.persona.leave.reasonPlaceholder.${type}` as any)}
                maxLength={500}
                required
              />
            </div>

            {/* Evidence — required ตามประเภท */}
            <div>
              <label className="label">
                {t("staff.persona.leave.evidence")}
                {evidenceRequired
                  ? <span className="text-rose-500 ml-1">*</span>
                  : <span className="text-slate-400 ml-1 text-xs">{t("staff.persona.leave.optional")}</span>}
              </label>
              <input
                type="file" accept="image/*,application/pdf"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="input file:mr-2 file:px-2 file:py-1 file:rounded file:border-0 file:bg-slate-200 file:text-slate-700"
                required={evidenceRequired}
              />
              <p className="text-xs text-slate-500 mt-1 whitespace-pre-line">
                {t(`staff.persona.leave.evidence.hint.${type}` as any)}
              </p>
              <p className="text-xs text-slate-400 mt-0.5">
                {t("staff.persona.leave.evidenceFormat")}
              </p>
            </div>

            {/* Special track checkbox — แสดงเฉพาะกรณีต้องใช้ */}
            {specialTrackRequired && (
              <div className="border-2 border-amber-400 bg-amber-50 rounded-lg p-3">
                <label className="flex items-start gap-2 text-sm cursor-pointer">
                  <span className="mt-0.5">
                    <Switch checked={isSpecial} onChange={setIsSpecial} />
                  </span>
                  <div>
                    <div className="font-medium text-amber-900">
                      {t("staff.persona.leave.specialTrack.title")}
                    </div>
                    <div className="text-xs text-amber-800 mt-1">
                      {t("staff.persona.leave.specialTrack.description")}
                    </div>
                  </div>
                </label>
              </div>
            )}

            {dutyDays.length > 0 && (
              <div className="rounded-2xl border-2 border-violet-300 bg-violet-50 p-3 space-y-3">
                <div>
                  <div className="font-semibold text-violet-900 text-sm">ตำแหน่งงานค่าตอบแทนพิเศษในช่วงที่ลา</div>
                  <p className="text-xs text-violet-800 mt-1">คุณมีวันปฏิบัติงานตำแหน่งพิเศษในช่วงที่ลา ต้องมีคนทำแทนทุกวัน เลือกชื่อผู้ทำแทนถ้าหาได้ ถ้าหาไม่ได้ให้กดแจ้งหัวหน้างานช่วยจัดคนให้ ผู้ทำแทนจะมีผลเมื่อใบลาได้รับอนุมัติ</p>
                </div>
                {dutyDays.map((d) => {
                  const v = dutyChoice[d.dayId] ?? "";
                  return (
                    <div key={d.dayId} className="rounded-xl bg-white border border-violet-200 p-2.5 space-y-2">
                      <div className="text-sm"><b>{d.positionName}</b> · {d.date.slice(8, 10)}/{d.date.slice(5, 7)}/{d.date.slice(0, 4)}</div>
                      <select className="input text-sm" value={v === "ask" ? "" : v} onChange={(e) => setDutyChoice((p) => ({ ...p, [d.dayId]: e.target.value }))} disabled={v === "ask"}>
                        <option value="">เลือกชื่อผู้ทำแทน</option>
                        {d.candidates.map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
                      </select>
                      {d.candidates.length === 0 && v !== "ask" && <p className="text-[11px] text-amber-700">ยังไม่มีผู้ที่ทำแทนวันนี้ได้ (ต้องมีกะในตารางวันนั้นและไม่ได้ลา)</p>}
                      {v === "ask" ? (
                        <div className="flex items-center justify-between gap-2 text-xs text-violet-900">
                          <span>จะแจ้งหัวหน้างานให้ช่วยจัดคนทำแทนวันนี้</span>
                          <button type="button" className="btn-secondary btn-sm" onClick={() => setDutyChoice((p) => ({ ...p, [d.dayId]: "" }))}>เปลี่ยนใจ</button>
                        </div>
                      ) : (
                        <button type="button" className="btn-secondary w-full" onClick={() => setDutyChoice((p) => ({ ...p, [d.dayId]: "ask" }))}>แจ้งหัวหน้างานช่วยจัดคนให้</button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {err && <div className="text-rose-600 text-sm">{err}</div>}

            {/* Submit / cancel live in the sticky bottom bar (portal), tied to the form by id. */}
            <ActionBar>
              <button type="button" onClick={() => { setFormOpen(false); reset(); }} className="btn-secondary">
                {t("common.cancel")}
              </button>
              <button
                type="submit" form="leave-form"
                className="btn-primary"
                disabled={busy || hardBlockedByOffDay || annualNeedsYos || fullDayBlockedByFraction || (specialTrackRequired && !isSpecial)}
              >
                {busy ? t("common.submitting") : t("staff.persona.leave.submit")}
              </button>
            </ActionBar>
          </form>
        )}
      </div>

      {/* My requests */}
      <div className="card">
        <h2 className="font-semibold text-slate-800 mb-3">
          {t("staff.persona.leave.historyTitle")}
        </h2>
        {requests.length === 0 ? (
          <p className="text-slate-500 text-sm py-4 text-center">
            {t("staff.persona.leave.empty")}
          </p>
        ) : (
          <ul className="space-y-3">
            {requests.map((r) => (
              <li key={r.id} className="border-b last:border-0 border-slate-100 pb-3">
                <div className="flex justify-between items-start gap-2">
                  <div className="flex-1">
                    {r.ref_no && (
                      <div className="text-xs text-slate-400 font-mono mb-0.5">#{r.ref_no}</div>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-slate-800">
                        {t(`leave.type.${r.type}` as any)}
                      </span>
                      <StatusBadge status={r.status} />
                      {r.is_special_request === 1 && (
                        <span className="text-xs px-2 py-0.5 rounded font-medium bg-violet-100 text-violet-700">
                          {t("staff.persona.leave.specialBadge")}
                        </span>
                      )}
                      {(r.resubmitted_as_ref_no || r.resubmitted_as_id) && (
                        <span className="text-xs px-2 py-0.5 rounded font-medium bg-emerald-100 text-emerald-700">
                          {t("staff.persona.leave.resubmittedAs", { id: r.resubmitted_as_ref_no ?? r.resubmitted_as_id ?? "" })}
                        </span>
                      )}
                      {(r.replaces_ref_no || r.replaces_id) && (
                        <span className="text-xs px-2 py-0.5 rounded font-medium bg-sky-100 text-sky-700">
                          {t("staff.persona.leave.editedFrom", { id: r.replaces_ref_no ?? r.replaces_id ?? "" })}
                        </span>
                      )}
                    </div>
                    <div className="text-sm text-slate-600 mt-0.5">
                      {r.date_from === r.date_to
                        ? formatDate(r.date_from)
                        : `${formatDate(r.date_from)} → ${formatDate(r.date_to)}`}
                      <span className="ml-2 text-slate-400">
                        ({r.hours
                          ? t("staff.persona.leave.hoursShort", { h: r.hours })
                          : t("staff.persona.leave.daysShort", { n: r.days })})
                      </span>
                    </div>
                    {r.reason && (
                      <div className="text-xs text-slate-500 mt-1 italic">"{r.reason}"</div>
                    )}
                    {r.evidence_filename && (
                      <a
                        href={apiUrl(`/api/persona/leave/${r.id}/attachment`)}
                        target="_blank" rel="noopener"
                        className="btn-sm is-ghost !min-h-[36px] mt-1"
                      >
                        {t("staff.persona.leave.viewEvidence")}
                      </a>
                    )}
                    {r.decision_note && (
                      <div className="text-xs text-slate-600 mt-1 bg-slate-50 px-2 py-1 rounded">
                        <span className="font-medium">{t("staff.persona.leave.adminNote")}:</span> {r.decision_note}
                      </div>
                    )}
                  </div>
                  <div className="flex flex-col gap-1 items-end">
                    {r.status === "revision_requested" && !r.resubmitted_as_id && (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => startRevise(r)}
                        className="btn-sm !min-h-[40px] !border-transparent !bg-orange-500 !px-3 !text-white hover:!bg-orange-600"
                      >
                        {t("staff.persona.leave.editAndResubmit")}
                      </button>
                    )}
                    {(r.status === "pending" || (r.status === "revision_requested" && !r.resubmitted_as_id)) && (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => cancelRequest(r.id)}
                        className="btn-sm is-ghost !min-h-[40px] !text-rose-600"
                      >
                        {t("staff.persona.leave.cancel")}
                      </button>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {ConfirmDialog}
    </>
  );
}

function StatusBadge({ status }: { status: LeaveStatus }) {
  const { t } = useLang();
  const cls: Record<LeaveStatus, string> = {
    pending: "tag-warn",
    approved: "tag-ok",
    rejected: "tag-bad",
    cancelled: "tag-mute",
    revision_requested: "tag-warn"
  };
  return (
    <span className={`tag ${cls[status]}`}>
      {t(`leave.status.${status}` as any)}
    </span>
  );
}
