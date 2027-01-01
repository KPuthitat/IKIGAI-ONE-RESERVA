import { NextResponse } from "next/server";
import { getSessionUser, userHasBranch } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { verifyAdminPin } from "@/lib/admin-pin";
import { ReallocError, revertRealloc } from "@/lib/leave-realloc";

// POST /api/admin/persona/leave/[id]/revert-realloc — put a reallocated leave back as unpaid leave (deducted from the salary, not counted as leave). PIN-gated, audited (owner 2027-01-02).
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "super_admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ error: "invalid_id" }, { status: 400 });
  const body = (await req.json().catch(() => ({}))) as { pin?: string };
  const row = getDb().prepare("SELECT branch_id FROM leave_requests WHERE id = ?").get(id) as { branch_id: number | null } | undefined;
  if (!row) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (row.branch_id != null && !userHasBranch(user, row.branch_id)) return NextResponse.json({ error: "branch_forbidden" }, { status: 403 });
  const pin = (body.pin ?? "").trim();
  if (!pin) return NextResponse.json({ error: "pin_required", message: "ต้องใส่ PIN ก่อนย้อนกลับ" }, { status: 400 });
  const chk = verifyAdminPin(user.id, pin);
  if (!chk.ok) return NextResponse.json({ error: chk.reason, message: chk.reason === "no_pin" ? "ยังไม่ได้ตั้ง PIN" : "PIN ไม่ถูกต้อง" }, { status: 401 });
  try {
    return NextResponse.json({ ok: true, ...revertRealloc(id, user.id) });
  } catch (e) {
    if (e instanceof ReallocError) return NextResponse.json({ error: e.code, message: e.message }, { status: 400 });
    throw e;
  }
}
