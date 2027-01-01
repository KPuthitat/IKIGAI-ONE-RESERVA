"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import { humanizeApiError } from "@/lib/error-messages";
import { useLang } from "@/lib/LangProvider";
import { ALL_LEAVE_TYPES, type LeaveType } from "@/lib/leave-types";
import type { LeaveStatus } from "@/app/staff/persona/leave/LeaveClient";
import { useConfirm } from "@/app/components/useConfirm";
import Switch from "@/app/components/Switch";
import { nameWithPrefix } from "@/lib/name";
import { thMonthLabel, thDayLabel, groupByMonthDay } from "@/lib/th-month";
import EmptyState from "@/app/components/EmptyState";

export type StaffOption = {
  id: number;
  username: string;
  display_name: string;
  title_prefix: string | null;
  role: string;
};

export type LeaveAdminRow = {
  id: number;
  user_id: number;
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
  username: string;
  display_name: string;
  title_prefix: string | null;
  decided_by_name: string | null;
  decided_by_prefix: string | null;
  created_by_name: string | null;
  created_by_prefix: string | null;
  // stretch info (เฉพาะ personal/annual)
  stretchTotal: number | null;
  stretchHolidayCount: number | null;
  advanceDays: number | null;
  // Special-track flag (Phase 1C v4)
  is_special_request?: number;
  // v9: revision tracking
  replaces_id?: number | null;
  resubmitted_as_id?: number | null;
  // v10: ref_no
  ref_no?: string | null;
  replaces_ref_no?: string | null;
  resubmitted_as_ref_no?: string | null;
  // TC-R: roster-conflict warning surfaced on the approval modal.
  // Server pre-computes the affected dates so we don't run a DB
  // round-trip from the client when admin opens the modal.
  // Pending unpaid leave: personal/annual types the person still has balance for — the approver may approve it as one of these.
  allocateOptions?: Array<{ code: string; label: string; remaining: number }>;
  rosterConflict?: {
    affectedDates: string[];            // dates in the leave range with an assignment
    minStaffOnAffectedDay: number | null; // smallest staff count across those days (others still on)
  } | null;
};

type StatusFilter = "pending" | "approved" | "rejected" | "cancelled" | "revision_requested" | "all" | "special";
const FILTERS: StatusFilter[] = ["pending", "special", "revision_requested", "approved", "rejected", "cancelled", "all"];

export default function LeaveAdminClient({
  currentStatus,
  countMap,
  requests,
  staffList
}: {
  currentStatus: StatusFilter;
  countMap: Record<string, number>;
  requests: LeaveAdminRow[];
  staffList: StaffOption[];
}) {
  const router = useRouter();
  const { t, formatDate } = useLang();
  const [pending, startTransition] = useTransition();
  const [busyId, setBusyId] = useState<number | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const { alert, ConfirmDialog } = useConfirm();

  // Custom modal state (Phase 1C v8 — แทน browser prompt)
  type DecideTarget = { id: number; decision: "approved" | "rejected" | "revision_requested" | "cancelled" };
  const [decideTarget, setDecideTarget] = useState<DecideTarget | null>(null);
  const [decideNote, setDecideNote] = useState("");
  // PIN state — required for approved + rejected decisions (#139 PIN gate)
  const [decidePin, setDecidePin] = useState("");
  const [allocType, setAllocType] = useState("");
  const [decidePinErr, setDecidePinErr] = useState<string | null>(null);

  function decide(id: number, decision: DecideTarget["decision"]) {
    setDecideTarget({ id, decision });
    setDecideNote("");
    setDecidePin("");
    setAllocType("");
    setDecidePinErr(null);
  }

  async function confirmDecide() {
    if (!decideTarget) return;
    const { id, decision } = decideTarget;
    if (decision === "revision_requested" && !decideNote.trim()) {
      alert({
        title: t("common.error"),
        body: <p>{t("admin.persona.leave.revisionNoteRequired")}</p>,
        variant: "warning",
        okLabel: t("common.confirm")
      });
      return;
    }
    // PIN required for approve + reject + cancel (high-trust ops).
    if (decision === "approved" || decision === "rejected" || decision === "cancelled") {
      if (!/^\d{4}$/.test(decidePin)) {
        setDecidePinErr("PIN ต้องเป็นตัวเลข 4 หลัก");
        return;
      }
    }
    setDecidePinErr(null);
    setBusyId(id);
    try {
      // Cancel (revoke an approved/pending leave) hits its own endpoint; the
      // approve/reject/revision flow stays on /decide (owner 2026-08-01).
      const isCancel = decision === "cancelled";
      const body: Record<string, unknown> = isCancel
        ? { pin: decidePin, note: decideNote.trim() || undefined }
        : { decision, note: decideNote.trim() || undefined, allocateType: decision === "approved" && allocType ? allocType : undefined };
      if (!isCancel && (decision === "approved" || decision === "rejected")) {
        body.pin = decidePin;
      }
      const res = await fetch(
        apiUrl(`/api/admin/persona/leave/${id}/${isCancel ? "cancel" : "decide"}`),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body)
        }
      );
      const j = await res.json().catch(() => ({}));
      if (j?.ok) {
        setDecideTarget(null);
        startTransition(() => router.refresh());
      } else {
        // Surface PIN errors inline in the modal instead of alert dialog
        const pinErr = j?.error === "wrong_pin" || j?.error === "pin_invalid"
          ? "PIN ไม่ถูกต้อง"
          : j?.error === "no_pin" || j?.error === "user_pin_not_set"
            ? "ยังไม่ได้ตั้ง PIN — ไปตั้งที่หน้าลงเวลา"
            : null;
        if (pinErr) {
          setDecidePinErr(pinErr);
        } else {
          alert({
            title: t("common.error"),
            body: <p>{j?.message ?? j?.error ?? t("common.error")}</p>,
            variant: "danger",
            okLabel: t("common.confirm")
          });
        }
      }
    } catch {
      alert({
        title: t("common.error"),
        body: <p>{t("common.error")}</p>,
        variant: "danger",
        okLabel: t("common.confirm")
      });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      {/* Filter pills + Create button */}
      <div className="card flex flex-wrap items-center gap-2">
        {FILTERS.map((f) => {
          const active = currentStatus === f;
          const n = f === "all"
            ? Object.values(countMap).reduce((a, b) => a + b, 0)
            : (countMap[f] ?? 0);
          return (
            <Link
              key={f}
              href={`/admin/persona/leave?status=${f}`}
              className={`chip ${active ? "chip-active" : ""}`}
            >
              {t(`admin.persona.leave.filter.${f}` as any)}
              <span className="chip-count">
                {n}
              </span>
            </Link>
          );
        })}
        <button
          type="button"
          onClick={() => setCreateOpen((o) => !o)}
          className="ml-auto px-3 py-1.5 rounded-full text-sm font-medium bg-brand text-white hover:opacity-90"
        >
          {createOpen ? t("common.cancel") : `+ ${t("admin.persona.leave.createForStaff")}`}
        </button>
      </div>

      {/* Create-on-behalf form (collapsible) */}
      {createOpen && (
        <CreateForm staffList={staffList} onDone={() => {
          setCreateOpen(false);
          startTransition(() => router.refresh());
        }} />
      )}

      {/* Requests list — แยก 2 กรอบ: special vs normal */}
      {(() => {
        const specialReqs = requests.filter((r) => r.is_special_request === 1);
        const normalReqs = requests.filter((r) => r.is_special_request !== 1);
        // Decided/history tabs get month→day grouping; the work-queue tabs
        // (pending / special / revision_requested) stay a flat list.
        const isHistoryView = ["approved", "rejected", "cancelled", "all"].includes(currentStatus);
        const renderItem = (r: LeaveAdminRow) => (
              <li key={r.id} className={`border rounded-lg p-3 hover:bg-slate-50 transition ${
                r.is_special_request === 1
                  ? "border-violet-300 bg-violet-50/30"
                  : "border-slate-200"
              }`}>
                <div className="flex flex-wrap justify-between items-start gap-2 mb-1">
                  <div className="flex-1 min-w-[200px]">
                    {r.ref_no && (
                      <div className="text-xs text-slate-400 font-mono mb-0.5">#{r.ref_no}</div>
                    )}
                    <div className="font-medium text-slate-800">
                      {nameWithPrefix(r.title_prefix, r.display_name)}
                      <span className="text-xs text-slate-400 ml-1.5">@{r.username}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 mt-1">
                      <span className="font-medium text-slate-700">
                        {t(`leave.type.${r.type}` as any)}
                      </span>
                      <StatusBadge status={r.status} />
                      {r.is_special_request === 1 && (
                        <span className="text-xs px-2 py-0.5 rounded font-medium bg-violet-100 text-violet-700 border border-violet-300">
                          {t("admin.persona.leave.specialBadge")}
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
                      <span className="text-xs text-slate-400">
                        {r.hours
                          ? t("admin.persona.leave.hoursShort", { h: r.hours })
                          : t("admin.persona.leave.daysShort", { n: r.days })}
                      </span>
                      {r.stretchTotal != null && r.stretchHolidayCount != null && r.stretchHolidayCount > 0 && (
                        <span className={`text-xs px-2 py-0.5 rounded font-medium ${
                          r.stretchTotal > 5
                            ? "bg-rose-100 text-rose-700"
                            : r.stretchTotal > 3
                              ? "bg-amber-100 text-amber-700"
                              : "bg-emerald-50 text-emerald-700"
                        }`}>
                          {t("admin.persona.leave.stretchBadge", { n: r.stretchTotal })}
                        </span>
                      )}
                      {r.advanceDays != null && r.advanceDays < 7 && r.advanceDays >= 0 && (
                        <span className="text-xs px-2 py-0.5 rounded font-medium bg-amber-100 text-amber-700">
                          {t("admin.persona.leave.shortNotice", { n: r.advanceDays })}
                        </span>
                      )}
                    </div>
                    <div className="text-sm text-slate-600 mt-1">
                      {r.date_from === r.date_to
                        ? formatDate(r.date_from)
                        : `${formatDate(r.date_from)} → ${formatDate(r.date_to)}`}
                    </div>
                    {r.reason && (
                      <div className="text-xs text-slate-500 mt-1.5 italic">"{r.reason}"</div>
                    )}
                    {r.evidence_filename && (
                      <a
                        href={apiUrl(`/api/persona/leave/${r.id}/attachment`)}
                        target="_blank" rel="noopener"
                        className="inline-block text-xs text-brand hover:underline mt-1.5"
                      >
                        {t("admin.persona.leave.viewEvidence")}
                      </a>
                    )}
                    {r.created_by && r.created_by !== r.user_id && r.created_by_name && (
                      <div className="text-xs text-slate-500 mt-1">
                        {t("admin.persona.leave.recordedBy", { name: nameWithPrefix(r.created_by_prefix, r.created_by_name) })}
                      </div>
                    )}
                    {r.decision_note && r.decided_by_name && (
                      <div className="text-xs text-slate-600 mt-1.5 bg-slate-100 px-2 py-1 rounded">
                        <span className="font-medium">{nameWithPrefix(r.decided_by_prefix, r.decided_by_name)}:</span> {r.decision_note}
                      </div>
                    )}
                    {/* TC-R roster-conflict warning — surfaces before
                        the approve button so admin can arrange a swap
                        rather than approve blindly. */}
                    {r.rosterConflict && r.rosterConflict.affectedDates.length > 0 && (
                      <div className="text-xs mt-1.5 bg-amber-50 border border-amber-300 text-amber-800 px-2 py-1.5 rounded">
                        {t("admin.persona.leave.rosterConflict", {
                          n: r.rosterConflict.affectedDates.length,
                          others: r.rosterConflict.minStaffOnAffectedDay ?? 0
                        })}
                        <div className="text-[10px] text-amber-700 mt-0.5 font-mono">
                          {r.rosterConflict.affectedDates.join(", ")}
                        </div>
                      </div>
                    )}
                  </div>
                  {r.status === "pending" && (
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        disabled={pending || busyId === r.id}
                        onClick={() => decide(r.id, "approved")}
                        className="px-3 py-1.5 rounded text-xs font-medium bg-emerald-500 hover:bg-emerald-600 text-white disabled:opacity-50"
                      >
                        {t("admin.persona.leave.approve")}
                      </button>
                      <button
                        type="button"
                        disabled={pending || busyId === r.id}
                        onClick={() => decide(r.id, "revision_requested")}
                        className="px-3 py-1.5 rounded text-xs font-medium bg-orange-500 hover:bg-orange-600 text-white disabled:opacity-50"
                      >
                        {t("admin.persona.leave.requestRevision")}
                      </button>
                      <button
                        type="button"
                        disabled={pending || busyId === r.id}
                        onClick={() => decide(r.id, "rejected")}
                        className="px-3 py-1.5 rounded text-xs font-medium bg-rose-500 hover:bg-rose-600 text-white disabled:opacity-50"
                      >
                        {t("admin.persona.leave.reject")}
                      </button>
                    </div>
                  )}
                  {/* Revoke an already-approved leave (owner 2026-08-01): พนักงาน
                      เปลี่ยนใจจะมาทำงาน — ยกเลิกลาแล้วค่อยลงกะได้. */}
                  {r.status === "approved" && (
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        disabled={pending || busyId === r.id}
                        onClick={() => decide(r.id, "cancelled")}
                        className="px-3 py-1.5 rounded text-xs font-medium border border-rose-300 text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                      >
                        ยกเลิกการลา
                      </button>
                    </div>
                  )}
                </div>
              </li>
        );
        return (
          <>
            {specialReqs.length > 0 && (
              <div className="card border-2 border-violet-300">
                <h2 className="font-semibold text-violet-800 mb-3 flex items-center gap-2">
                  <span>{t("admin.persona.leave.specialSectionTitle")}</span>
                  <span className="text-xs px-2 py-0.5 rounded bg-violet-200 text-violet-800">
                    {specialReqs.length}
                  </span>
                </h2>
                <ul className="space-y-3">{specialReqs.map(renderItem)}</ul>
              </div>
            )}
            <div className="card">
              <h2 className="font-semibold text-slate-800 mb-3">
                {t("admin.persona.leave.normalSectionTitle")} ({normalReqs.length})
              </h2>
              {normalReqs.length === 0 ? (
                <EmptyState className="border-0 shadow-none">{t("admin.persona.leave.empty")}</EmptyState>
              ) : isHistoryView ? (
                // History views (อนุมัติ/ไม่อนุมัติ/ยกเลิก/ทั้งหมด) — group by
                // month → day so the log is easy to scan (owner 2026-06-17).
                <div className="space-y-2">
                  {groupByMonthDay(normalReqs, (r) => r.decided_at ?? r.date_from).map(({ mk, days }, i) => (
                    <details key={mk} open={i === 0}>
                      <summary className="cursor-pointer font-semibold text-slate-700 text-sm select-none py-1">
                        {thMonthLabel(mk)}{" "}
                        <span className="text-[11px] text-slate-400 font-normal">
                          · {days.reduce((s, [, rs]) => s + rs.length, 0)} รายการ
                        </span>
                      </summary>
                      <div className="mt-1 space-y-2 pl-1">
                        {days.map(([d, rs]) => (
                          <div key={d}>
                            <div className="text-[11px] font-bold text-slate-400 border-b border-slate-100 pb-1 mb-1">
                              {thDayLabel(d)}
                            </div>
                            <ul className="space-y-3">{rs.map(renderItem)}</ul>
                          </div>
                        ))}
                      </div>
                    </details>
                  ))}
                </div>
              ) : (
                <ul className="space-y-3">{normalReqs.map(renderItem)}</ul>
              )}
            </div>
          </>
        );
      })()}

      {/* Decision modal — replaces browser prompt */}
      {decideTarget && (
        <DecisionModal
          decision={decideTarget.decision}
          note={decideNote}
          onChange={setDecideNote}
          pin={decidePin}
          onPinChange={(v) => { setDecidePin(v); setDecidePinErr(null); }}
          pinErr={decidePinErr}
          allocOptions={decideTarget.decision === "approved" ? requests.find((x) => x.id === decideTarget.id)?.allocateOptions ?? [] : []}
          allocType={allocType}
          onAllocChange={setAllocType}
          onConfirm={confirmDecide}
          onCancel={() => setDecideTarget(null)}
          busy={busyId === decideTarget.id}
          translate={t}
          nsPrompt="admin.persona.leave"
        />
      )}
      {ConfirmDialog}
    </>
  );
}

function DecisionModal({
  decision, note, onChange,
  pin, onPinChange, pinErr,
  allocOptions, allocType, onAllocChange,
  onConfirm, onCancel, busy, translate, nsPrompt,
  forfeitSvc, onForfeitSvcChange,
  improperResignationConsequences
}: {
  decision: "approved" | "rejected" | "revision_requested" | "cancelled";
  note: string;
  onChange: (v: string) => void;
  /** PIN value — required for approve/reject. Omit for revision_requested. */
  pin?: string;
  onPinChange?: (v: string) => void;
  pinErr?: string | null;
  allocOptions?: Array<{ code: string; label: string; remaining: number }>;
  allocType?: string;
  onAllocChange?: (v: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
  busy: boolean;
  translate: (key: string) => string;
  nsPrompt: string; // "admin.persona.leave" หรือ "admin.persona.resignation"
  // Optional — when both supplied, renders a "งด Service Charge"
  // checkbox below the note field for resignation approvals. The
  // leave flow leaves these undefined so the checkbox stays hidden.
  forfeitSvc?: boolean;
  onForfeitSvcChange?: (v: boolean) => void;
  // Owner-authored "ลาออกไม่ถูกระเบียบเสียสิทธิ์อะไรบ้าง" text from
  // system_settings. When forfeitSvc is checked we render this as a
  // collapsible reminder block so admin reads the policy before
  // finalizing. Empty/null = nothing extra shown.
  improperResignationConsequences?: string | null;
}) {
  const needsPin = decision === "approved" || decision === "rejected" || decision === "cancelled";
  // 'cancelled' is a leave-only admin revoke (owner 2026-08-01) — inline Thai so
  // it needs no new i18n keys.
  const title =
    decision === "cancelled" ? "ยกเลิกการลานี้ (คืนวันทำงาน)" :
    translate(
      decision === "approved" ? `${nsPrompt}.notePromptApprove` :
      decision === "rejected" ? `${nsPrompt}.notePromptReject` :
      `${nsPrompt}.notePromptRevision`
    );
  const buttonClass =
    decision === "approved" ? "bg-emerald-500 hover:bg-emerald-600" :
    decision === "rejected" || decision === "cancelled" ? "bg-rose-500 hover:bg-rose-600" :
    "bg-orange-500 hover:bg-orange-600";
  const buttonLabel =
    decision === "approved" ? translate("admin.persona.leave.approve") :
    decision === "rejected" ? translate("admin.persona.leave.reject") :
    decision === "cancelled" ? "ยกเลิกการลา" :
    translate("admin.persona.leave.requestRevision");

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div
        className="bg-white rounded-2xl shadow-xl border border-slate-200 max-w-md w-full p-5 space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="font-semibold text-slate-800">{title}</h3>
        <textarea
          className="input min-h-[100px]"
          value={note}
          onChange={(e) => onChange(e.target.value)}
          maxLength={500}
          autoFocus
        />
        {decision === "approved" && (allocOptions?.length ?? 0) > 0 && (
          <div className="rounded-xl bg-sky-50 p-3 text-sm space-y-1">
            <div className="font-semibold text-slate-700">พนักงานยังมีสิทธิ์ลาประเภทอื่นเหลือ อนุมัติเป็นประเภทอื่นแทนลาไม่รับค่าจ้างได้</div>
            <select className="input w-full" value={allocType ?? ""} onChange={(e) => onAllocChange?.(e.target.value)}>
              <option value="">อนุมัติเป็นลาไม่รับค่าจ้างตามที่ขอ (หักค่าจ้าง)</option>
              {allocOptions!.map((o) => <option key={o.code} value={o.code}>อนุมัติเป็น{o.label} (คงเหลือ {o.remaining} วัน)</option>)}
            </select>
          </div>
        )}
        {/* Resignation-only: SVC forfeiture toggle. Shown only when
            the caller passes both forfeitSvc + handler, AND the
            decision is "approved" (forfeiting an SVC on a rejected
            request is meaningless). */}
        {decision === "approved" && onForfeitSvcChange && (
          <>
            <label className="flex items-start gap-2 cursor-pointer text-sm text-slate-700 select-none pt-1">
              <span className="mt-0.5">
                <Switch checked={!!forfeitSvc} onChange={onForfeitSvcChange} disabled={busy} />
              </span>
              <span>
                <span className="font-bold text-rose-700">
                  {translate("admin.persona.resignation.forfeitSvc.label")}
                </span>
                <span className="block text-[11px] text-slate-500 mt-0.5">
                  {translate("admin.persona.resignation.forfeitSvc.hint")}
                </span>
              </span>
            </label>
            {/* Policy text reminder — appears when forfeit is ticked
                so admin can re-read what the staff is forfeiting
                before clicking through. */}
            {forfeitSvc && improperResignationConsequences?.trim() && (
              <div className="rounded-lg bg-rose-50 border-l-4 border-rose-400 p-3 text-xs text-slate-700 whitespace-pre-line">
                <div className="font-bold text-rose-700 mb-1">
                  เกณฑ์การลาออกไม่ถูกระเบียบ (ตามที่ตั้งในระบบ)
                </div>
                {improperResignationConsequences}
              </div>
            )}
          </>
        )}
        {/* PIN field — approve + reject only (terminal decisions) */}
        {needsPin && (
          <div>
            <label className="label">PIN (4 หลัก)</label>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={4}
              value={pin ?? ""}
              onChange={(e) => onPinChange?.(e.target.value.replace(/\D/g, "").slice(0, 4))}
              onKeyDown={(e) => { if (e.key === "Enter" && !busy) onConfirm(); }}
              className={`input font-mono text-center text-2xl tracking-[10px] ${pinErr ? "border-rose-400" : ""}`}
            />
            {pinErr && (
              <p className="text-rose-600 text-xs font-medium mt-1">
                ✗{" "}
                {pinErr.includes("ยังไม่ได้ตั้ง") ? (
                  <span>
                    {pinErr.split("—")[0]}—{" "}
                    <a href="/staff/persona" className="underline text-rose-700 hover:text-rose-800">
                      ไปตั้งที่หน้าลงเวลา
                    </a>
                  </span>
                ) : pinErr}
              </p>
            )}
          </div>
        )}
        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="flex-1 py-2.5 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 text-sm font-medium"
          >
            {translate("common.cancel")}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy || (needsPin && (pin ?? "").length < 4)}
            className={`flex-1 py-2.5 rounded-lg text-white text-sm font-bold ${buttonClass} disabled:opacity-50`}
          >
            {busy ? translate("common.submitting") : buttonLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export { DecisionModal };

function CreateForm({ staffList, onDone }: { staffList: StaffOption[]; onDone: () => void }) {
  const { t } = useLang();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const today = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const [userId, setUserId] = useState<number | "">(staffList[0]?.id ?? "");
  const [type, setType] = useState<LeaveType>("sick");
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [usePartial, setUsePartial] = useState(false);
  const [hours, setHours] = useState(3);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);

  const fullDays = Math.max(1, Math.floor(
    (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86400000
  ) + 1);
  const computedDays = usePartial && from === to ? +(hours / 8).toFixed(2) : fullDays;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!userId) { setErr(t("admin.persona.leave.err.selectUser")); return; }
    if (from > to) { setErr(t("staff.persona.leave.err.dateRange")); return; }

    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("user_id", String(userId));
      fd.append("type", type);
      fd.append("date_from", from);
      fd.append("date_to", to);
      fd.append("days", String(computedDays));
      if (usePartial && from === to) fd.append("hours", String(hours));
      fd.append("reason", reason);
      fd.append("note", note);
      if (file) fd.append("file", file);

      const res = await fetch(apiUrl("/api/admin/persona/leave/create"), { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(humanizeApiError(data, t("common.error")));
        return;
      }
      onDone();
    } catch {
      setErr(t("common.error"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="card space-y-3">
      <h2 className="font-semibold text-slate-800">
        {t("admin.persona.leave.createForStaff")}
      </h2>
      <p className="text-sm text-slate-500">
        {t("admin.persona.leave.createSubtitle")}
      </p>

      <div>
        <label className="label">{t("admin.persona.leave.staff")}</label>
        <select className="input" value={userId} onChange={(e) => setUserId(Number(e.target.value))}>
          {staffList.map((u) => (
            <option key={u.id} value={u.id}>{nameWithPrefix(u.title_prefix, u.display_name)} (@{u.username})</option>
          ))}
        </select>
      </div>

      <div>
        <label className="label">{t("staff.persona.leave.type")}</label>
        <select className="input" value={type} onChange={(e) => setType(e.target.value as LeaveType)}>
          {ALL_LEAVE_TYPES.map((tp) => (
            <option key={tp} value={tp}>{t(`leave.type.${tp}` as any)}</option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="min-w-0">
          <label className="label">{t("staff.persona.leave.from")}</label>
          <input type="date" className="input" value={from}
            onChange={(e) => { setFrom(e.target.value); if (e.target.value > to) setTo(e.target.value); }}
            required />
        </div>
        <div className="min-w-0">
          <label className="label">{t("staff.persona.leave.to")}</label>
          <input type="date" className="input" value={to} min={from}
            onChange={(e) => setTo(e.target.value)} required />
        </div>
      </div>

      {from === to && (
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <Switch checked={usePartial} onChange={setUsePartial} />
            {t("staff.persona.leave.partialDay")}
          </label>
          {usePartial && (
            <div>
              <label className="label">{t("staff.persona.leave.hoursLabel")}</label>
              <input type="number" min={1} max={8} step={0.5} className="input" value={hours}
                onChange={(e) => setHours(Number(e.target.value))} />
            </div>
          )}
        </div>
      )}

      <div className="text-sm text-slate-500">
        {usePartial && from === to
          ? t("staff.persona.leave.totalHours", { h: hours })
          : t("staff.persona.leave.totalDays", { n: computedDays })}
      </div>

      <div>
        <label className="label">{t("staff.persona.leave.reason")}</label>
        <textarea className="input min-h-[60px]" value={reason}
          onChange={(e) => setReason(e.target.value)} maxLength={500} />
      </div>

      <div>
        <label className="label">{t("admin.persona.leave.adminNoteLabel")}</label>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500}
          placeholder={t("admin.persona.leave.adminNotePlaceholder")} />
      </div>

      <div>
        <label className="label">{t("admin.persona.leave.evidenceOptional")}</label>
        <input
          type="file" accept="image/*,application/pdf"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          className="input file:mr-2 file:px-2 file:py-1 file:rounded file:border-0 file:bg-slate-200 file:text-slate-700"
        />
      </div>

      {err && <div className="text-rose-600 text-sm">{err}</div>}

      <button className="btn-primary w-full" disabled={busy}>
        {busy ? t("common.submitting") : t("admin.persona.leave.recordApprove")}
      </button>
    </form>
  );
}

function StatusBadge({ status }: { status: LeaveStatus }) {
  const { t } = useLang();
  const cls: Record<LeaveStatus, string> = {
    pending: "bg-amber-100 text-amber-700",
    approved: "bg-emerald-100 text-emerald-700",
    rejected: "bg-rose-100 text-rose-700",
    cancelled: "bg-slate-100 text-slate-500",
    revision_requested: "bg-orange-100 text-orange-700"
  };
  return (
    <span className={`text-xs px-2 py-0.5 rounded font-medium ${cls[status]}`}>
      {t(`leave.status.${status}` as any)}
    </span>
  );
}
