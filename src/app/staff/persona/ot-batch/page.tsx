// /staff/persona/ot-batch — the supervisor files overtime for the team (owner 2026-12-13): pick the day and the area, give each person
// 30 minutes / 1 hour …, send. One LINE card goes to the staff group; the approval menu shows the same rows.
import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { scheduledShiftEndForUserDate } from "@/lib/roster";
import { canFileOtBatch } from "@/lib/ot-batch";
import { departmentsOf } from "@/lib/pr-authority";
import OtBatchClient, { type Person } from "./OtBatchClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ขอค่าล่วงเวลาให้ทีม · PERSONA" };

export default function OtBatchPage() {
  const user = requireUser();
  const branchId = user.activeBranchId ?? null;
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const header = (
    <div className="flex items-center justify-between">
      <h1 className="text-xl font-bold text-slate-800">ขอค่าล่วงเวลาให้ทีม</h1>
      <Link href="/staff/persona" className="text-sm text-brand hover:underline">← ลงเวลา</Link>
    </div>
  );
  if (branchId == null || !canFileOtBatch(user, branchId)) {
    return <div className="space-y-4">{header}<div className="card text-sm text-slate-600">{branchId == null ? "ยังไม่ได้เลือกสาขา — กรุณาลงเวลาเข้างานก่อน" : "เมนูนี้สำหรับหัวหน้างานของสาขาเท่านั้น"}</div></div>;
  }
  const db = getDb();
  const dates = Array.from({ length: 31 }, (_, n) => new Date(new Date(`${today}T00:00:00Z`).getTime() + n * 86400_000).toISOString().slice(0, 10));
  const rows = db.prepare(`SELECT u.id, COALESCE(NULLIF(u.nickname_th,''), u.display_name) AS name FROM users u JOIN user_branches ub ON ub.user_id = u.id AND ub.branch_id = ?
    WHERE u.status NOT IN ('disabled','resigned','terminated') AND COALESCE(u.is_test_account,0) = 0 AND u.role IN ('staff','admin') AND u.employment_type IN ('ft','pt') ORDER BY name`).all(branchId) as Array<{ id: number; name: string }>;
  const people: Person[] = rows.map((r) => {
    const ends: Record<string, string> = {};
    for (const d of dates) { const e = scheduledShiftEndForUserDate(r.id, branchId, d); if (e) ends[d] = e; }
    return { id: r.id, name: r.name, ends };
  });
  return <div className="space-y-4">{header}<OtBatchClient people={people} dates={dates} areas={departmentsOf(branchId)} today={today} /></div>;
}
