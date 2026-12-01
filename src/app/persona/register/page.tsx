// /persona/register — new-employee self-registration from a NORMAL browser
// (owner 2026-12-01). The LIFF registration only works inside the LINE app; here
// the person scans a LINE QR (LINE Login), we keep the verified LINE identity in
// a short-lived signed cookie, then they confirm with national id + DOB and set
// their account. Same server checks as the in-app flow (/api/persona/self-register).
import Link from "next/link";
import { cookies } from "next/headers";
import { lineLoginConfigured } from "@/lib/line-login";
import { LINE_REG_COOKIE, verifyLineReg } from "@/lib/line-reg-token";
import { apiUrl } from "@/lib/url";
import RegisterClient from "./RegisterClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "ลงทะเบียนพนักงานใหม่" };

export default function RegisterPage() {
  const enabled = lineLoginConfigured();
  const verified = verifyLineReg(cookies().get(LINE_REG_COOKIE)?.value) != null;
  return (
    <main className="min-h-screen bg-amber-50/40 flex items-center justify-center px-4 py-8">
      <div className="w-full max-w-sm bg-white rounded-2xl shadow p-6 space-y-4 text-center">
        <h1 className="text-lg font-bold text-slate-800">ลงทะเบียนพนักงานใหม่</h1>
        {!enabled ? (
          <p className="text-sm text-slate-600">ยังเปิดใช้การสแกน LINE ไม่ได้ — กรุณาเปิดหน้านี้ในแอป LINE หรือติดต่อแอดมิน</p>
        ) : verified ? (
          <RegisterClient />
        ) : (
          <>
            <p className="text-sm text-slate-600">
              ยืนยันตัวตนด้วย LINE ก่อน — หน้าจอ LINE จะแสดง QR ให้สแกนด้วยแอป LINE บนมือถือ (หรือกดเข้าสู่ระบบในมือถือโดยตรง)
            </p>
            <a
              href={apiUrl("/api/auth/line/start?mode=register")}
              className="flex items-center justify-center gap-2 w-full py-3 rounded-lg bg-[#06C755] text-white font-bold text-sm hover:opacity-90"
            >
              <span aria-hidden style={{ fontWeight: 800 }}>LINE</span>
              สแกนด้วย LINE เพื่อลงทะเบียน
            </a>
          </>
        )}
        <Link href="/login" className="block text-xs text-slate-500 underline">← กลับหน้าเข้าสู่ระบบ</Link>
      </div>
    </main>
  );
}
