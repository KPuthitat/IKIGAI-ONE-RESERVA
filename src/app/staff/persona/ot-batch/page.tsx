// /staff/persona/ot-batch — the supervisor files overtime for the team (owner 2026-12-13): pick the day, give each person
// 30 minutes / 1 hour …, send. One LINE card goes to the staff group; the approval menu shows the same rows.
import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { scheduledShiftEndForUserDate } from "@/lib/roster";
import { canFileOtBatch, isPrimaryOtFiler, listOtDeputies, rosterAreaOf } from "@/lib/ot-batch";
import OtDeputies from "./OtDeputies";
import OtBatchClient, { type Person } from "./OtBatchClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ขอทำงานล่วงเวลาให้ทีม · PERSONA" };

export default function OtBatchPage() {
  const user = requireUser();
  const branchId = user.activeBranchId ?? null;
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const header = (
    <div className="flex items-center justify-between">
      <h1 className="text-xl font-bold text-slate-800">ขอทำงานล่วงเวลาให้ทีม</h1>
      <Link href="/staff/persona" className="text-sm text-brand hover:underline">← ลงเวลา</Link>
    </div>
  );
  if (branchId == null || !canFileOtBatch(user, branchId)) {
    return <div className="space-y-4">{header}<div className="card text-sm text-slate-600">{branchId == null ? "ยังไม่ได้เลือกสาขา — กรุณาลงเวลาเข้างานก่อน" : "เมนูนี้สำหรับหัวหน้างานของสาขาเท่านั้น"}</div></div>;
  }
  const db = getDb();
  const dates = Array.from({ length: 31 }, (_, n) => new Date(new Date(`${today}T00:00:00Z`).getTime() + n * 86400_000).toISOString().slice(0, 10));
  const rows = db.prepare(`SELECT u.id, u.display_name AS name, NULLIF(u.nickname_th,'') AS nickname FROM users u JOIN user_branches ub ON ub.user_id = u.id AND ub.branch_id = ?
    WHERE u.status NOT IN ('disabled','resigned','terminated') AND COALESCE(u.is_test_account,0) = 0 AND u.role IN ('staff','admin') AND u.employment_type IN ('ft','pt') ORDER BY u.display_name`).all(branchId) as Array<{ id: number; name: string; nickname: string | null }>;
  const people: Person[] = rows.map((r) => {
    const ends: Record<string, string> = {}, areas: Record<string, string> = {};
    for (const d of dates) { const e = scheduledShiftEndForUserDate(r.id, branchId, d); if (e) { ends[d] = e; const ar = rosterAreaOf(db, branchId, r.id, d); if (ar) areas[d] = ar; } }
    return { id: r.id, name: r.name, nickname: r.nickname, ends, areas };
  });
  // the supervisor's own recent requests, with the result and the reason when one was not approved
  const mine = db.prepare(`SELECT b.id, b.work_date, b.area FROM ot_batches b WHERE b.filed_by = ? AND b.work_date >= date(?, '-14 days') ORDER BY b.work_date DESC, b.id DESC LIMIT 15`).all(user.id, today) as Array<{ id: number; work_date: string; area: string }>;
  const people2 = db.prepare(`SELECT o.batch_id, o.status, o.note, COALESCE(NULLIF(u.nickname_th,''), u.display_name) AS name, o.req_minutes FROM ot_requests o JOIN users u ON u.id = o.user_id WHERE o.batch_id IN (${mine.map(() => "?").join(",") || "NULL"})`).all(...mine.map((m) => m.id)) as Array<{ batch_id: number; status: string; note: string | null; name: string; req_minutes: number | null }>;
  const ST: Record<string, string> = { pending: "รออนุมัติ", approved: "อนุมัติแล้ว", rejected: "ไม่อนุมัติ" };
  return (
    <div className="space-y-4">{header}
      <OtBatchClient people={people} dates={dates} today={today} />
      {isPrimaryOtFiler(user, branchId) && <OtDeputies deputies={listOtDeputies(branchId)} today={today} candidates={people.map((p) => ({ id: p.id, label: p.nickname && p.nickname !== p.name ? `${p.name} (${p.nickname})` : p.name }))} />}
      {mine.length > 0 && (
        <div className="card space-y-3">
          <h2 className="text-sm font-bold text-slate-800">คำขอล่าสุดของฉัน</h2>
          {mine.map((m) => (
            <div key={m.id} className="space-y-1 text-sm">
              <div className="font-medium text-slate-700">{m.work_date}{m.area ? ` · ${m.area}` : ""}</div>
              {people2.filter((p) => p.batch_id === m.id).map((p, i) => (
                <div key={i} className="text-slate-600">{p.name} · {p.req_minutes ? `${p.req_minutes} นาที` : ""} · <span className={p.status === "rejected" ? "font-semibold text-rose-600" : p.status === "approved" ? "text-emerald-700" : "text-amber-700"}>{ST[p.status] ?? p.status}</span>
                  {p.status === "rejected" && p.note ? <span className="text-rose-600"> — เหตุผล: {p.note}</span> : null}</div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
