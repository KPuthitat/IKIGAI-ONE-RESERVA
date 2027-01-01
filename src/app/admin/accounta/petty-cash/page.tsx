import type { Metadata } from "next";
import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { listCategoriesForBranch } from "@/lib/accounta-db";
import { fundBalance, getFund, listEntries } from "@/lib/petty-cash";
import { directTopupBlocked, listTopups, roomForRequest } from "@/lib/petty-topup";
import { kbizAccount, listKbizPayments } from "@/lib/petty-bank";
import PettyCashClient from "./PettyCashClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ACCOUNTA · เงินสดย่อย" };

export default function PettyCashPage() {
  const user = requirePermission("accounta.manage");
  const branchId = user.activeBranchId ?? null;
  if (branchId == null) {
    return (
      <div className="space-y-4">
        <Link href="/admin/accounta" className="text-sm text-slate-500 hover:text-brand">← กลับ ACCOUNTA</Link>
        <div className="card text-sm text-slate-500">กรุณาเลือกสาขาที่มุมบนซ้ายก่อน แล้วเปิดหน้านี้อีกครั้ง</div>
      </div>
    );
  }
  const db = getDb();
  const branch = db.prepare("SELECT name FROM branches WHERE id = ?").get(branchId) as { name: string } | undefined;
  const staff = db.prepare(`SELECT DISTINCT u.id, COALESCE(u.title_prefix,'') || u.display_name AS name
      FROM users u JOIN user_branches ub ON ub.user_id = u.id AND ub.branch_id = ?
      WHERE u.status NOT IN ('disabled','resigned','terminated') AND u.role IN ('staff','admin','super_admin')
      ORDER BY u.display_name COLLATE NOCASE`).all(branchId) as Array<{ id: number; name: string }>;
  const fund = getFund(branchId);
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  return (
    <div className="space-y-4">
      <Link href="/admin/accounta" className="text-sm text-slate-500 hover:text-brand">← กลับ ACCOUNTA</Link>
      <div>
        <h1 className="text-2xl font-bold text-slate-800">เงินสดย่อย</h1>
        <p className="mt-1 text-sm text-slate-500">สาขา <b>{branch?.name ?? `#${branchId}`}</b> · ผู้ถือเงินคนเดียว วงเงินคงที่ จ่ายแล้วประทับตรา ไม่แก้ไข ยกเลิกได้พร้อมเหตุผล</p>
      </div>
      <PettyCashClient
        staff={staff}
        fund={fund}
        balance={fund ? fundBalance(fund.id) : 0}
        entries={fund ? listEntries(fund.id) : []}
        categories={listCategoriesForBranch(branchId).map((c) => c.label)}
        today={today}
        topups={fund ? listTopups(fund.id) : []}
        requestRoom={fund ? roomForRequest(fund.id, fund.limitAmount) : 0}
        directBlocked={directTopupBlocked()}
        banks={getDb().prepare("SELECT id, name FROM accounta_cash_accounts WHERE active = 1 AND type = 'bank' ORDER BY name COLLATE NOCASE").all() as Array<{ id: number; name: string }>}
        kbiz={(() => { const a = kbizAccount(); return a ? { accountName: a.name, payments: listKbizPayments(branchId) } : null; })()}
        meId={user.id}
        isOwner={user.role === "super_admin"}
      />
    </div>
  );
}
