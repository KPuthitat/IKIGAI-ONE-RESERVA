import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { canModule, requireUser } from "@/lib/auth";
import { isApprover, viewerOf } from "@/lib/purchasing";
import { holdsApprovingPosition } from "@/lib/pr-authority";
import PurchasingClient from "./PurchasingClient";
import QuotaCard, { type QuotaView } from "./QuotaCard";
import { ledgerDashboard } from "@/lib/accounta-db";
import { materialQuotaFor } from "@/lib/material-budget";
import { closedWeekdaysOf } from "@/lib/purchase-quota";
import { pendingForSupervisor } from "@/lib/pr-delegation";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ACCOUNTA · งบ OPEX/CAPEX · PR/PO" };

// ระบบสำหรับผู้บริหาร: งบ OPEX/CAPEX เทียบยอดใช้จริง + ใบขอซื้อ (PR) → อนุมัติ → ใบสั่งซื้อ (PO) → รับของ → ผูกบิล (owner 2026-10-27).
export default function PurchasingPage({ searchParams }: { searchParams: { pr?: string } }) {
  const user = requireUser();
  if (!canModule(user, "accounta.manage") && !isApprover(viewerOf(user)) && !holdsApprovingPosition(user.id)) redirect("/admin");
  // Staff waiting for this person to acknowledge that they key PRs in their place (owner 2026-12-05).
  const positionOnly = !canModule(user, "accounta.manage") && !isApprover(viewerOf(user));
  let pendingAck = 0;
  try { pendingAck = pendingForSupervisor(user.id).length; } catch { pendingAck = 0; }
  // Monthly material-purchase quota for the active branch (owner 2026-12-05) — null when the branch has not enabled it.
  let quota: QuotaView | null = null;
  const branchId = user.activeBranchId ?? null;
  if (branchId != null && !positionOnly) {
    try {
      const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
      const md = ledgerDashboard(branchId, "month", today);
      const mq = materialQuotaFor(branchId, today, md.salesRevenue, md.forecast);
      if (mq) {
        quota = {
          month: today.slice(0, 7), today, daysInMonth: mq.daysInMonth,
          salesToDate: mq.salesToDate, avgDaily: mq.avgDaily, elapsedSellingDays: mq.elapsedSellingDays, sellingDaysTotal: mq.sellingDaysTotal,
          forecast: mq.xUsed, basis: mq.xBasis, cogPct: mq.budgetPct, reservePct: mq.reservePct, baseBudget: mq.baseBudget,
          reserveAmount: mq.reserveAmount, monthBudget: mq.monthBudget, prCommitted: mq.prCommitted, prCount: mq.prCount,
          billsSpent: mq.billsSpent, spent: mq.spentThisMonth, remaining: mq.remainingBudget,
          closedDates: mq.closedDates, closedWeekdays: closedWeekdaysOf(branchId)
        };
      }
    } catch { quota = null; }
  }
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        {!positionOnly && <Link href="/admin/accounta" className="text-sm text-slate-500 hover:text-brand">← กลับ ACCOUNTA</Link>}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-slate-800">Budget, PR &amp; PO</h1>
            <div className="text-base font-semibold text-slate-600">งบประมาณ OPEX / CAPEX · ใบขอซื้อ (PR) · ใบสั่งซื้อ (PO)</div>
          </div>
          {user.role === "super_admin" && <Link href="/admin/accounta/authority" className="btn-secondary text-sm">ตั้งอำนาจอนุมัติ PR</Link>}
        </div>
        <p className="max-w-3xl text-sm text-slate-500">ตั้งงบรายปีต่อสาขา เทียบกับยอดใช้จริงใน ACCOUNTA และยอดที่ผูกพันแล้ว · ผู้บริหารอนุมัติใบขอซื้อ แล้วออกใบสั่งซื้อ รับของ และผูกกับบิลที่ลงบัญชี</p>
      </div>
      {pendingAck > 0 && (
        <Link href="/admin/accounta/purchasing/delegations" className="block rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          มี {pendingAck} คำขอให้รับทราบการคีย์ PR แทนหัวหน้างาน — กดเพื่อดูและรับทราบด้วย PIN
        </Link>
      )}
      {quota && <QuotaCard q={quota} />}
      <PurchasingClient openPrId={searchParams.pr ? Number(searchParams.pr) || null : null} />
    </div>
  );
}
