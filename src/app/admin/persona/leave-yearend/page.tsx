import type { Metadata } from "next";
import { requireAdmin } from "@/lib/auth";
import { listAll, listRules } from "@/lib/leave-yearend";
import AdminYearEndClient from "./AdminYearEndClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "PERSONA · สิทธิ์วันลาคงเหลือสิ้นปี" };

export default function AdminLeaveYearEndPage({ searchParams }: { searchParams: { year?: string } }) {
  const user = requireAdmin();
  const thisYear = Number(new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 4));
  const fromYear = Number(searchParams.year) || thisYear - 1;
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-slate-800">สิทธิ์วันลาคงเหลือสิ้นปี</h1>
        <p className="mt-1 text-sm text-slate-500">พนักงานเลือกขอรับเป็นเงินหรือสะสมวันลาคงเหลือของปีที่ผ่านมา ผู้จัดการอนุมัติที่นี่ ยอดที่ขอรับเป็นเงินยังไม่เข้ารอบเงินเดือนโดยอัตโนมัติ ผู้ดูแลจ่ายแล้วกด "จ่ายแล้ว"</p>
      </div>
      <AdminYearEndClient rules={listRules()} choices={listAll(fromYear)} fromYear={fromYear} isOwner={user.role === "super_admin"} />
    </div>
  );
}
