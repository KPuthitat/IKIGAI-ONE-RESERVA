// /admin/persona/service-charge/company — company-wide Service Charge (owner
// 2026-08-18). One page for the whole company: branches pay out the same day, so
// the owner wants a combined total with a per-branch split for anyone who worked
// more than one branch ("ได้จากสาขาไหนเท่าไหร่"). A per-month "รวมกอง" toggle pools
// every branch's เซอร์วิสชาร์จ and splits it by hours across everyone who worked that day —
// so a worker at a branch that entered no เซอร์วิสชาร์จ (a new HYPO) still gets a share.

import { Fragment } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { requireAdmin, userCanViewPayroll } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { fmtMoney } from "@/lib/format";
import { getLang } from "@/lib/lang-server";
import { t } from "@/lib/i18n";
import {
  computeCompanySvcSummary,
  companySvcPayoutState,
  isSharedSvcMonth,
  sharedPoolBranchIds,
  isManualSvcMonth,
  svcPayoutIsCompanyWide,
  listSvcLineReviews,
  listSvcLineTransfers,
  listManualMeetingFees,
  meetingFeeByUserCompany,
  dutyFeeByUserCompany,
  SVC_STAFF_SHARE_RATIO,
  SVC_COMPANY_SHARE_RATIO
} from "@/lib/service-charge";
import SharedPoolToggle from "./SharedPoolToggle";
import CompanySvcPayoutActions from "./CompanySvcPayoutActions";
import SvcGrossOverrideEditor from "./SvcGrossOverrideEditor";
import CompanySvcCalcModal from "./CompanySvcCalcModal";
import SvcForfeitExemptButton from "../SvcForfeitExemptButton";
import SvcAttendancePanel, { type PanelRow } from "./SvcAttendancePanel";
import { svcAttendanceApplies, getSvcCriteriaReview, pendingLeaveCountForMonth } from "@/lib/svc-attendance";
import SvcReviewButton from "../SvcReviewButton";
import SvcTransferButton from "../SvcTransferButton";
import SvcMeetingFeeSummary from "./SvcMeetingFeeSummary";
import { dutyPayoutReview } from "@/lib/special-duty-payout";
import CollapsibleCard from "./CollapsibleCard";
import { meetingFeeReview, logTime, type MeetingLogNote } from "@/lib/svc-meeting-review";
import SvcMeetingFeeEditor from "../SvcMeetingFeeEditor";
import SvcDeductionEditor from "../SvcDeductionEditor";
import OwlMascot from "../../../../components/OwlMascot";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Service Charge · รวมทั้งบริษัท · PERSONA" };

const LOG_NOTE_TH: Record<MeetingLogNote, string> = {
  ok: "ได้เบี้ย", open: "ยังไม่กดจบ (ยังไม่มีเบี้ย)", short: "ไม่ถึง 15 นาที", exempt: "ไม่รับเบี้ยประชุม", absent: "ไม่ได้เข้าร่วม"
};
const LOG_NOTE_TONE: Record<MeetingLogNote, string> = {
  ok: "text-emerald-700", open: "text-amber-600 font-medium", short: "text-slate-500", exempt: "text-slate-400", absent: "text-slate-400"
};

export default function CompanyServiceChargePage({
  searchParams
}: {
  searchParams: { month?: string };
}) {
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
  const branchRow = db.prepare("SELECT id, name, company_id FROM branches WHERE id = ?")
    .get(user.activeBranchId) as { id: number; name: string; company_id: number | null } | undefined;
  if (!branchRow?.company_id) {
    return (
      <div className="card text-sm text-slate-600">
        สาขานี้ยังไม่ได้ผูกกับบริษัท — ตั้งค่าบริษัทของสาขาก่อนที่ /admin/companies
      </div>
    );
  }
  const company = db.prepare("SELECT id, name_th FROM companies WHERE id = ?")
    .get(branchRow.company_id) as { id: number; name_th: string } | undefined;

  // Default month = current Bangkok month
  const nowBkk = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const currentMonth = nowBkk.toISOString().slice(0, 7);
  const month = searchParams.month || currentMonth;

  const summary = computeCompanySvcSummary(branchRow.company_id, month);
  const shared = isSharedSvcMonth(branchRow.company_id, month);
  const companyBranches = db.prepare("SELECT id, name FROM branches WHERE company_id = ? ORDER BY display_order, name").all(branchRow.company_id) as Array<{ id: number; name: string }>;
  const pooledIds = sharedPoolBranchIds(branchRow.company_id, month) ?? companyBranches.map((b) => b.id);
  const manual = isManualSvcMonth(month);
  const canManagePayout = userCanViewPayroll(user);
  // "ตรวจแล้ว" sign-off state per person for this month (owner 2026-09-20).
  const reviews = listSvcLineReviews(month);
  const transfers = listSvcLineTransfers(month);
  const transferredCount = summary.rows.filter((r) => transfers.has(r.userId)).length;
  const reviewedCount = summary.rows.filter((r) => reviews.has(r.userId)).length;
  // Manual lump-sum meeting fees for the month (owner 2026-09-20) — paid WITH the
  // service charge; the amount here is gross (pre-WHT).
  const meetingFees = listManualMeetingFees(month);
  // เบี้ยประชุมจากการเข้าประชุมผู้บริหารของเดือนนี้ (owner 2026-10-20) — shown as its own card
  const mtgReview = meetingFeeReview(month, branchRow.company_id);
  // The month's เบี้ยประชุม per person (this company) — folded into each row's รวม / สุทธิ and the totals
  const mtgByUser = new Map<number, { gross: number; wht: number; net: number }>();
  for (const m of meetingFeeByUserCompany(month).values()) {
    if (m.companyId !== branchRow.company_id) continue;
    const cur = mtgByUser.get(m.userId) ?? { gross: 0, wht: 0, net: 0 };
    mtgByUser.set(m.userId, { gross: cur.gross + m.mtgGross, wht: cur.wht + m.mtgWht, net: cur.net + m.mtgNet });
  }
  const mtgTotals = [...mtgByUser.values()].reduce((a, m) => ({ gross: a.gross + m.gross, wht: a.wht + m.wht, net: a.net + m.net }), { gross: 0, wht: 0, net: 0 });

  // ค่าตอบแทนตำแหน่งงานพิเศษ (owner 2026-11-01) — paid on the SAME day as the service charge, so it sits in
  // every total here exactly like the meeting fee, with its own card listing who and how many days.
  const dutyReview = dutyPayoutReview(month, branchRow.company_id);
  const dutyByUser = new Map<number, { gross: number; wht: number; net: number }>();
  for (const d of dutyFeeByUserCompany(month).values()) {
    if (d.companyId !== branchRow.company_id) continue;
    const cur = dutyByUser.get(d.userId) ?? { gross: 0, wht: 0, net: 0 };
    dutyByUser.set(d.userId, { gross: cur.gross + d.dutyGross, wht: cur.wht + d.dutyWht, net: cur.net + d.dutyNet });
  }
  const dutyTotals = [...dutyByUser.values()].reduce((a, m) => ({ gross: a.gross + m.gross, wht: a.wht + m.wht, net: a.net + m.net }), { gross: 0, wht: 0, net: 0 });
  // Everything paid on top of the service-charge share itself
  const extraTotals = { gross: mtgTotals.gross + dutyTotals.gross, wht: mtgTotals.wht + dutyTotals.wht, net: mtgTotals.net + dutyTotals.net };

  // Company-wide payout (close/pay/post to ACCOUNTA, split per branch) — only in
  // shared "รวมกอง" mode (owner 2026-09-03). In that mode the per-branch page hides
  // its own payout buttons, so the month is settled here once.
  const payoutState = svcPayoutIsCompanyWide(branchRow.company_id, month) && canManagePayout
    ? companySvcPayoutState(branchRow.company_id, month) : null;
  // Manual gross override is editable only while the company month is still draft.
  const canEditGross = !!payoutState && payoutState.status === "draft";
  const postedTotals = payoutState && payoutState.status === "posted"
    ? (db.prepare(`
        SELECT COALESCE(SUM(total_net), 0) AS net, COALESCE(SUM(total_wht), 0) AS wht, MIN(posted_at) AS posted_at
        FROM svc_payout_batches s JOIN branches b ON b.id = s.branch_id
        WHERE b.company_id = ? AND s.year_month = ?
      `).get(branchRow.company_id, month) as { net: number; wht: number; posted_at: string | null })
    : null;

  // Attendance criteria review (owner 2026-10-07) — one row per person across all
  // branches. Only for computed months from the start month.
  const attendanceOn = !manual && svcAttendanceApplies(month);
  const attendanceRows: PanelRow[] = attendanceOn
    ? summary.rows
        .filter((r) => r.attendance)
        .map((r) => {
          const a = r.attendance!;
          return {
            userId: r.userId, name: r.displayName,
            scheduledDays: a.scheduledDays, computable: a.computable, tracksAttendance: a.tracksAttendance,
            absent: a.absent, late: a.late, leave: a.leave, counted: a.counted, waived: a.waived, pct: a.pct,
            tier: a.tier, events: a.events,
            forfeited: r.forfeited, halved: !!r.halved,
            monthExempted: r.exempted, monthExemptReason: r.exemptReason,
            netNote: r.halved && (r.penaltyAmount ?? 0) > 0 ? `หักครึ่ง ฿${fmtMoney(r.penaltyAmount ?? 0)} เข้าบริษัท` : null
          };
        })
        .sort((x, y) => y.pct - x.pct || x.name.localeCompare(y.name, "th"))
    : [];
  // The panel is editable only while the company month is still a draft.
  const payoutLocked = (() => {
    const st = companySvcPayoutState(branchRow.company_id, month).status;
    return st !== "draft";
  })();

  // What the "พิจารณาเกณฑ์แล้วหรือยัง" confirmation shows before the month is closed.
  const criteria = attendanceOn ? {
    people: attendanceRows.length,
    full: attendanceRows.filter((r) => r.monthExempted || r.tier === "full").length,
    half: attendanceRows.filter((r) => !r.monthExempted && r.tier === "half").length,
    none: attendanceRows.filter((r) => !r.monthExempted && r.tier === "none").length,
    waivedEvents: attendanceRows.reduce((n, r) => n + r.waived, 0),
    unreviewedLines: summary.rows.length - reviewedCount,
    pendingLeaves: pendingLeaveCountForMonth(summary.branches.map((b) => b.branchId), month)
  } : null;
  const criteriaReview = attendanceOn ? getSvcCriteriaReview(branchRow.company_id, month) : null;

  // 12-month picker
  const monthOptions: string[] = [];
  for (let i = 0; i < 12; i++) {
    const d = new Date(Date.UTC(nowBkk.getUTCFullYear(), nowBkk.getUTCMonth() - i, 1));
    monthOptions.push(d.toISOString().slice(0, 7));
  }

  // Group by ประเภทพนักงาน × โหมดภาษี (owner 2026-09-03: แยกให้เห็นสัดส่วน —
  // พนักงานประจำ ในระบบ/นอกระบบ, พาร์ทไทม์). Each is a labelled section so the
  // SSO-vs-WHT split (who has 3% withheld from SVC) is obvious. PT is uniformly
  // หัก ณ ที่จ่าย. Empty sections are dropped.
  const isOther = (ty: string | null) => ty !== "ft" && ty !== "pt";
  const distGroups = [
    { key: "ft-sso", label: "พนักงานประจำ · ประกันสังคม (ในระบบ)", pick: (r: (typeof summary.rows)[number]) => r.employmentType === "ft" && r.taxMode !== "wht" },
    { key: "ft-wht", label: "พนักงานประจำ · หัก ณ ที่จ่าย (นอกระบบ)", pick: (r: (typeof summary.rows)[number]) => r.employmentType === "ft" && r.taxMode === "wht" },
    { key: "pt", label: "พาร์ทไทม์ · หัก ณ ที่จ่าย", pick: (r: (typeof summary.rows)[number]) => r.employmentType === "pt" },
    { key: "other-sso", label: "อื่นๆ · ประกันสังคม", pick: (r: (typeof summary.rows)[number]) => isOther(r.employmentType) && r.taxMode !== "wht" },
    { key: "other-wht", label: "อื่นๆ · หัก ณ ที่จ่าย", pick: (r: (typeof summary.rows)[number]) => isOther(r.employmentType) && r.taxMode === "wht" }
  ]
    .map((g) => ({ key: g.key, label: g.label, rows: summary.rows.filter(g.pick) }))
    .filter((g) => g.rows.length > 0);

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-slate-800">
            เซอร์วิสชาร์จ · รวมทั้งบริษัท
            <span className="ml-2 text-sm font-medium text-brand">· {company?.name_th ?? ""}</span>
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            สรุปยอดรวมทุกสาขา จ่ายพร้อมกันวันเดียว · แยกให้เห็นว่าใครได้จากสาขาไหนเท่าไหร่
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {canManagePayout && !manual && (
            <a
              href={`/api/admin/persona/service-charge/company/pdf?month=${month}`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs px-3 py-1.5 rounded bg-brand text-white hover:bg-brand/90 whitespace-nowrap font-medium"
            >
              PDF สำหรับบัญชี
            </a>
          )}
          <Link
            href={`/admin/persona/service-charge?month=${month}`}
            className="text-xs px-3 py-1.5 rounded border border-slate-300 text-slate-600 hover:bg-slate-50 whitespace-nowrap"
          >
            ← ดูรายสาขา ({branchRow.name})
          </Link>
        </div>
      </div>

      {/* Month picker */}
      <div className="card flex items-center gap-2 flex-wrap">
        <span className="text-sm font-bold text-slate-700">
          {t(lang, "admin.persona.svc.month")}:
        </span>
        {monthOptions.map((m) => (
          <Link
            key={m}
            href={`/admin/persona/service-charge/company?month=${m}`}
            className={`text-xs px-2.5 py-1 rounded border ${
              m === month
                ? "bg-brand text-white border-brand"
                : "border-slate-300 text-slate-600 hover:bg-slate-50"
            }`}
          >
            {m}
          </Link>
        ))}
      </div>

      {/* รวมกอง toggle — computed months only (manual months have no hours to split) */}
      {!manual && (
        <SharedPoolToggle yearMonth={month} shared={shared} canEdit={canManagePayout} branches={companyBranches} pooledIds={pooledIds} />
      )}

      {/* Company-wide close → pay → post to ACCOUNTA (split per branch) */}
      {payoutState && (
        <CompanySvcPayoutActions
          yearMonth={month}
          status={payoutState.status}
          netPayoutPreview={summary.totalNetPayout + extraTotals.net}
          totalNet={postedTotals?.net ?? summary.totalNetPayout + extraTotals.net}
          totalWht={postedTotals?.wht ?? summary.totalWht + extraTotals.wht}
          postedAt={postedTotals?.posted_at ?? null}
          incomplete={payoutState.incomplete}
          payDates={payoutState.payDates}
          hasMeetingFee={payoutState.hasMeetingFee}
          criteria={criteria}
          criteriaReview={criteriaReview}
        />
      )}

      {/* Summary cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <SummaryCard
          label="ยอด เซอร์วิสชาร์จ รวมทุกสาขา"
          value={fmtMoney(summary.totalCollected)}
        />
        <SummaryCard
          label="ส่วนของพนักงาน"
          value={fmtMoney(summary.staffPoolTotal)}
          sub={`${Math.round(SVC_STAFF_SHARE_RATIO * 100)}% ของยอดรวม`}
        />
        <SummaryCard
          label="ส่วนของบริษัท"
          value={fmtMoney(summary.companyPoolTotal)}
          sub={`${Math.round(SVC_COMPANY_SHARE_RATIO * 100)}% + ที่ถูกตัดสิทธิ์`}
        />
        <SummaryCard
          label="ยอดจ่ายจริง (สุทธิ)"
          value={fmtMoney(summary.totalNetPayout + extraTotals.net)}
          accent="emerald"
          sub={[mtgTotals.net > 0 ? `รวมเบี้ยประชุม ${fmtMoney(mtgTotals.net)}` : null, dutyTotals.net > 0 ? `รวมตำแหน่งพิเศษ ${fmtMoney(dutyTotals.net)}` : null, summary.totalWht + extraTotals.wht > 0 ? `หัก ณ ที่จ่ายรวม ${fmtMoney(summary.totalWht + extraTotals.wht)}` : null].filter(Boolean).join(" · ") || undefined}
        />
        <SummaryCard
          label="วันโอนจริง"
          value={payoutState?.payDates?.svcPayDate ?? summary.payoutDate}
          accent="brand"
          sub={payoutState?.hasMeetingFee && payoutState.payDates && payoutState.payDates.meetingPayDate !== payoutState.payDates.svcPayDate
            ? `เบี้ยประชุม ${payoutState.payDates.meetingPayDate}${dutyTotals.net > 0 ? " · ตำแหน่งพิเศษจ่ายวันนี้" : ""}`
            : dutyTotals.net > 0 ? "จ่ายพร้อมกันทุกสาขา · รวมตำแหน่งพิเศษ" : "จ่ายพร้อมกันทุกสาขา"}
        />
      </div>

      {/* Per-branch collected */}
      <div className="card">
        <div className="text-xs font-bold text-slate-600 mb-2">ยอด เซอร์วิสชาร์จ ที่เก็บได้ · แยกตามสาขา</div>
        <div className="flex flex-wrap gap-2">
          {summary.branches.map((b) => (
            <div key={b.branchId} className="rounded-lg border border-slate-200 px-3 py-1.5">
              <div className="text-[11px] text-slate-500">{b.branchName}</div>
              <div className="text-sm font-bold text-slate-800">{fmtMoney(b.totalCollected)}</div>
            </div>
          ))}
          {summary.branches.length === 0 && (
            <div className="text-sm text-slate-400">ยังไม่มีสาขาในบริษัทนี้</div>
          )}
        </div>
        {shared && (
          <div className="text-[11px] text-brand mt-2 font-medium">
            คำนวณรวมทั้งบริษัทเปิดอยู่ — คนที่ถูกส่งไปสาขาที่ยังไม่มียอด ถูกดึงเข้าไปรับส่วนแบ่งจากสาขาที่มียอด
          </div>
        )}
        {summary.totalGroupInsurance > 0 && (
          <div className="text-[11px] text-slate-500 mt-2">
            หักประกันกลุ่มรวม {fmtMoney(summary.totalGroupInsurance)} บาท (พนักงานใหม่ในช่วง ·
            ตั้งเป็นเจ้าหนี้รอนำส่งบริษัทประกัน)
          </div>
        )}
      </div>

      {attendanceOn && attendanceRows.length > 0 && (
        <SvcAttendancePanel rows={attendanceRows} yearMonth={month} canEdit={canManagePayout} locked={payoutLocked} />
      )}

      {/* เบี้ยประชุม (จากการเข้าประชุมผู้บริหาร) — จ่ายพร้อมเซอร์วิสชาร์จของเดือนนี้ */}
      <CollapsibleCard storageKey="svcMeetingFeeCardCollapsed" title="เบี้ยประชุม · ประชุมผู้บริหารเดือนนี้"
        aside={mtgReview.people.length > 0 ? `รวม ฿${fmtMoney(mtgReview.totalGross)} ก่อนภาษี (จ่ายพร้อมเซอร์วิสชาร์จ)` : undefined}>
        {mtgReview.people.length > 0 ? (
          <SvcMeetingFeeSummary key={`${month}-${mtgReview.totalGross}-${mtgReview.confirmed?.at ?? ""}`} yearMonth={month} showManual={mtgReview.hasManualToReplace}
            people={mtgReview.people}
            confirmed={mtgReview.confirmed} canEdit={canManagePayout && !payoutLocked} />
        ) : (
          <div className="text-sm text-slate-500">
            {mtgReview.beforeCutover
              ? "เดือนนี้ก่อนเริ่มจ่ายเบี้ยประชุมผ่านเซอร์วิสชาร์จ (เริ่มตั้งแต่ ก.ย. 2569) — จ่ายผ่านค่าตอบแทนแล้ว"
              : mtgReview.meetings.length === 0
                ? "เดือนนี้ไม่มีการประชุมผู้บริหารที่บันทึกไว้ในระบบ"
                : "มีการประชุมในเดือนนี้ แต่ยังไม่มีใครมีเบี้ยประชุม — เบี้ยจะคิดเมื่อผู้เข้าร่วมกด “จบการประชุม” และกรอกบันทึกครบ ดูรายการด้านล่าง"}
          </div>
        )}
        {mtgReview.meetings.length > 0 && (
          <div className="mt-3 overflow-x-auto">
            <div className="text-[11px] font-semibold text-slate-500 mb-1">การประชุมของเดือนนี้</div>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-400 border-b border-slate-200">
                  <th className="py-1 pr-3">วันที่</th><th className="py-1 pr-3">หัวข้อ</th>
                  <th className="py-1 pr-3 text-right">เชิญ</th><th className="py-1 pr-3 text-right">เข้าร่วม</th>
                  <th className="py-1 pr-3 text-right">จบแล้ว</th><th className="py-1 pr-3 text-right">เบี้ยรวม</th>
                </tr>
              </thead>
              <tbody>
                {mtgReview.meetings.map((m) => (
                  <tr key={m.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-1 pr-3 whitespace-nowrap">{m.date}</td>
                    <td className="py-1 pr-3 text-slate-700">{m.title}</td>
                    <td className="py-1 pr-3 text-right tabular-nums">{m.invited}</td>
                    <td className="py-1 pr-3 text-right tabular-nums">{m.joined}</td>
                    <td className={`py-1 pr-3 text-right tabular-nums ${m.joined > m.finished ? "text-amber-600 font-semibold" : ""}`}>{m.finished}</td>
                    <td className="py-1 pr-3 text-right tabular-nums">{m.feeTotal > 0 ? fmtMoney(m.feeTotal) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {mtgReview.logs.length > 0 && (
              <details className="mt-3 rounded-xl border border-slate-200 bg-slate-50/60 p-3" open>
                <summary className="cursor-pointer text-[11px] font-semibold text-slate-600">เวลาเข้า-ออกประชุมรายบุคคล (ใช้ประกอบการพิจารณา)</summary>
                <div className="mt-2 space-y-3">
                  {mtgReview.logs.map((lg) => (
                    <div key={lg.id}>
                      <div className="text-xs font-medium text-slate-700">{lg.date} · {lg.title}</div>
                      <table className="w-full text-xs mt-1">
                        <thead>
                          <tr className="text-left text-slate-400 border-b border-slate-200">
                            <th className="py-1 pr-3">ชื่อ</th><th className="py-1 pr-3">เข้า</th><th className="py-1 pr-3">ออก</th>
                            <th className="py-1 pr-3 text-right">นาที</th><th className="py-1 pr-3 text-right">เบี้ยตามกติกา</th><th className="py-1">หมายเหตุ</th>
                          </tr>
                        </thead>
                        <tbody>
                          {lg.rows.map((r) => (
                            <tr key={r.userId} className="border-b border-slate-100 last:border-0">
                              <td className="py-1 pr-3 text-slate-800">{r.name}</td>
                              <td className="py-1 pr-3 tabular-nums">{logTime(r.joinedAt) || "—"}</td>
                              <td className="py-1 pr-3 tabular-nums">{logTime(r.endedAt) || "—"}</td>
                              <td className="py-1 pr-3 text-right tabular-nums">{r.minutes ?? "—"}</td>
                              <td className="py-1 pr-3 text-right tabular-nums">{r.rule > 0 ? fmtMoney(r.rule) : "—"}</td>
                              <td className={`py-1 ${LOG_NOTE_TONE[r.note]}`}>{LOG_NOTE_TH[r.note]}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </div>
              </details>
            )}
            <p className="text-[11px] text-slate-400 mt-1">เบี้ยประชุมคิดจากผู้ที่ “จบแล้ว” เท่านั้น (กดจบการประชุมและกรอกบันทึกครบ) — ถ้า “เข้าร่วม” มากกว่า “จบแล้ว” แปลว่ามีคนยังไม่จบ ยังไม่มีเบี้ยของคนนั้น</p>
          </div>
        )}
      </CollapsibleCard>

      {/* ค่าตอบแทนตำแหน่งงานพิเศษ — จ่ายวันเดียวกับเซอร์วิสชาร์จ */}
      {(dutyReview.people.length > 0) && (
        <CollapsibleCard storageKey="svcDutyFeeCardCollapsed" title="ค่าตอบแทนตำแหน่งงานพิเศษ · จ่ายวันเดียวกับเซอร์วิสชาร์จ"
          aside={dutyReview.totalGross > 0 ? `รวม ฿${fmtMoney(dutyReview.totalGross)} ก่อนภาษี` : undefined}>
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th className="py-1.5 pr-3">ชื่อ</th>
                  <th className="py-1.5 pr-3 text-right">วันที่ตรวจรับแล้ว</th>
                  <th className="py-1.5 pr-3 text-right">ยังรอตรวจรับ</th>
                  <th className="py-1.5 pr-3 text-right">ก่อนภาษี</th>
                  <th className="py-1.5 pr-3 text-right">ภาษีหัก ณ ที่จ่าย</th>
                  <th className="py-1.5 pr-3 text-right">สุทธิ (หลังภาษี)</th>
                </tr>
              </thead>
              <tbody>
                {dutyReview.people.map((p) => (
                  <tr key={p.userId} className="border-b border-slate-100 last:border-0">
                    <td className="py-1.5 pr-3 text-slate-800">
                      {p.name}
                      {(dutyByUser.get(p.userId)?.wht ?? 0) > 0
                        ? <span className="pill pill-amber ml-2">หักภาษี ณ ที่จ่าย 3%</span>
                        : p.gross > 0 && <span className="pill pill-slate ml-2">ไม่หักภาษี</span>}
                    </td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{p.days || "—"}</td>
                    <td className={`py-1.5 pr-3 text-right tabular-nums ${p.pendingDays > 0 ? "text-amber-600 font-semibold" : "text-slate-400"}`}>{p.pendingDays || "—"}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{p.gross > 0 ? fmtMoney(p.gross) : "—"}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums text-amber-700">{(dutyByUser.get(p.userId)?.wht ?? 0) > 0 ? fmtMoney(dutyByUser.get(p.userId)!.wht) : "—"}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums text-emerald-700">{dutyByUser.get(p.userId) ? fmtMoney(dutyByUser.get(p.userId)!.net) : "—"}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-slate-300 font-medium">
                  <td className="py-1.5 pr-3">รวม</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{dutyReview.approvedDays}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{dutyReview.pendingDays || "—"}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{fmtMoney(dutyReview.totalGross)}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums text-amber-700">{dutyTotals.wht > 0 ? fmtMoney(dutyTotals.wht) : "—"}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums text-emerald-700">{fmtMoney(dutyTotals.net)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          {dutyReview.pendingDays > 0 && (
            <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
              ยังมี {dutyReview.pendingDays} วันที่รอตรวจรับ — วันที่ยังไม่ตรวจรับจะไม่ถูกจ่ายในรอบนี้ ตรวจรับได้ที่ <a className="underline" href={`/admin/persona/special-duty?month=${month}`}>หน้าตำแหน่งงานค่าตอบแทนพิเศษ</a> ก่อนปิดรอบ
            </p>
          )}
          <p className="mt-1 text-[11px] text-slate-400">จ่ายเฉพาะวันที่ตรวจรับแล้ว วันที่โอนเดียวกับเซอร์วิสชาร์จ · ภาษีหัก ณ ที่จ่าย 3% เฉพาะพนักงานที่หักภาษี ส่วนผู้อยู่ประกันสังคมไม่ถูกหัก</p>
        </CollapsibleCard>
      )}

      {/* Distribution */}
      <div className="card">
        <div className="flex items-center justify-between gap-2 flex-wrap mb-3">
          <h2 className="font-bold text-slate-800 text-sm">
            ส่วนแบ่งพนักงาน · ทั้งบริษัท
          </h2>
          {/* ตรวจแล้ว X/Y คน (owner 2026-09-20) — mirrors the payroll page. */}
          {summary.rows.length > 0 && (
            <span className={`text-sm font-medium ${reviewedCount === summary.rows.length ? "text-emerald-600" : "text-slate-500"}`}>
              {reviewedCount === summary.rows.length ? "✓ " : ""}ตรวจแล้ว {reviewedCount}/{summary.rows.length} คน
            </span>
          )}
          {summary.rows.length > 0 && (
            <span className={`text-sm font-medium ${transferredCount === summary.rows.length ? "text-sky-600" : "text-slate-500"}`}>
              {transferredCount === summary.rows.length ? "✓ " : ""}ทำรายการแล้ว {transferredCount}/{summary.rows.length} คน
            </span>
          )}
        </div>
        {summary.rows.length === 0 ? (
          <div className="text-center py-10">
            <OwlMascot size={80} mood="thinking" />
            <p className="text-sm text-slate-400 mt-3">
              {manual
                ? "เดือนก่อนเริ่มใช้ระบบ — ดู/กรอกยอดที่หน้ารายสาขา"
                : "ยังไม่มีข้อมูลส่วนแบ่งในเดือนนี้"}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th className="py-2 pr-3">ชื่อ</th>
                  <th className="py-2 pr-3">ได้จากสาขา</th>
                  <th className="py-2 pr-3 text-right">ชั่วโมง</th>
                  <th className="py-2 pr-3 text-right">{attendanceOn ? "ขาด/ลา/สาย" : "สาย"}</th>
                  <th className="py-2 pr-3 text-right">รวม</th>
                  <th className="py-2 pr-3 text-right">สุทธิ</th>
                  <th className="py-2 pr-3">สถานะ</th>
                  <th className="py-2 pr-3"></th>
                </tr>
              </thead>
              <tbody>
                {distGroups.map((g) => (
                  <Fragment key={g.key}>
                    <tr className="bg-slate-50">
                      <td colSpan={8} className="py-1.5 px-2 text-xs font-bold text-slate-600">
                        {g.label} ({g.rows.length} คน)
                      </td>
                    </tr>
                    {g.rows.map((r) => {
                      const hours = (r.byBranch.reduce((s, b) => s + b.minutesWorked, 0) / 60).toFixed(1);
                      const latePct = (r.lateRatio * 100).toFixed(1);
                      return (
                        <tr key={r.userId} className="border-b border-slate-100 align-top">
                          <td className="py-2 pr-3">
                            <div className="font-medium text-slate-800 flex items-center gap-1.5 flex-wrap">
                              <span>{r.displayName}</span>
                              {r.linkedFrom && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-100 text-sky-700">
                                  ลงเวลาที่ {r.linkedFrom.branchName}
                                </span>
                              )}
                              {r.taxMode === "wht" && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-700">
                                  หัก ณ ที่จ่าย
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2 pr-3">
                            <div className="flex flex-wrap gap-1">
                              {r.byBranch.map((b) => (
                                <span key={b.branchId}
                                  className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 whitespace-nowrap">
                                  {b.branchName} ฿{fmtMoney(b.grossAllocation)}
                                </span>
                              ))}
                              {r.byBranch.length === 0 && <span className="text-[10px] text-slate-400">—</span>}
                            </div>
                          </td>
                          <td className="py-2 pr-3 text-right text-slate-600">{hours}</td>
                          <td className="py-2 pr-3 text-right text-slate-500">
                            {attendanceOn
                              ? (r.attendance && r.attendance.computable && r.attendance.counted > 0
                                  ? <span title={`ขาด ${r.attendance.absent} · ลา ${r.attendance.leave} · สาย ${r.attendance.late} จาก ${r.attendance.scheduledDays} วันตามตาราง`}>
                                      {r.attendance.counted} ครั้ง · {r.attendance.pct.toFixed(1)}%
                                    </span>
                                  : "—")
                              : (r.lateMinutes > 0 ? `${latePct}%` : "—")}
                          </td>
                          <td className="py-2 pr-3">
                            <SvcGrossOverrideEditor userId={r.userId} yearMonth={month}
                              gross={r.grossAllocation} extra={mtgByUser.get(r.userId)?.gross ?? 0} dutyExtra={dutyByUser.get(r.userId)?.gross ?? 0} original={r.grossOriginal ?? null}
                              overridden={!!r.grossOverridden} canEdit={canEditGross} />
                          </td>
                          <td className="py-2 pr-3 text-right align-top">
                            <div className={`font-bold ${r.forfeited && !mtgByUser.get(r.userId) && !dutyByUser.get(r.userId) ? "text-rose-500 line-through" : "text-emerald-700"}`}>
                              {fmtMoney(r.netPayout + (mtgByUser.get(r.userId)?.net ?? 0) + (dutyByUser.get(r.userId)?.net ?? 0))}
                            </div>
                            {(dutyByUser.get(r.userId)?.net ?? 0) > 0 && (
                              <span className="block whitespace-nowrap text-[9px] font-normal text-fuchsia-700 leading-tight">รวมตำแหน่งพิเศษ {fmtMoney(dutyByUser.get(r.userId)!.net)}</span>
                            )}
                            {(mtgByUser.get(r.userId)?.net ?? 0) > 0 && (
                              <span className="block whitespace-nowrap text-[9px] font-normal text-violet-600 leading-tight">รวมเบี้ยประชุม {fmtMoney(mtgByUser.get(r.userId)!.net)}</span>
                            )}
                            {!r.forfeited && (r.foodClawback > 0 || r.otherDeductions > 0 || r.groupInsurance > 0 || r.taxMode === "wht") && (
                              <span className="block whitespace-nowrap text-[9px] font-normal text-rose-500 leading-tight">
                                {[
                                  r.foodClawback > 0 ? `ค่าอาหาร ${fmtMoney(r.foodClawback)}` : null,
                                  r.otherDeductions > 0 ? `อื่นๆ ${fmtMoney(r.otherDeductions)}` : null,
                                  r.groupInsurance > 0 ? `ประกันกลุ่ม ${fmtMoney(r.groupInsurance)}` : null,
                                  r.taxMode === "wht" ? "ภาษี 3%" : null
                                ].filter(Boolean).join(" · ")}
                              </span>
                            )}
                            {/* เบี้ยประชุม + รายการหัก อยู่ติดยอดสุทธิ (ปรับยอดสุทธิโดยตรง) — owner 2026-09-21 */}
                            <div className="flex flex-wrap items-center justify-end gap-1 mt-1.5">
                              <SvcMeetingFeeEditor
                                userId={r.userId}
                                yearMonth={month}
                                displayName={r.displayName}
                                amount={meetingFees.get(r.userId)?.amount ?? 0}
                                note={meetingFees.get(r.userId)?.note ?? null}
                                canEdit={canManagePayout}
                              />
                              <SvcDeductionEditor
                                userId={r.userId}
                                yearMonth={month}
                                displayName={r.displayName}
                                items={r.otherDeductionItems}
                                canEdit={canManagePayout}
                              />
                            </div>
                          </td>
                          <td className="py-2 pr-3">
                            {r.exempted ? (
                              <SvcForfeitExemptButton userId={r.userId} yearMonth={month}
                                forfeited={false} exempted reason={r.exemptReason}
                                canEdit={canManagePayout} />
                            ) : r.forfeited ? (
                              <div className="flex flex-col items-start gap-1">
                                <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${
                                  r.forfeitReason === "resignation" ? "bg-amber-100 text-amber-700" : "bg-rose-100 text-rose-700"
                                }`}>
                                  ✗ {r.forfeitReason === "late_20pct" ? "สายเกิน 20%" : r.forfeitReason === "attendance" ? "ขาด/ลา/สาย เกิน 50%" : "ลาออก"}
                                </span>
                                <SvcForfeitExemptButton userId={r.userId} yearMonth={month}
                                  forfeited exempted={false} reason={r.forfeitReason}
                                  canEdit={canManagePayout} />
                              </div>
                            ) : r.halved ? (
                              <div className="flex flex-col items-start gap-1">
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 font-bold">
                                  ½ ได้ครึ่ง · ขาด/ลา/สาย {r.attendance ? `${r.attendance.pct.toFixed(1)}%` : ""}
                                </span>
                                <SvcForfeitExemptButton userId={r.userId} yearMonth={month}
                                  forfeited exempted={false} reason="attendance"
                                  canEdit={canManagePayout} />
                              </div>
                            ) : (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 font-bold">
                                ✓ ได้รับ
                              </span>
                            )}
                          </td>
                          <td className="py-2 pr-3 text-right align-middle">
                            <div className="flex flex-col items-end gap-1.5">
                              <SvcReviewButton
                                userId={r.userId}
                                yearMonth={month}
                                reviewed={reviews.has(r.userId)}
                                reviewedByName={reviews.get(r.userId)?.reviewedByName ?? null}
                                canEdit={canManagePayout}
                              />
                              <SvcTransferButton
                                userId={r.userId}
                                yearMonth={month}
                                done={transfers.has(r.userId)}
                                doneByName={transfers.get(r.userId)?.reviewedByName ?? null}
                                canEdit={canManagePayout}
                              />
                              <CompanySvcCalcModal
                                displayName={r.displayName}
                                shared={summary.shared}
                                byBranch={r.byBranch}
                                grossAllocation={r.grossAllocation}
                                netAllocation={r.netAllocation}
                                forfeited={r.forfeited}
                                forfeitReason={r.forfeitReason}
                                dailyBreakdown={r.dailyBreakdown}
                                dayLedger={r.dayLedger}
                                taxMode={r.taxMode}
                                whtAmount={r.whtAmount}
                                groupInsurance={r.groupInsurance}
                                netPayout={r.netPayout}
                                foodClawback={r.foodClawback}
                                otherDeductions={r.otherDeductions}
                                otherDeductionItems={r.otherDeductionItems}
                                grossBeforePenalty={r.grossBeforePenalty}
                                penaltyAmount={r.penaltyAmount}
                                meetingFee={mtgByUser.get(r.userId) ?? null}
                                dutyFee={dutyByUser.get(r.userId) ?? null}
                              />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </Fragment>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-slate-300 font-medium">
                  <td className="py-2 pr-3" colSpan={4}>รวมทั้งหมด ({summary.rows.length} คน)</td>
                  <td className="py-2 pr-3 text-right">
                    {fmtMoney(summary.rows.reduce((s, r) => s + r.grossAllocation, 0) + extraTotals.gross)}
                  </td>
                  <td className="py-2 pr-3 text-right text-emerald-700">
                    {fmtMoney(summary.totalNetPayout + extraTotals.net)}
                    {summary.totalWht + extraTotals.wht > 0 && (
                      <span className="block text-[9px] font-normal text-rose-500">
                        หัก ณ ที่จ่ายรวม {fmtMoney(summary.totalWht + extraTotals.wht)}
                      </span>
                    )}
                  </td>
                  <td className="py-2 pr-3"></td>
                  <td className="py-2 pr-3"></td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>

      {/* Rule key */}
      <div className="card text-xs text-slate-500 space-y-1">
        <div className="font-bold text-slate-700 uppercase tracking-[0.5px] text-[10px] mb-1">
          กติกา
        </div>
        <div>· แบ่ง 60% พนักงาน / 40% บริษัท · ส่วนพนักงานแบ่งตามชั่วโมงทำงานจริง</div>
        <div>· ยอดสุทธิ = ส่วนแบ่ง − ค่าอาหารที่กลับก่อนครบกะ − ภาษี ณ ที่จ่าย 3% (เฉพาะกลุ่มหักภาษี) − ประกันกลุ่ม (พนักงานใหม่)</div>
        <div>· สายเกิน 20% ของเวลาทำงานทั้งเดือน (รวมทุกสาขา) หรือ ลาออกแบบตัดสิทธิ์ → ยอดเป็น 0</div>
        <div>· คำนวณรวมทั้งบริษัท (ถ้าเปิด): คนที่ทำสาขาที่มียอด ได้ของสาขาตัวเอง — เฉพาะคนที่ถูกส่งไปสาขายังไม่มียอด ถึงถูกดึงเข้าไปรับส่วนแบ่งจากสาขาที่มียอด</div>
        <div>· วันจ่าย: วันที่ 20 ของเดือนถัดไป · จ่ายพร้อมกันทุกสาขา</div>
      </div>
    </div>
  );
}

function SummaryCard({
  label, value, sub, accent
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: "emerald" | "amber" | "rose" | "brand";
}) {
  const valueCls =
    accent === "emerald" ? "text-emerald-700" :
    accent === "amber"   ? "text-amber-600" :
    accent === "rose"    ? "text-rose-600" :
    accent === "brand"   ? "text-brand" :
    "text-slate-800";
  return (
    <div className="card">
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`text-2xl font-bold mt-1 ${valueCls}`}>{value}</div>
      {sub && <div className="text-xs text-slate-400 mt-1">{sub}</div>}
    </div>
  );
}
