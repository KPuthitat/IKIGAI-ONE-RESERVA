"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import { nameWithPrefix } from "@/lib/name";
import { snapTo15 } from "@/lib/time";
import PinPromptModal from "@/app/components/PinPromptModal";
import type { BreakSkipWithName } from "@/lib/break-skip";
import OtBudgetPanel from "./OtBudgetPanel";
import OtRequestList, { type OtSummary } from "./OtRequestList";

type SegStatus = "pending" | "approved" | "rejected";

export type OtRow = {
  id: number;
  user_id: number;
  branch_id?: number | null;
  work_date: string;
  requested_until: string;
  requested_from: string | null;  // early-start OT (HH:MM); null = no early request
  status: SegStatus;              // governs the late-end segment (requested_until)
  early_status: SegStatus | null; // governs the early-start segment (requested_from)
  created_at: string;
  decided_at: string | null;
  display_name: string;
  title_prefix: string | null;
  branch_name: string | null;
  decided_by_name: string | null;
  est_cost?: number | null;
  over_budget?: number;
  over_budget_reason?: string | null;
  is_backdated?: number;
  backdate_reason?: string | null;
  over_quota?: number;
  over_quota_kind?: "day" | "month" | null;
  note?: string | null;
  area?: string | null;
  source?: string | null;
  self_reason?: string | null;
  staff_answer?: "yes" | "no" | null;   // the person's answer at clock-out: did you work overtime?
  batch_id?: number | null;
  req_minutes?: number | null;
  sched_in?: string | null;     // HH:MM the roster says this person's shift starts
  sched_out?: string | null;    // HH:MM the roster says this person's shift ends
  actual_out?: string | null;   // HH:MM the person really clocked out (BKK)
  filed_by_name?: string | null;
  reason?: string | null;       // the supervisor's reason when the batch went over budget
};

export type OtStaff = {
  id: number;
  display_name: string;
  title_prefix: string | null;
  employment_type: "pt" | "ft" | null;
};

const STATUS_META: Record<SegStatus, { label: string; cls: string }> = {
  pending: { label: "รออนุมัติ", cls: "bg-amber-100 text-amber-700" },
  approved: { label: "อนุมัติแล้ว", cls: "bg-emerald-100 text-emerald-700" },
  rejected: { label: "ไม่อนุมัติ", cls: "bg-rose-100 text-rose-600" }
};

// Late/early are independent segments (owner 2026-08-04). A row is "actionable"
// (needs an admin decision) when a segment exists and is still pending.
const hasLate = (r: OtRow) => !!r.requested_until && r.requested_until.length > 0;
const hasEarly = (r: OtRow) => !!r.requested_from;
const lateActionable = (r: OtRow) => hasLate(r) && r.status === "pending";
const earlyActionable = (r: OtRow) => hasEarly(r) && r.early_status === "pending";
const isActionable = (r: OtRow) => lateActionable(r) || earlyActionable(r);

export default function OtApprovalsClient({ rows, breaks = [], staff, summary, isExec = false }: { rows: OtRow[]; breaks?: BreakSkipWithName[]; staff: OtStaff[]; summary: OtSummary; isExec?: boolean }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [budgetKey, setBudgetKey] = useState(0);
  const refresh = () => { setBudgetKey((k) => k + 1); startTransition(() => router.refresh()); };
  return (
    <div className="space-y-4">
      <OtRequestList rows={rows} breaks={breaks} summary={summary} isExec={isExec} onChanged={refresh} />
      <details className="card">
        <summary className="cursor-pointer select-none text-sm font-semibold text-slate-700">รายละเอียดงบประมาณและการคำนวณ</summary>
        <div className="mt-3"><OtBudgetPanel refreshKey={budgetKey} /></div>
      </details>
      <AddOtForm staff={staff} onAdded={refresh} />
    </div>
  );
}

// Admin grants OT directly to a staff member (owner 2026-06-14). Creates an
// already-approved request via POST /api/admin/persona/ot-requests. Requires
// the admin PIN because it changes a pay value.
function AddOtForm({ staff, onAdded }: { staff: OtStaff[]; onAdded: () => void }) {
  const todayBkk = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const [userId, setUserId] = useState<string>("");
  const [date, setDate] = useState(todayBkk);
  const [until, setUntil] = useState("");
  const [from, setFrom] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [pinOpen, setPinOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [est, setEst] = useState<{ cost: number; minutes: number; headroom: number | null; over: boolean; people: number | null } | null>(null);

  const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
  const validUntil = HHMM.test(until);
  const validFrom = HHMM.test(from);
  // At least one of early-start / late-end is required (owner 2026-07-28).
  const ready = userId !== "" && /^\d{4}-\d{2}-\d{2}$/.test(date) && (validUntil || validFrom);

  // live estimate of this request against the OT headroom (owner 2026-12-09)
  useEffect(() => {
    setEst(null);
    if (!ready) return;
    const t = setTimeout(async () => {
      try {
        const q = new URLSearchParams({ date, user_id: userId, ...(validFrom ? { from: snapTo15(from, "nearest") } : {}), ...(validUntil ? { until: snapTo15(until, "nearest") } : {}) });
        const r = await fetch(apiUrl(`/api/admin/persona/ot-budget?${q}`), { cache: "no-store" });
        const j = await r.json();
        if (r.ok && j.ok && j.estimate) setEst({ cost: j.estimate.cost, minutes: j.estimate.minutes, headroom: j.budget.headroom, over: !!j.over, people: j.budget.today.people });
      } catch { /* the estimate is a convenience */ }
    }, 300);
    return () => clearTimeout(t);
  }, [ready, userId, date, from, until, validFrom, validUntil]);

  async function submit(pin: string): Promise<{ ok: true } | { ok: false; message: string }> {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await fetch(apiUrl("/api/admin/persona/ot-requests"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          user_id: Number(userId), work_date: date,
          ...(validUntil ? { requested_until: snapTo15(until, "nearest") } : {}),
          ...(validFrom ? { requested_from: snapTo15(from, "nearest") } : {}),
          pin,
          ...(est?.over ? { over_budget_reason: reason } : {})
        })
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j?.ok) {
        setMsg("เพิ่มค่าล่วงเวลาเรียบร้อย (อนุมัติแล้ว · คำนวณให้อัตโนมัติ)");
        setUntil("");
        setFrom("");
        setReason("");
        onAdded();
        return { ok: true };
      }
      const m = j?.error === "ot_over_budget_reason_required" ? (j.message ?? "เกินงบประมาณค่าล่วงเวลา — ต้องเขียนเหตุผล")
        : j?.error === "wrong_pin" ? "PIN ไม่ถูกต้อง"
        : j?.error === "no_pin" ? "ยังไม่ได้ตั้ง PIN"
        : j?.error === "not_eligible_for_ot" ? "พนักงานนี้ไม่มีประเภทการจ้าง (PT/FT)"
        : j?.error === "user_not_in_branch" ? "ไม่พบพนักงานในสาขานี้"
        : j?.error ?? "ไม่สำเร็จ";
      setErr(m);
      return { ok: false, message: m };
    } finally { setBusy(false); }
  }

  if (staff.length === 0) return null;

  return (
    <div className="card space-y-3">
      <div>
        <h2 className="font-bold text-slate-800 text-sm">เพิ่มค่าล่วงเวลาให้พนักงาน</h2>
        <p className="text-[11px] text-slate-500">
          สำหรับพนักงานที่ทำงานล่วงเวลาแต่ไม่ได้กดขอเอง — กรอกเวลาที่ทำถึง และ/หรือ เข้าก่อนเวลา ระบบบันทึกเป็น &quot;อนุมัติแล้ว&quot; + คำนวณ OT ให้อัตโนมัติ (ทั้ง PT/FT · เข้าก่อน = เกิน 8 ชม./วันเป็น OT)
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div>
          <label className="text-[11px] text-slate-500 block">พนักงาน</label>
          <select className="input !w-auto !py-1 text-sm" value={userId}
            onChange={(e) => { setUserId(e.target.value); setErr(null); setMsg(null); }}>
            <option value="">— เลือก —</option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>
                {nameWithPrefix(s.title_prefix, s.display_name)} ({s.employment_type === "ft" ? "FT" : "PT"})
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-[11px] text-slate-500 block">วันที่</label>
          <input type="date" className="input !w-auto !py-1 text-sm" value={date}
            onChange={(e) => setDate(e.target.value)} />
        </div>
        <div>
          <label className="text-[11px] text-slate-500 block">เข้าก่อนเวลา</label>
          <input type="time" step={900} className="input !w-auto !py-1 text-sm" value={from}
            onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <label className="text-[11px] text-slate-500 block">ทำถึงเวลา</label>
          <input type="time" step={900} className="input !w-auto !py-1 text-sm" value={until}
            onChange={(e) => setUntil(e.target.value)} />
        </div>
        <button type="button" disabled={busy || !ready || (!!est?.over && reason.trim().length < 5)} onClick={() => setPinOpen(true)}
          className="text-xs px-4 py-1.5 rounded-full bg-brand text-white font-bold hover:opacity-90 disabled:opacity-50">
          เพิ่ม OT
        </button>
      </div>
      {est && (
        <div className={`rounded-xl px-3 py-2 text-sm ${est.over ? "border border-amber-300 bg-amber-50 text-amber-900" : "bg-slate-50 text-slate-700"}`}>
          ค่าล่วงเวลาประมาณ <b>{Math.round(est.cost).toLocaleString("th-TH")} บาท</b> ({est.minutes} นาที)
          {est.headroom != null && <> · งบค่าล่วงเวลาคงเหลือ {Math.round(est.headroom).toLocaleString("th-TH")} บาท → หลังคำขอนี้เหลือ {Math.round(est.headroom - est.cost).toLocaleString("th-TH")} บาท</>}
          {est.over && <div className="mt-1 font-semibold">เกินงบประมาณค่าล่วงเวลา — ขอได้ แต่ต้องเขียนเหตุผล และผู้อนุมัติจะเห็นเครื่องหมายเตือน</div>}
        </div>
      )}
      {est?.over && (
        <label className="block text-xs font-medium text-slate-600">เหตุผลที่ต้องขอค่าล่วงเวลาเกินงบประมาณ
          <textarea className="input mt-1 w-full" rows={2} maxLength={300} placeholder="เช่น ลูกค้าเยอะผิดปกติ / พนักงานลา ต้องมีคนปิดร้าน" value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
      )}
      {err && <p className="text-xs text-rose-600">{err}</p>}
      {msg && <p className="text-xs text-emerald-700 font-medium">{msg}</p>}
      {pinOpen && (
        <PinPromptModal
          title="ยืนยันเพิ่มค่าล่วงเวลา"
          description={<>
            เพิ่มค่าล่วงเวลาวันที่ {date}
            {validFrom && <> · เข้าก่อน <b>{from}</b> น.</>}
            {validUntil && <> · ถึง <b>{until}</b> น.</>}
            {" "}— กระทบเงินเดือน ต้องใส่ PIN
          </>}
          submitLabel="เพิ่มค่าล่วงเวลา"
          onSubmit={submit}
          onClose={() => setPinOpen(false)}
        />
      )}
    </div>
  );
}
