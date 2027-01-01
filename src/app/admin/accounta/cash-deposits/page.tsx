import type { Metadata } from "next";
import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { bkkToday, listDeposits, listMovements, position } from "@/lib/cash-deposits";
import CashDepositsClient from "./CashDepositsClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ACCOUNTA · นำฝากเงินสด" };

export default function CashDepositsPage() {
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
  const banks = db.prepare("SELECT id, name FROM accounta_cash_accounts WHERE active = 1 AND type = 'bank' ORDER BY name COLLATE NOCASE").all() as Array<{ id: number; name: string }>;
  return (
    <div className="space-y-4">
      <Link href="/admin/accounta" className="text-sm text-slate-500 hover:text-brand">← กลับ ACCOUNTA</Link>
      <div>
        <h1 className="text-2xl font-bold text-slate-800">นำฝากเงินสดจากลิ้นชัก</h1>
        <p className="mt-1 text-sm text-slate-500">สาขา <b>{branch?.name ?? `#${branchId}`}</b> · การนำฝากเป็นการย้ายเงินจากลิ้นชักเข้าบัญชีธนาคาร (กระแสเงินสด) ไม่ใช่รายรับใหม่ และไม่กระทบกำไรขาดทุน</p>
      </div>
      <CashDepositsClient position={position(branchId)} deposits={listDeposits(branchId)} movements={listMovements(branchId)} banks={banks} today={bkkToday()} meId={user.id} isOwner={user.role === "super_admin"} />
    </div>
  );
}
