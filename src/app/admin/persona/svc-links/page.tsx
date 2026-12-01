import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { canManageSvcLinks, listLinksForTarget } from "@/lib/svc-links";
import SvcLinksClient from "./SvcLinksClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "นับ SVC ข้ามสาขา" };

// Owner 2026-12-01 — pull people who clock at another company's branch into THIS branch's SVC pool.
export default function SvcLinksPage() {
  const user = requireAdmin();
  const branchId = user.activeBranchId;
  const actor = { id: user.id, role: user.role, adminBranchIds: user.adminBranchIds };
  if (!branchId || !canManageSvcLinks(actor, branchId)) {
    return <div className="card text-sm text-slate-600">หน้านี้สำหรับผู้ดูแลระบบของบริษัทปลายทางเท่านั้น</div>;
  }
  const branchName = user.branches.find((b) => b.id === branchId)?.name ?? "";
  return (
    <div className="space-y-4">
      <div>
        <Link href="/admin/persona/employees" className="text-xs text-slate-500 underline">← พนักงาน</Link>
        <h1 className="text-xl font-bold mt-1">เพิ่มพนักงานจากสาขาอื่นเข้ากอง SVC</h1>
        <p className="text-sm text-slate-600 mt-1">
          ชั่วโมงที่คนเหล่านี้ลงเวลา<b>ที่สาขาต้นทาง</b>จะถูกนับในกอง SVC ของ <b>{branchName}</b> ตามวันที่มีผล
          (กฎเดิมครบ: เพดาน 8 ชม./วัน เว้นแต่มี OT, ตัดวันตอกบัตรไม่ครบ/ไม่มีกะ) ใช้กับเดือนที่ยังไม่ปิดยอดเท่านั้น
        </p>
      </div>
      <SvcLinksClient initial={listLinksForTarget(branchId)} />
    </div>
  );
}
