import { NextResponse } from "next/server";
import { getSessionUser, type SessionUser } from "@/lib/auth";
import { getDb, logPersonaAction } from "@/lib/db";
import { removeStaffPhoto, saveStaffPhoto } from "@/lib/staff-photo";

// POST   /api/admin/persona/employees/[id]/photo — upload (multipart field "image", already shrunk by the browser)
// DELETE /api/admin/persona/employees/[id]/photo — remove
// An admin may change the photo of someone who shares a branch with them; a super_admin, anyone.

function gate(user: SessionUser | null, targetId: number): NextResponse | null {
  if (!user) return NextResponse.json({ ok: false, error: "unauthenticated" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "super_admin") return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  if (!Number.isInteger(targetId) || targetId <= 0) return NextResponse.json({ ok: false, error: "invalid_id" }, { status: 400 });
  const db = getDb();
  if (!db.prepare("SELECT 1 FROM users WHERE id = ?").get(targetId)) return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
  if (user.role !== "super_admin" && targetId !== user.id
    && !db.prepare("SELECT 1 FROM user_branches a JOIN user_branches b ON b.branch_id = a.branch_id WHERE a.user_id = ? AND b.user_id = ?").get(user.id, targetId)) {
    return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  }
  return null;
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const user = getSessionUser(); const id = Number(params.id);
  const denied = gate(user, id); if (denied) return denied;
  let form: FormData;
  try { form = await req.formData(); } catch { return NextResponse.json({ ok: false, error: "bad_form" }, { status: 400 }); }
  const file = form.get("image");
  if (!(file instanceof File) || file.size === 0) return NextResponse.json({ ok: false, error: "no_file", message: "ไม่พบไฟล์รูป" }, { status: 400 });
  const r = await saveStaffPhoto(id, Buffer.from(await file.arrayBuffer()));
  if (!r.ok) return NextResponse.json({ ok: false, error: r.error, message: r.error === "too_large" ? "ไฟล์รูปใหญ่เกินไป" : "รองรับเฉพาะรูป JPG PNG หรือ WebP" }, { status: 400 });
  logPersonaAction(user!.id, "employee.photo_set", id);
  return NextResponse.json({ ok: true, version: r.version });
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const user = getSessionUser(); const id = Number(params.id);
  const denied = gate(user, id); if (denied) return denied;
  await removeStaffPhoto(id);
  logPersonaAction(user!.id, "employee.photo_remove", id);
  return NextResponse.json({ ok: true });
}
