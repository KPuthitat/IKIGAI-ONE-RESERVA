import { NextResponse } from "next/server";
import { z } from "zod";
import { cookies } from "next/headers";
import { getSessionUser } from "@/lib/auth";
import { getDb, type UserRole } from "@/lib/db";
import { verifyAdminPin } from "@/lib/admin-pin";
import { accountStateError, finalizeLogin } from "@/lib/login-helpers";
import {
  beginLogin, beginRegistration, CHALLENGE_COOKIE, type Diag, CHALLENGE_SECONDS, completeLogin, completeRegistration, deletePasskey, isPasskeyEligible, listPasskeys, rpFromRequest
} from "@/lib/passkeys";

// Passkey sign-in (owner 2026-12-08). Signed-in admins / executives add a device (PIN-confirmed); anyone can START a passkey sign-in, but only a genuine signature
// from a registered device of an eligible, open account gets a session. Same response shape as /api/login.
export const dynamic = "force-dynamic";

const Body = z.object({
  action: z.enum(["register_options", "register_verify", "login_options", "login_verify", "delete"]),
  pin: z.string().max(10).optional(),
  response: z.unknown().optional(),
  deviceName: z.string().max(60).optional(),
  id: z.number().int().positive().optional()
});

const setChallenge = (res: NextResponse, token: string) =>
  res.cookies.set(CHALLENGE_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: CHALLENGE_SECONDS });
const clearChallenge = (res: NextResponse) => res.cookies.set(CHALLENGE_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
const bad = (error: string, message: string, status = 400) => NextResponse.json({ ok: false, error, message }, { status });

export async function GET() {
  const user = getSessionUser();
  if (!user) return NextResponse.json({ ok: false, error: "unauthenticated" }, { status: 401 });
  return NextResponse.json({ ok: true, eligible: isPasskeyEligible(user.id), passkeys: listPasskeys(user.id) });
}

export async function POST(req: Request) {
  const p = Body.safeParse(await req.json().catch(() => null));
  if (!p.success) return bad("bad_request", "ข้อมูลไม่ถูกต้อง");
  const d = p.data;
  const rp = rpFromRequest(req);
  const challenge = cookies().get(CHALLENGE_COOKIE)?.value;

  // ── sign in ──
  if (d.action === "login_options") {
    const { options, token } = await beginLogin(rp);
    const res = NextResponse.json({ ok: true, options }); setChallenge(res, token); return res;
  }
  if (d.action === "login_verify") {
    const diag: Diag = {};
    const userId = await completeLogin(rp, challenge, d.response as Parameters<typeof completeLogin>[2], diag).catch((e) => { diag.reason = "verify_error"; console.error("[passkey] login error:", e); return null; });
    if (userId == null) { const res = bad("passkey_failed", `ยืนยันด้วยใบหน้า/ลายนิ้วมือไม่สำเร็จ ลองอีกครั้งหรือเข้าสู่ระบบด้วยรหัสผ่าน (รหัส: ${diag.reason ?? "unknown"})`, 401); clearChallenge(res); return res; }
    const gate = accountStateError(userId);
    if (gate) return NextResponse.json(gate, { status: 403 });
    const role = (getDb().prepare("SELECT role FROM users WHERE id = ?").get(userId) as { role: UserRole }).role;
    const { branchCount, landsOnAdmin } = finalizeLogin(userId, role);
    const res = NextResponse.json({ ok: true, role: role === "super_admin" || role === "admin" ? "admin" : "staff", lands_on_admin: landsOnAdmin, branchCount });
    clearChallenge(res); return res;
  }

  // ── the rest need a signed-in person ──
  const user = getSessionUser();
  if (!user) return NextResponse.json({ ok: false, error: "unauthenticated" }, { status: 401 });
  const pinOk = () => verifyAdminPin(user.id, (d.pin ?? "").trim()).ok;

  if (d.action === "register_options") {
    if (!isPasskeyEligible(user.id)) return bad("not_eligible", "ตอนนี้เปิดให้เฉพาะแอดมินและผู้บริหาร", 403);
    if (!pinOk()) return bad("wrong_pin", "PIN ไม่ถูกต้อง", 401);
    try {
      const { options, token } = await beginRegistration(user.id, rp);
      const res = NextResponse.json({ ok: true, options }); setChallenge(res, token); return res;
    } catch (e) { return bad("register_failed", (e as Error).message === "too_many" ? "เพิ่มได้สูงสุด 6 เครื่อง ลบเครื่องเก่าก่อน" : "เริ่มลงทะเบียนไม่สำเร็จ"); }
  }
  if (d.action === "register_verify") {
    if (!isPasskeyEligible(user.id)) return bad("not_eligible", "ตอนนี้เปิดให้เฉพาะแอดมินและผู้บริหาร", 403);
    const diag: Diag = {};
    const ok = await completeRegistration(user.id, rp, challenge, d.response as Parameters<typeof completeRegistration>[3], d.deviceName ?? "", diag).catch((e) => { diag.reason = "verify_error"; console.error("[passkey] register error:", e); return false; });
    const res = ok ? NextResponse.json({ ok: true, passkeys: listPasskeys(user.id) }) : bad("verify_failed", `ลงทะเบียนไม่สำเร็จ ลองอีกครั้ง (รหัส: ${diag.reason ?? "unknown"})`);
    clearChallenge(res); return res;
  }
  if (d.action === "delete") {
    if (!d.id) return bad("bad_request", "ข้อมูลไม่ถูกต้อง");
    if (!pinOk()) return bad("wrong_pin", "PIN ไม่ถูกต้อง", 401);
    return deletePasskey(user.id, d.id) ? NextResponse.json({ ok: true, passkeys: listPasskeys(user.id) }) : bad("not_found", "ไม่พบรายการ", 404);
  }
  return bad("bad_request", "ข้อมูลไม่ถูกต้อง");
}
