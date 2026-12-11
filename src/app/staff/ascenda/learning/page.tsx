import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { itemsForUser, bangkokMonth } from "@/lib/learning";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "การเรียนรู้ · ASCENDA" };

export default function StaffLearningPage() {
  const me = requireUser();
  const items = itemsForUser(me.id);
  const month = bangkokMonth(new Date().toISOString());
  const doneThisMonth = items.filter((i) => i.completedAt && bangkokMonth(i.completedAt) === month);
  const minutes = doneThisMonth.reduce((s, i) => s + i.minutes, 0);
  const todo = items.filter((i) => !i.completedAt);
  const done = items.filter((i) => i.completedAt);
  const row = (i: (typeof items)[number]) => (
    <Link key={i.id} href={`/staff/ascenda/learning/${i.id}`} className="card block hover:border-brand">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-semibold text-slate-800">{i.title}</div>
          <div className="text-xs text-slate-500">อ่านประมาณ {i.minutes} นาที{i.dueDate ? ` · ภายใน ${i.dueDate.split("-").reverse().join("/")}` : ""}</div>
        </div>
        <span className={`tag shrink-0 ${i.completedAt ? "tag-ok" : "tag-warn"}`}>{i.completedAt ? "อ่านจบแล้ว" : "รออ่าน"}</span>
      </div>
    </Link>
  );
  return (
    <div className="space-y-4 max-w-xl">
      <div>
        <Link href="/staff/ascenda" className="text-sm text-slate-500 hover:text-brand">← ASCENDA</Link>
        <h1 className="text-2xl font-bold text-slate-800 mt-2">การเรียนรู้</h1>
        <p className="text-sm text-slate-500">เดือนนี้คุณอ่านจบ {doneThisMonth.length} เรื่อง · เครดิตการอบรม {minutes} นาที</p>
      </div>
      {todo.length > 0 && <section className="space-y-2"><h2 className="font-bold text-slate-700">รออ่าน</h2>{todo.map(row)}</section>}
      {done.length > 0 && <section className="space-y-2"><h2 className="font-bold text-slate-700">อ่านจบแล้ว</h2>{done.map(row)}</section>}
      {items.length === 0 && <div className="card text-center py-10 text-sm text-slate-500">ยังไม่มีบทความที่ส่งถึงคุณ</div>}
    </div>
  );
}
