// /staff/newyear — กระดานคำอวยพรปีใหม่ (owner 2027-01-01): ทุกคนอ่านคำอวยพรของเพื่อนร่วมงานและส่งของตัวเองได้
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import WishBoard from "@/app/components/WishBoard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "กระดานคำอวยพรปีใหม่" };

export default function NewYearWishesPage() {
  requireUser();
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-xl font-bold text-slate-800">กระดานคำอวยพรปีใหม่</h1>
      <WishBoard />
    </div>
  );
}
