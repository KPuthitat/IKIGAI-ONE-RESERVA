import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { listMine, myOffers } from "@/lib/leave-yearend";
import YearEndClient from "./YearEndClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "สิทธิ์วันลาคงเหลือปีที่ผ่านมา" };

export default function LeaveYearEndPage() {
  const user = requireUser();
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div>
        <h1 className="text-xl font-bold text-slate-800">สิทธิ์วันลาคงเหลือปีที่ผ่านมา</h1>
        <p className="mt-1 text-sm text-slate-500">วันที่ยังไม่ได้ใช้ของปีที่แล้ว เลือกได้ว่าจะขอรับเป็นเงิน หรือสะสมไว้ใช้ในปีนี้ ผู้จัดการจะอนุมัติ</p>
      </div>
      <YearEndClient offers={myOffers(user.id)} history={listMine(user.id)} />
    </div>
  );
}
