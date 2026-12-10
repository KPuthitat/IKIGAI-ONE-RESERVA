import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { canSupervise, pendingForSupervisor, todayBkk } from "@/lib/pr-delegation";
import DelegationsClient from "./DelegationsClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ACCOUNTA · รับทราบการคีย์ใบขอซื้อแทน" };

// A supervisor acknowledges that a staff member keys purchase requests in their place today (owner 2026-12-05).
export default function DelegationsPage() {
  const user = requireUser();
  const supervises = (getDb().prepare("SELECT branch_id FROM user_branches WHERE user_id = ?").all(user.id) as Array<{ branch_id: number }>).some((b) => canSupervise(user.id, b.branch_id))
    || user.role === "super_admin";
  if (!supervises) redirect("/staff/inventa");
  const pending = pendingForSupervisor(user.id);
  const today = getDb().prepare(
    `SELECT d.id, b.name AS branch, u.display_name AS delegate, d.valid_date AS validDate
       FROM pr_delegations d JOIN branches b ON b.id = d.branch_id JOIN users u ON u.id = d.delegate_user_id
      WHERE d.status = 'acknowledged' AND d.valid_date = ? AND d.supervisor_user_id = ? ORDER BY d.id DESC`
  ).all(todayBkk(), user.id) as Array<{ id: number; branch: string; delegate: string; validDate: string }>;
  return (
    <div className="space-y-4">
      <div>
        <Link href="/staff/inventa/purchasing/requests" className="text-sm text-slate-500 hover:text-brand">← กลับ งบ/ใบขอซื้อ/ใบสั่งซื้อ</Link>
        <h1 className="text-2xl font-bold text-slate-800 mt-1">รับทราบการคีย์ใบขอซื้อแทนหัวหน้างาน</h1>
        <p className="text-sm text-slate-500">พนักงานที่ทำแทนต้องได้รับการรับทราบจากหัวหน้างานก่อนจึงคีย์ใบขอซื้อวัตถุดิบได้ · มีผลเฉพาะวันนี้ (ถึงเที่ยงคืน) ทำได้เฉพาะคีย์/แก้/ส่งใบขอซื้อและดูโควตา ส่วนออกใบสั่งซื้อรับของ ผูกบิล และอนุมัติยังเป็นของผู้บริหาร</p>
      </div>
      <DelegationsClient initialPending={pending.map((d) => ({ id: d.id, branch: d.branchName, delegate: d.delegateName, note: d.note, requestedAt: d.requestedAt }))} initialToday={today} />
    </div>
  );
}
