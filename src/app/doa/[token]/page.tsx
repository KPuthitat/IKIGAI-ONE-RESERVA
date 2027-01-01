import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { timingSafeEqual } from "node:crypto";
import { currentDoaSheet, doaShareToken } from "@/lib/pr-authority-admin";
import DoaSheetView from "@/app/components/DoaSheetView";

// Public, no login (owner 2027-01-02): read live from the database on every request, so it is always the current authority.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "อำนาจอนุมัติใบขอซื้อ", robots: { index: false, follow: false } };

export default function PublicDoaPage({ params }: { params: { token: string } }) {
  const saved = doaShareToken();
  const a = Buffer.from(params.token), b = Buffer.from(saved ?? "");
  if (!saved || a.length !== b.length || !timingSafeEqual(a, b)) notFound();
  return (
    <main className="mx-auto max-w-5xl space-y-4 p-4 sm:p-6">
      <DoaSheetView sheet={currentDoaSheet()} />
    </main>
  );
}
