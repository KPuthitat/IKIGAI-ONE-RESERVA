import type { Metadata } from "next";
import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { getSystemSettings } from "@/lib/db";
import {
  listBranches, listCompanies, listVendors, listExpenses, summarise, ocrUsageStats,
  listCategories, categoryScope, listPaymentMethods, categoryBudget, listPaymentChannels, vendorLastBills
} from "@/lib/accounta-db";
import { listUnpaidAdvancePos } from "@/lib/payment-reminders";
import { fmtMoney } from "@/lib/format";
import ExpensesClient from "./ExpensesClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ACCOUNTA · รายจ่าย" };

function thisMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

export default function AccountaExpensesPage({ searchParams }: { searchParams: { month?: string } }) {
  const user = requirePermission("accounta.manage");
  // Honour ?month so deep-links from บัญชีรายวัน land on the month that has the
  // data (owner 2026-06-29) — was always the current month, so old links showed
  // an empty list when the bill was in another month.
  const month = /^\d{4}-\d{2}$/.test(searchParams.month ?? "") ? searchParams.month! : thisMonth();
  const settings = getSystemSettings();
  const ocrAvailable = !!settings.accounta_ocr_enabled && !!process.env.ANTHROPIC_API_KEY;
  const expenseChannels = user.activeBranchId != null
    ? listPaymentChannels(user.activeBranchId, "expense").map((c) => c.label)
    : [];
  // Vendor options + each vendor's most-recent bill snapshot for auto-prefill.
  const vendorLast = vendorLastBills(user.activeBranchId ?? null);
  const vendorOpts = listVendors(user.activeBranchId ?? null).map((v) => ({
    ...v, last_bill: vendorLast[v.name] ?? null
  }));

  const unpaidPos = listUnpaidAdvancePos(user.activeBranchId ?? null);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <Link href="/admin/accounta" className="text-sm text-slate-500 hover:text-brand">
          ← กลับ ACCOUNTA
        </Link>
        <div className="flex items-center gap-3">
          {user.role === "super_admin" && (
            <Link href="/admin/accounta/drive" className="text-sm text-brand hover:underline">
              Google Drive ↗
            </Link>
          )}
          <Link href="/admin/accounta/daybook" className="text-sm text-brand hover:underline">
            ดูบัญชีรายวัน (แบบเอกเซล) →
          </Link>
        </div>
      </div>
      <div>
        <h1 className="text-2xl font-bold text-slate-800">รายจ่าย · ตรวจ/แก้ไข</h1>
        <p className="text-sm text-slate-500 mt-1">
          ดู/แก้ไขเอกสารผู้จำหน่ายที่ลงไว้ แยกตามเดือน → วัน · ภาษีซื้อเรียลไทม์ · เพิ่มรายการใหม่สะดวกกว่าที่{" "}
          <Link href="/admin/accounta/daybook" className="text-brand hover:underline">บัญชีรายวัน</Link>
        </p>
        <p className="text-[11px] text-slate-400 mt-1 bg-slate-50 border border-slate-200 rounded-md px-2.5 py-1.5 inline-block">
          หมายเหตุ: การลงบันทึกนี้ใช้เพื่อช่วยติดตามรายรับ-รายจ่ายภายในเท่านั้น ไม่ได้อ้างอิงหลักการบัญชี
          และไม่ใช้แทนงบการเงิน/เอกสารทางบัญชีอย่างเป็นทางการ
        </p>
      </div>
      {unpaidPos.length > 0 && (
        <section className="card space-y-3 !border-amber-200 bg-amber-50/50" aria-label="ใบสั่งซื้อจ่ายล่วงหน้าที่ยังไม่ชำระ">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-bold text-slate-800">ใบสั่งซื้อรอชำระเงิน (ชำระล่วงหน้า)</h2>
              <p className="text-xs text-slate-500">ผู้ขายรอรับเงินก่อนส่งของ · ชำระแล้วให้บันทึกที่ใบสั่งซื้อ ระบบจะเตือนทุกเช้าจนกว่าจะบันทึก</p>
            </div>
            <span className="pill pill-amber !px-3 !py-1.5 !text-sm">{unpaidPos.length} รายการ · ฿{fmtMoney(unpaidPos.reduce((s, p) => s + p.total, 0))}</span>
          </div>
          <ul className="divide-y divide-amber-100 rounded-2xl bg-white">
            {unpaidPos.map((p) => (
              <li key={p.prId} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-slate-800">{p.vendorName || "ไม่ระบุผู้ขาย"}</div>
                  <div className="text-xs text-slate-500">{p.poNo} · {p.branchName} · ออกเมื่อ {p.issuedAt.slice(0, 10)}</div>
                </div>
                <div className="font-mono font-bold tabular-nums text-slate-800">฿{fmtMoney(p.total)}</div>
                <Link href={`/staff/inventa/purchasing/orders?pr=${p.prId}`} className="btn-sm !min-h-[40px]">เปิดใบสั่งซื้อ</Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      <ExpensesClient
        month={month}
        activeBranchId={user.activeBranchId}
        branches={listBranches()}
        companies={listCompanies()}
        vendors={vendorOpts}
        categories={listCategories()}
        catScope={categoryScope()}
        paymentMethods={listPaymentMethods()}
        expenseChannels={expenseChannels}
        // Branch-locked to the active branch (owner 2026-07-03) — like the
        // daybook. Switch branch via the top pill. Drafts stay global (review
        // inbox, assigned to a branch on confirm).
        initialExpenses={listExpenses({ month, branchId: user.activeBranchId })}
        initialSummary={summarise(month, user.activeBranchId)}
        initialDrafts={listExpenses({ reviewStatus: "draft" })}
        initialBudget={categoryBudget(month, user.activeBranchId)}
        ocrAvailable={ocrAvailable}
        ocrUsage={ocrUsageStats(month)}
      />
    </div>
  );
}
