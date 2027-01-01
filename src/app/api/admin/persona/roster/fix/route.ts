import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { getSessionUser, userHasBranch } from "@/lib/auth";
import { verifyAdminPin } from "@/lib/admin-pin";
import { cancelFix, decideFix, FixError, listFixes, requestFix } from "@/lib/roster-fix";
import { noticeFlex, pushIndividually } from "@/lib/special-duty-notify";

// Correcting a published roster (owner 2027-01-02). An admin files a request; a super admin approves (PIN) or rejects it.
//   GET                         → the requests (super admin: all branches, an admin: their active branch)
//   POST {action:"request"}     → file a request for one cell (clear it, or replace the person and shift)
//   POST {action:"cancel"}      → withdraw a pending request
//   POST {action:"decide"}      → super admin only: approve (PIN) performs the change, or reject with a note
export const dynamic = "force-dynamic";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("request"), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), position_id: z.number().int().positive(), kind: z.enum(["clear", "replace"]), user_id: z.number().int().positive().optional(), shift_code_id: z.number().int().positive().optional(), reason: z.string().max(500) }),
  z.object({ action: z.literal("cancel"), id: z.number().int().positive() }),
  z.object({ action: z.literal("decide"), id: z.number().int().positive(), approve: z.boolean(), note: z.string().max(500).optional(), pin: z.string().max(12).optional() })
]);
const baseUrl = () => (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");

export async function GET() {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "super_admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const isSuper = user.role === "super_admin";
  if (!isSuper && !user.activeBranchId) return NextResponse.json({ ok: true, isSuper, requests: [] });
  return NextResponse.json({ ok: true, isSuper, requests: listFixes({ branchId: isSuper ? null : user.activeBranchId ?? null }) });
}

export async function POST(req: Request) {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  if (user.role !== "admin" && user.role !== "super_admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: "invalid_body", message: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
  const d = p.data;
  try {
    if (d.action === "request") {
      if (!user.activeBranchId || !userHasBranch(user, user.activeBranchId)) return NextResponse.json({ error: "branch_forbidden" }, { status: 403 });
      const r = requestFix({ branchId: user.activeBranchId, userId: user.id, date: d.date, positionId: d.position_id, action: d.kind, newUserId: d.user_id ?? null, newShiftCodeId: d.shift_code_id ?? null, reason: d.reason });
      // tell the super admins by LINE, one by one
      try {
        const sups = getDb().prepare("SELECT line_user_id FROM users WHERE role = 'super_admin' AND status NOT IN ('disabled','resigned') AND line_user_id IS NOT NULL").all() as Array<{ line_user_id: string }>;
        pushIndividually(sups.map((s) => s.line_user_id), noticeFlex({
          title: "คำขอแก้ไขตารางงานที่ประกาศแล้ว", subtitle: `สาขา ${r.branchName}`,
          lines: [`${r.date} · ${r.positionTitle}`, r.action === "clear" ? `ถอน ${r.fromName ?? "-"} ออกจากช่องนี้` : `เปลี่ยน ${r.fromName ?? "-"} เป็น ${r.newName ?? "-"} (${r.newShiftCode ?? "-"})`, `เหตุผล: ${r.reason}`, `ผู้ขอ ${r.requestedByName}`],
          url: `${baseUrl()}/admin/persona/roster`, button: "เปิดดูและพิจารณา"
        })).catch((e) => console.error("roster fix notify", e));
      } catch { /* the request is saved; the notice is best effort */ }
      return NextResponse.json({ ok: true, request: r });
    }
    if (d.action === "cancel") { cancelFix(d.id, user.id, user.role === "super_admin"); return NextResponse.json({ ok: true }); }
    if (user.role !== "super_admin") return NextResponse.json({ error: "forbidden", message: "เฉพาะ super admin เท่านั้นที่พิจารณาคำขอได้" }, { status: 403 });
    if (d.approve && !verifyAdminPin(user.id, (d.pin ?? "").trim()).ok) return NextResponse.json({ error: "bad_pin", message: "PIN ไม่ถูกต้อง" }, { status: 401 });
    const r = decideFix(d.id, d.approve, user.id, d.note ?? "");
    return NextResponse.json({ ok: true, request: r });
  } catch (e) {
    if (e instanceof FixError) return NextResponse.json({ error: e.code, message: e.message }, { status: e.code === "forbidden" ? 403 : e.code === "not_found" ? 404 : 409 });
    throw e;
  }
}
