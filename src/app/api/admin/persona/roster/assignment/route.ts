import { crossBranchShiftWarning } from "@/lib/svc-links";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, userHasBranch } from "@/lib/auth";
import { getDb, logPersonaAction } from "@/lib/db";
import {
  upsertAssignment,
  deleteAssignment,
  recordPublish
} from "@/lib/roster";
import { editBlocked, markPendingEdit, removalBlocked, ROSTER_LOCK_MESSAGES } from "@/lib/roster-lock";

type Prev = { user_id: number; kind: string };
function previousAt(branchId: number, date: string, positionId: number): Prev | undefined {
  return getDb().prepare(`
    SELECT ra.user_id, sc.kind FROM roster_assignments ra JOIN shift_codes sc ON sc.id = ra.shift_code_id
    WHERE ra.branch_id = ? AND ra.assignment_date = ? AND ra.position_id = ?
  `).get(branchId, date, positionId) as Prev | undefined;
}

// Roster assignment endpoints.
//   POST   = upsert one (date, position) → (user, shift_code) cell
//   DELETE = clear the cell
//
// Both also log to persona_activity_log + bump a "roster.edit"
// publish-log row so the staff calendar's "ตารางแก้ไขล่าสุด" banner
// updates in real time (the actual LINE broadcast is a separate
// publish endpoint to avoid spamming on every cell tweak).

const PostBody = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "invalid_date"),
  position_id: z.number().int().positive(),
  user_id: z.number().int().positive(),
  shift_code_id: z.number().int().positive()
});

const DeleteBody = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  position_id: z.number().int().positive()
});

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "super_admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (!user.activeBranchId) return NextResponse.json({ error: "no_active_branch" }, { status: 400 });
  if (!userHasBranch(user, user.activeBranchId)) return NextResponse.json({ error: "branch_forbidden" }, { status: 403 });

  const parsed = PostBody.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", detail: parsed.error.flatten() }, { status: 400 });
  const d = parsed.data;

  // Belt-and-braces: verify the position + shift_code + user actually
  // belong to this admin's active branch. Without this, an admin who
  // swaps branches could (in theory) write into a sibling branch by
  // editing the id in DevTools.
  const db = getDb();
  const pos = db.prepare("SELECT branch_id FROM roster_positions WHERE id = ? AND active = 1").get(d.position_id) as { branch_id: number } | undefined;
  if (!pos || pos.branch_id !== user.activeBranchId) return NextResponse.json({ error: "position_forbidden" }, { status: 403 });
  const sc = db.prepare("SELECT branch_id FROM shift_codes WHERE id = ? AND active = 1").get(d.shift_code_id) as { branch_id: number } | undefined;
  if (!sc || sc.branch_id !== user.activeBranchId) return NextResponse.json({ error: "shift_code_forbidden" }, { status: 403 });
  // user must be assigned to the branch (user_branches)
  const ub = db.prepare("SELECT 1 AS ok FROM user_branches WHERE user_id = ? AND branch_id = ?").get(d.user_id, user.activeBranchId) as { ok: 1 } | undefined;
  if (!ub) return NextResponse.json({ error: "user_not_in_branch" }, { status: 400 });

  // กัน 1 คนลงหลายตำแหน่งในวันเดียว (owner 2026-08-04) — ถ้าถูกลงตำแหน่งอื่นของวันนั้น
  // ไว้แล้ว ปฏิเสธ (ตัวเลือกฝั่งหน้าเว็บก็ตัดชื่อออกอยู่แล้ว อันนี้เป็น backstop).
  const clash = db.prepare(
    "SELECT position_id FROM roster_assignments WHERE branch_id = ? AND assignment_date = ? AND user_id = ? AND position_id != ? LIMIT 1"
  ).get(user.activeBranchId, d.date, d.user_id, d.position_id) as { position_id: number } | undefined;
  if (clash) return NextResponse.json({ error: "user_already_assigned_today" }, { status: 409 });

  // Lock + leave policy (owner 2026-12-19): a published month is locked until unlocked with PIN + reason, and
  // nobody is taken off a work day without an approved leave (leave must be filed properly).
  const ymNew = d.date.slice(0, 7);
  const locked = editBlocked(user.activeBranchId, ymNew);
  if (locked) return NextResponse.json({ error: locked, message: ROSTER_LOCK_MESSAGES[locked] }, { status: 423 });
  const prev = previousAt(user.activeBranchId, d.date, d.position_id);
  if (prev && prev.kind === "work") {
    const nowKind = (db.prepare("SELECT kind FROM shift_codes WHERE id = ?").get(d.shift_code_id) as { kind: string }).kind;
    if (prev.user_id !== d.user_id || nowKind !== "work") {
      const rb = user.role === "super_admin" ? null : removalBlocked(user.activeBranchId, prev.user_id, d.date);
      if (rb) return NextResponse.json({ error: rb, message: ROSTER_LOCK_MESSAGES[rb] }, { status: 409 });
    }
  }

  const r = upsertAssignment({
    branchId: user.activeBranchId,
    date: d.date,
    positionId: d.position_id,
    userId: d.user_id,
    shiftCodeId: d.shift_code_id,
    actingUserId: user.id
  });
  const ym = d.date.slice(0, 7);
  // Bump the edit-log row so the staff calendar timestamp updates.
  // We don't fire LINE here — that's done via the dedicated /publish
  // endpoint to avoid notification spam during a long editing session.
  recordPublish(user.activeBranchId, ym, "edit", user.id, null);
  markPendingEdit(user.activeBranchId, ym);
  logPersonaAction(
    user.id,
    r.created ? "roster.assignment.create" : "roster.assignment.update",
    r.id
  );
  return NextResponse.json({ ok: true, id: r.id, created: r.created, warning: crossBranchShiftWarning(d.user_id, d.date, user.activeBranchId) });
}

export async function DELETE(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "super_admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (!user.activeBranchId) return NextResponse.json({ error: "no_active_branch" }, { status: 400 });

  const parsed = DeleteBody.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", detail: parsed.error.flatten() }, { status: 400 });
  const d = parsed.data;
  const ymDel = d.date.slice(0, 7);
  const lockedDel = editBlocked(user.activeBranchId, ymDel);
  if (lockedDel) return NextResponse.json({ error: lockedDel, message: ROSTER_LOCK_MESSAGES[lockedDel] }, { status: 423 });
  const prevDel = previousAt(user.activeBranchId, d.date, d.position_id);
  if (prevDel && prevDel.kind === "work") {
    // A super admin may correct a wrong assignment (owner 2027-01-02); the month still has to be unlocked first.
    const rb = user.role === "super_admin" ? null : removalBlocked(user.activeBranchId, prevDel.user_id, d.date);
    if (rb) return NextResponse.json({ error: rb, message: ROSTER_LOCK_MESSAGES[rb] }, { status: 409 });
  }
  const removed = deleteAssignment({
    branchId: user.activeBranchId,
    date: d.date,
    positionId: d.position_id
  });
  const ym = d.date.slice(0, 7);
  recordPublish(user.activeBranchId, ym, "edit", user.id, null);
  markPendingEdit(user.activeBranchId, ym);
  logPersonaAction(user.id, prevDel && prevDel.kind === "work" && user.role === "super_admin" && removalBlocked(user.activeBranchId, prevDel.user_id, d.date) ? "roster.assignment.delete_override" : "roster.assignment.delete", d.position_id);
  return NextResponse.json({ ok: true, removed });
}
