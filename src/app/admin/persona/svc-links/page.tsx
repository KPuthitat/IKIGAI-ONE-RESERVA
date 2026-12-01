import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { canManageSvcLinks, listLinksForTarget } from "@/lib/svc-links";
import SvcLinksClient from "./SvcLinksClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "กำหนดผู้ร่วมรับเซอร์วิสชาร์จข้ามบริษัท" };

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
        <h1 className="text-xl font-bold mt-1">กำหนดผู้ร่วมรับเซอร์วิสชาร์จข้ามบริษัท</h1>
        <p className="text-sm text-slate-600 mt-1">
          ใช้กำหนดให้พนักงานที่ปฏิบัติงานที่สาขาของบริษัทอื่น มีส่วนร่วมในการคำนวณเซอร์วิสชาร์จของสาขา <b>{branchName}</b> ตามชั่วโมงที่ลงเวลา
          ณ สาขาต้นทาง นับตั้งแต่วันที่มีผล โดยใช้หลักเกณฑ์เดิมทุกประการ (ไม่เกิน 8 ชั่วโมงต่อวันเว้นแต่ได้รับอนุมัติทำงานล่วงเวลา
          ไม่นับวันที่บันทึกเวลาไม่ครบถ้วนหรือไม่มีกะตามตารางงาน) และมีผลเฉพาะเดือนที่ยังไม่ปิดยอด
        </p>
        <p className="text-xs text-slate-500 mt-1">
          สาขาปลายทางคือสาขาที่เลือกอยู่ด้านบนของหน้าจอ (ขณะนี้: <b>{branchName}</b>) หากต้องการกำหนดให้สาขาอื่น กรุณาเปลี่ยนสาขาก่อน
        </p>
      </div>
      <SvcLinksClient initial={listLinksForTarget(branchId)} />
    </div>
  );
}
