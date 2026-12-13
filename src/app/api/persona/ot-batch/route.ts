import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { getDb, logPersonaAction } from "@/lib/db";
import { canFileOtBatch, fileOtBatch, OT_BATCH_PROBLEM_TH } from "@/lib/ot-batch";
import { sendOtBatchCard } from "@/lib/ot-batch-line";

// POST /api/persona/ot-batch — the supervisor files an overtime request for a day + area (owner 2026-12-13).
// dry:true only measures (people, cost, over the month's budget?) so the form can ask for the reason before sending.
const Body = z.object({
  work_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  area: z.string().max(60).default(""),
  groups: z.array(z.object({ minutes: z.number().int().min(15).max(600), user_ids: z.array(z.number().int()).max(200) })).max(12),
  over_reason: z.string().max(500).nullish(),
  dry: z.boolean().optional()
});

const ERR: Record<string, string> = {
  no_people: "เลือกพนักงานอย่างน้อย 1 คน", bad_date: "วันที่ไม่ถูกต้อง", past_date: "วันที่ผ่านมาแล้ว — ใช้ \"ขออนุมัติย้อนหลัง\" ของพนักงานแทน",
  too_far: "ขอล่วงหน้าได้ไม่เกิน 30 วัน", over_budget_reason_required: "การขอค่าล่วงเวลาเกินงบประมาณ ต้องกรอกเหตุผลความจำเป็นก่อนส่ง",
  all_failed: "ไม่มีพนักงานที่ขอได้เลย"
};

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  const branchId = user.activeBranchId ?? null;
  if (branchId == null) return NextResponse.json({ error: "no_active_branch", message: "ยังไม่ได้เลือกสาขา" }, { status: 409 });
  if (!canFileOtBatch(user, branchId)) return NextResponse.json({ error: "forbidden", message: "เฉพาะหัวหน้างานของสาขานี้ที่ขอทำงานล่วงเวลาให้ทีมให้ทีมได้" }, { status: 403 });
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const d = parsed.data;
  const db = getDb();
  const res = fileOtBatch(db, {
    branchId, filedBy: user.id, workDate: d.work_date, area: d.area,
    groups: d.groups.map((g) => ({ minutes: g.minutes, userIds: g.user_ids })), overReason: d.over_reason ?? null, dry: d.dry
  });
  const problems = (res.ok ? res.problems : res.problems ?? []).map((p) => ({ ...p, message: OT_BATCH_PROBLEM_TH[p.error] }));
  if (!res.ok) return NextResponse.json({ error: res.error, message: ERR[res.error] ?? res.error, overAmount: res.overAmount ?? 0, problems }, { status: 409 });
  if (d.dry || res.batchId == null) return NextResponse.json({ ok: true, dry: true, people: res.people, estTotal: res.estTotal, overBudget: res.overBudget, overAmount: res.overAmount, problems });
  logPersonaAction(user.id, "ot.batch_file", res.batchId);
  const line = await sendOtBatchCard(res.batchId).catch(() => ({ ok: false }));
  return NextResponse.json({ ok: true, batchId: res.batchId, people: res.people, estTotal: res.estTotal, overBudget: res.overBudget, overAmount: res.overAmount, problems, lineSent: line.ok });
}
