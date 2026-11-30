import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser, userHasBranch } from "@/lib/auth";
import { logPersonaAction } from "@/lib/db";
import { hasAdminPin, verifyAdminPin } from "@/lib/admin-pin";
import { rosterFromApprovedRequest } from "@/lib/shift-requests";

// POST /api/admin/persona/svc-leak/roster-fix {request_id, position_id?, shift_code_id?, pin}
// Puts the shift of an APPROVED extra-shift request on the roster (owner 2026-11-30) so its day counts for Service Charge. PIN-confirmed, logged.
const Body = z.object({ request_id: z.number().int().positive(), position_id: z.number().int().positive().optional(), shift_code_id: z.number().int().positive().optional(), pin: z.string().max(12) });
const MSG: Record<string, string> = {
  not_found: "ไม่พบคำขอนี้ในสาขา", not_approved: "คำขอนี้ไม่ได้อยู่ในสถานะอนุมัติ", user_not_in_branch: "พนักงานไม่ได้อยู่ในสาขานี้",
  invalid_slot: "ตำแหน่งหรือกะไม่ถูกต้อง", already_rostered: "วันนั้นมีกะทำงานในตารางแล้ว", slot_taken: "ตำแหน่งนี้ในวันนั้นมีคนลงแล้ว — เลือกตำแหน่งอื่น หรือไปลงในตารางงานเอง",
  user_has_assignment: "พนักงานมีรายการอื่นของวันนั้นในตารางอยู่แล้ว (เช่น วันหยุด) — ไปแก้ในตารางงาน", need_slot: "คำขอนี้ไม่ได้ระบุตำแหน่ง/กะ — เลือกตำแหน่งและกะก่อน"
};

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "super_admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (!user.activeBranchId || !userHasBranch(user, user.activeBranchId)) return NextResponse.json({ error: "branch_forbidden" }, { status: 403 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  if (hasAdminPin(user.id) && !verifyAdminPin(user.id, p.data.pin).ok) return NextResponse.json({ error: "bad_pin", message: "PIN ไม่ถูกต้อง" }, { status: 403 });
  const r = rosterFromApprovedRequest({ branchId: user.activeBranchId, adminId: user.id, requestId: p.data.request_id, positionId: p.data.position_id ?? null, shiftCodeId: p.data.shift_code_id ?? null });
  if (!r.ok) return NextResponse.json({ error: r.error, message: MSG[r.error] ?? r.error }, { status: r.error === "not_found" ? 404 : r.error === "need_slot" ? 422 : 409 });
  logPersonaAction(user.id, "svc_leak.roster_fix", p.data.request_id);
  return NextResponse.json({ ok: true, recomputedPeriods: r.recomputedPeriods });
}
