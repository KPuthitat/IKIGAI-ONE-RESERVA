import type { Metadata } from "next";
import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { allPositions, listRules, listSweepTransfers } from "@/lib/account-sweep";
import { listBankAccounts } from "@/lib/bank-recon";
import SweepClient from "./SweepClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ACCOUNTA · ตัดยอดรายวัน" };

export default function SweepPage() {
  requirePermission("accounta.manage");
  return (
    <div className="space-y-4">
      <Link href="/admin/accounta" className="text-sm text-slate-500 hover:text-brand">← กลับ ACCOUNTA</Link>
      <SweepClient accounts={listBankAccounts().map((a) => ({ id: a.id, name: a.nickname || a.name }))} rules={listRules()} positions={allPositions()} transfers={listSweepTransfers()} />
    </div>
  );
}
