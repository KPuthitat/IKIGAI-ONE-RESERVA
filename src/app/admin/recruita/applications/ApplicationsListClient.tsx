"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { STAGE_META, infoSourceLabel, type ApplicationStage } from "@/lib/recruita";
import { formatApplicationNo, formatBkkDateTime } from "@/lib/time";
import type { ApplicationRow } from "./page";

type PositionOption = {
  id: number;
  title: string;
  code: string | null;
  application_count: number;
};

const ALL_STAGES: ApplicationStage[] = [
  "applied", "screening", "interview", "health_check", "offered",
  "accepted", "hired", "rejected", "withdrawn"
];

export default function ApplicationsListClient({
  rows, positions
}: {
  rows: ApplicationRow[];
  positions: PositionOption[];
}) {
  const [q, setQ] = useState("");
  const [positionFilter, setPositionFilter] = useState<string>("");
  const [stageFilter, setStageFilter] = useState<ApplicationStage | "">("");
  // two tabs (owner 2026-12-30): people still in the process / people already hired (they are employees now and have left the pipeline)
  const [tab, setTab] = useState<"active" | "hired">("active");
  const hiredCount = useMemo(() => rows.filter((r) => r.stage === "hired").length, [rows]);

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    return rows.filter((r) => {
      if ((r.stage === "hired") !== (tab === "hired")) return false;
      if (positionFilter && String(r.position_id) !== positionFilter) return false;
      if (stageFilter && r.stage !== stageFilter) return false;
      if (!term) return true;
      const fields = [
        r.first_name_th, r.last_name_th, r.nickname_th,
        r.mobile_phone, r.personal_email,
        r.position_title, r.position_code,
        r.info_source
      ];
      return fields.some((v) => (v ?? "").toLowerCase().includes(term));
    });
  }, [rows, q, positionFilter, stageFilter, tab]);

  const activeFilters = (positionFilter ? 1 : 0) + (stageFilter ? 1 : 0);

  function clearFilters() {
    setQ(""); setPositionFilter(""); setStageFilter("");
  }

  return (
    <div className="space-y-3">
      <div className="flex gap-2" role="tablist">
        {([["active", `ใบสมัคร (${rows.length - hiredCount})`], ["hired", `รับเข้าทำงานแล้ว (${hiredCount})`]] as const).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => { setTab(k); setStageFilter(""); }}
            className={`min-h-[44px] rounded-full px-4 text-sm font-semibold ${tab === k ? "bg-brand text-white" : "bg-slate-100 text-slate-700"}`}>{l}</button>
        ))}
      </div>
      {/* Filter bar */}
      <div className="card space-y-3">
        <input className="input" value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="ค้นชื่อ / เบอร์ / อีเมล / ตำแหน่ง" />
        <div className="flex flex-wrap gap-2 items-center text-xs">
          <label className="flex items-center gap-1">
            <span className="text-slate-500">ตำแหน่ง:</span>
            <select className="input !py-1 !pl-2 !pr-9 !w-auto text-xs"
              value={positionFilter}
              onChange={(e) => setPositionFilter(e.target.value)}>
              <option value="">— ทั้งหมด —</option>
              {positions.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.code ? `[${p.code}] ` : ""}{p.title} ({p.application_count})
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1">
            <span className="text-slate-500">สถานะ:</span>
            <select className="input !py-1 !pl-2 !pr-9 !w-auto text-xs"
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value as ApplicationStage | "")}>
              <option value="">— ทั้งหมด —</option>
              {ALL_STAGES.map((s) => (
                <option key={s} value={s}>{STAGE_META[s].label}</option>
              ))}
            </select>
          </label>
          {(activeFilters > 0 || q) && (
            <button type="button" onClick={clearFilters}
              className="ml-auto text-xs px-2 py-1 rounded border border-slate-300 text-slate-600 hover:bg-slate-50">
              ล้าง
            </button>
          )}
          <span className="text-slate-400">แสดง {filtered.length} / {tab === "hired" ? hiredCount : rows.length - hiredCount} รายการ</span>
        </div>
      </div>

      {/* List */}
      <div className="space-y-2">
        {filtered.length === 0 && (
          <div className="card text-sm text-slate-400 text-center py-8">
            {tab === "hired" ? "ยังไม่มีผู้ที่รับเข้าทำงานตามเงื่อนไข" : "ไม่พบใบสมัครตามเงื่อนไข"}
          </div>
        )}
        {filtered.map((r) => {
          const meta = STAGE_META[r.stage];
          const name = [r.title_prefix, r.first_name_th, r.last_name_th]
            .filter(Boolean).join(" ") || "—";
          const nick = r.nickname_th ? ` (${r.nickname_th})` : "";
          return (
            <div key={r.id} className="space-y-1">
            <Link href={`/admin/recruita/applications/${r.id}`}
              className="card hover:shadow-md transition flex flex-col sm:flex-row gap-2 sm:items-center">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-bold text-slate-700 text-sm font-mono">{formatApplicationNo(r.submitted_at, r.day_seq)}</span>
                  <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${meta.chip}`}>
                    {meta.label}
                  </span>
                  <span className="font-bold text-slate-800">{name}{nick}</span>
                  {/* Dual-approval cue — a second admin proposed a stage
                      move that's awaiting approval. Click through to the
                      application to approve with PIN. */}
                  {r.pending && (
                    <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-amber-100 text-amber-800"
                      title={`ผู้ขอ: ${[r.pending.requester_prefix, r.pending.requester_name].filter(Boolean).join(" ") || "—"}`}>
                      รออนุมัติเปลี่ยนสถานะ → {STAGE_META[r.pending.to_stage].label}
                    </span>
                  )}
                  {/* PDPA countdown — only for terminal-no-go stages.
                      The 30-day purge clock runs from submitted_at (when
                      they applied), per owner rule 2026-06-14. */}
                  {((r.stage === "rejected" || r.stage === "withdrawn") || (r.stage === "applied" && !r.updated_at)) && r.submitted_at && (
                    <DaysToPurge submittedAt={r.submitted_at} />
                  )}
                  {/* Progress tags next to the name (owner 2026-06-14) */}
                  {r.line_linked
                    ? <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-green-100 text-green-700">เชื่อมต่อ UserID แล้ว</span>
                    : <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-amber-100 text-amber-800">ยังไม่เชื่อมต่อ UserID</span>}
                  {r.has_interview ? (
                    <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-sky-100 text-sky-700">เลือกเวลานัดสัมภาษณ์แล้ว</span>
                  ) : null}
                  {r.has_health_cert ? (
                    <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-teal-100 text-teal-700">ส่งใบรับรองแพทย์แล้ว</span>
                  ) : null}
                  {r.health_check_status === "passed" ? (
                    <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-emerald-100 text-emerald-700">ตรวจสุขภาพผ่าน</span>
                  ) : r.health_check_status === "failed" ? (
                    <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-rose-100 text-rose-700">ตรวจสุขภาพไม่ผ่าน</span>
                  ) : null}
                </div>
                <div className="text-xs text-slate-500 mt-0.5">
                  {r.position_code ? `[${r.position_code}] ` : ""}{r.position_title}
                  {r.branch_name && <> · <span className="font-semibold">{r.branch_name}</span></>}
                </div>
                <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-x-3 gap-y-1 flex-wrap">
                  {r.mobile_phone && <span>{r.mobile_phone}</span>}
                  {r.personal_email && <span>{r.personal_email}</span>}
                  {r.expected_salary != null && (
                    <span className="text-emerald-700">฿{r.expected_salary.toLocaleString("th-TH")}</span>
                  )}
                  {r.info_source && <span className="text-slate-400">ทราบจาก: {infoSourceLabel(r.info_source)}</span>}
                </div>
              </div>
              <div className="text-[11px] text-slate-400 flex-shrink-0">
                {formatBkkDateTime(r.submitted_at)}
              </div>
            </Link>
            {r.stage === "hired" && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 text-xs text-slate-600">
                {r.hired_at && <span>รับเข้าทำงานเมื่อ {formatBkkDateTime(r.hired_at)}</span>}
                {r.hired_user_id
                  ? <Link href={`/admin/persona/employees/${r.hired_user_id}`} className="inline-flex min-h-[40px] items-center rounded-full border border-slate-300 bg-white px-3 font-semibold text-brand hover:bg-slate-50">เปิดโปรไฟล์พนักงาน</Link>
                  : <span className="text-slate-400">ยังไม่พบโปรไฟล์พนักงานที่เชื่อมไว้</span>}
              </div>
            )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── PDPA countdown ──────────────────────────────────────────────
// Renders "เหลือ N วันก่อนลบ" for terminal-no-go applications
// (rejected / withdrawn). Days are computed from submitted_at (when they
// applied), capped at 30. Past zero we show "ลบเมื่อรอบล้างถัดไป"
// since the actual purge cron runs daily and may have a small lag.
const PDPA_RETENTION_DAYS = 30;

function DaysToPurge({ submittedAt }: { submittedAt: string }) {
  // SQLite UTC is "YYYY-MM-DD HH:MM:SS" (space, no Z). Normalise to ISO
  // (space→T, append Z) so Safari/WebKit doesn't return Invalid Date.
  const set = new Date(submittedAt.replace(" ", "T") + (submittedAt.endsWith("Z") ? "" : "Z")).getTime();
  const elapsed = Math.max(0, (Date.now() - set) / 86_400_000);
  const left = Math.max(0, Math.ceil(PDPA_RETENTION_DAYS - elapsed));
  if (left > 7) {
    return (
      <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-slate-100 text-slate-500"
        title={`PDPA: ลบอัตโนมัติ ${PDPA_RETENTION_DAYS} วันหลังกรอกใบสมัคร`}>
        เหลือ {left} วันก่อนลบ
      </span>
    );
  }
  if (left > 0) {
    return (
      <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-amber-100 text-amber-800"
        title="ใกล้ครบกำหนดลบตาม PDPA">
        เหลือ {left} วันก่อนลบ
      </span>
    );
  }
  return (
    <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-rose-100 text-rose-700"
      title="ครบกำหนด PDPA — รอบล้างถัดไปจะลบทันที">
      ลบเมื่อรอบล้างถัดไป
    </span>
  );
}
