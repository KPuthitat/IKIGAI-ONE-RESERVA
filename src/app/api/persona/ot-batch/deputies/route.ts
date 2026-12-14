import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth";
import { getDb, logPersonaAction } from "@/lib/db";
import { isPrimaryOtFiler, listOtDeputies } from "@/lib/ot-batch";

// /api/persona/ot-batch/deputies — who files the team's overtime requests when the supervisor is off (owner 2026-12-14).
// Only the branch's own filers (owner, admins, branch / department heads, supervisors) appoint or remove deputies; a deputy cannot appoint another.
//   GET → list   POST { user_id, from_date, to_date? } → appoint   DELETE ?id= → remove
function gate() {
  const user = getSessionUser();
  if (!user) return { err: NextResponse.json({ error: "unauthenticated" }, { status: 401 }) };
  const branchId = user.activeBranchId ?? null;
  if (branchId == null) return { err: NextResponse.json({ error: "no_active_branch", message: "ยังไม่ได้เลือกสาขา" }, { status: 409 }) };
  if (!isPrimaryOtFiler(user, branchId)) return { err: NextResponse.json({ error: "forbidden", message: "เฉพาะหัวหน้างานของสาขาตั้งผู้แจ้งแทนได้" }, { status: 403 }) };
  return { user, branchId };
}

export async function GET() {
  const g = gate(); if ("err" in g) return g.err;
  return NextResponse.json({ ok: true, deputies: listOtDeputies(g.branchId) });
}

const Body = z.object({ user_id: z.number().int().positive(), from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish() });

export async function POST(req: Request) {
  const g = gate(); if ("err" in g) return g.err;
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  const d = p.data;
  if (d.to_date && d.to_date < d.from_date) return NextResponse.json({ error: "bad_range", message: "วันสิ้นสุดต้องไม่ก่อนวันเริ่ม" }, { status: 400 });
  const db = getDb();
  const ok = db.prepare("SELECT 1 FROM users u JOIN user_branches ub ON ub.user_id = u.id AND ub.branch_id = ? WHERE u.id = ? AND u.status NOT IN ('disabled','resigned','terminated') AND COALESCE(u.is_test_account,0) = 0").get(g.branchId, d.user_id);
  if (!ok) return NextResponse.json({ error: "not_in_branch", message: "ไม่พบพนักงานคนนี้ในสาขา" }, { status: 400 });
  const id = Number(db.prepare("INSERT INTO ot_filers (branch_id, user_id, from_date, to_date, added_by) VALUES (?,?,?,?,?)").run(g.branchId, d.user_id, d.from_date, d.to_date ?? null, g.user.id).lastInsertRowid);
  logPersonaAction(g.user.id, "ot.filer.add", id);
  return NextResponse.json({ ok: true, id });
}

export async function DELETE(req: Request) {
  const g = gate(); if ("err" in g) return g.err;
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "invalid_id" }, { status: 400 });
  getDb().prepare("DELETE FROM ot_filers WHERE id = ? AND branch_id = ?").run(id, g.branchId);
  logPersonaAction(g.user.id, "ot.filer.remove", id);
  return NextResponse.json({ ok: true });
}
