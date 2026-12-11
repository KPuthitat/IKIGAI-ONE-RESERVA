import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { LearningError, viewFor } from "@/lib/learning";
import ReadClient from "./ReadClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "บทความฝึกอบรม · ASCENDA" };

export default function StaffLearningItemPage({ params }: { params: { id: string } }) {
  const me = requireUser();
  let view;
  try { view = viewFor(Number(params.id), me.id); } catch (e) { if (e instanceof LearningError) notFound(); throw e; }
  return (
    <div className="space-y-4 max-w-xl">
      <Link href="/staff/ascenda/learning" className="text-sm text-slate-500 hover:text-brand">← การเรียนรู้</Link>
      <ReadClient view={view} />
    </div>
  );
}
