"use client";
import { useEffect, useState } from "react";
import { startAuthentication } from "@simplewebauthn/browser";
import { useRouter } from "next/navigation";
import { apiUrl } from "@/lib/url";
import { useLang } from "@/lib/LangProvider";
import LineLogo from "@/app/components/LineLogo";

export default function LoginForm({
  next,
  error: initialError,
  lineLoginEnabled,
  liffPortal,
  manual
}: { next?: string; error?: string; lineLoginEnabled?: boolean; liffPortal?: boolean; manual?: boolean }) {
  const router = useRouter();
  const { t } = useLang();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(initialError ?? null);
  // Passkey sign-in (owner 2026-12-08): Face ID / fingerprint / Windows Hello — shown only where the browser can do it. It is an extra way in, not a replacement.
  const [passkeyOk, setPasskeyOk] = useState(false);
  useEffect(() => { setPasskeyOk(typeof window !== "undefined" && !!window.PublicKeyCredential); }, []);
  // Opened inside the LINE app (a tapped notification card / link lands here through /login?next=…): sign in by the LINE userId at once
  // through the LIFF portal instead of asking for a password (owner 2027-01-02). Not when the portal could not sign this person in
  // (it links back with ?manual=1), not after an error, and only once per tab so it can never loop.
  const [autoLine, setAutoLine] = useState(false);
  useEffect(() => {
    if (!liffPortal || manual || initialError || typeof window === "undefined") return;
    if (!/\bLine\//i.test(navigator.userAgent)) return;
    try { if (sessionStorage.getItem("os_line_auto") === "1") return; sessionStorage.setItem("os_line_auto", "1"); } catch { /* private mode: go ahead once */ }
    setAutoLine(true);
    const target = next && /^\/(?!\/)/.test(next) ? `?next=${encodeURIComponent(next)}` : "";
    window.location.replace(apiUrl(`/persona/portal${target}`));
  }, [liffPortal, manual, initialError, next]);

  // Self-service password reset (owner 2026-07-02) — an inline panel so the
  // staff never leaves the login screen. Submitting always shows the same
  // "if it exists we sent a link" confirmation (no account-enumeration).
  const [forgotOpen, setForgotOpen] = useState(false);
  const [forgotId, setForgotId] = useState("");
  const [forgotBusy, setForgotBusy] = useState(false);
  const [forgotDone, setForgotDone] = useState(false);

  async function submitForgot(e: React.FormEvent) {
    e.preventDefault();
    setForgotBusy(true);
    try {
      await fetch(apiUrl("/api/auth/forgot"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: forgotId })
      }).catch(() => {});
      setForgotDone(true);
    } finally {
      setForgotBusy(false);
    }
  }

  const lineStartUrl = apiUrl(
    `/api/auth/line/start${next ? `?next=${encodeURIComponent(next)}` : ""}`
  );
  // When the login API returns a 403 with an `error_code` (resigned /
  // disabled / pending_invite), keep the secondary message so we can
  // show it in a friendlier callout instead of the plain red one-liner
  // used for ordinary auth failures. Lets the staff know to contact
  // an admin instead of guessing at why their password "stopped working".
  const [accountNotice, setAccountNotice] = useState<{
    kind: "resigned" | "disabled" | "pending_invite";
    title: string;
    message: string;
    resignedAt?: string | null;
  } | null>(null);

  // Where a successful sign-in lands — the same for a password and for a passkey.
  function go(data: { lands_on_admin?: boolean; branchCount?: number }) {
      // Landing (owner 2026-09-22): EVERY account lands in staff mode through the
      // staff branch picker → /staff (lands_on_admin is always false). Admins reach
      // the console by tapping "มุมมองผู้ดูแลระบบ" and entering their PIN afterward,
      // so nobody is dropped straight into /admin. The picker auto-skips when there's
      // a single eligible branch, so single-branch users feel no extra step. A
      // deep-link target (a tapped LINE card → /login?next=…) is passed through the
      // picker so it forwards there after the branch is chosen.
      const pickerBase = data.lands_on_admin
        ? "/admin/branch-picker"
        : (data.branchCount ?? 0) >= 1
          ? "/staff/branch-picker"
          : "/staff";
      const dest = next ? `${pickerBase}?next=${encodeURIComponent(next)}` : pickerBase;
      router.push(dest);
      router.refresh();
  }

  async function passkeyLogin() {
    setErr(null); setAccountNotice(null); setBusy(true);
    try {
      const o = await fetch(apiUrl("/api/auth/passkey"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "login_options" }) });
      const oj = await o.json().catch(() => ({}));
      if (!o.ok || !oj.options) { setErr("เริ่มสแกนไม่สำเร็จ ลองอีกครั้ง"); return; }
      let response;
      try { response = await startAuthentication(oj.options); }
      catch (e) { const name = (e as { name?: string }).name; setErr(name === "NotAllowedError" ? "ไม่พบ Passkey ของเครื่องนี้ หรือยกเลิกการสแกน — ลงทะเบียนได้ที่ “โปรไฟล์ของฉัน” หลังเข้าสู่ระบบ (เฉพาะแอดมินและผู้บริหาร)" : "สแกนไม่สำเร็จ ลองอีกครั้ง"); return; }
      const v = await fetch(apiUrl("/api/auth/passkey"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "login_verify", response }) });
      const vj = await v.json().catch(() => ({}));
      if (!v.ok) { setErr(vj.message || vj.error || "ยืนยันไม่สำเร็จ"); return; }
      go(vj);
    } finally { setBusy(false); }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setAccountNotice(null);
    setBusy(true);
    try {
      const res = await fetch(apiUrl("/api/login"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.error_code === "account_resigned"
            || data.error_code === "account_disabled"
            || data.error_code === "account_pending_invite") {
          setAccountNotice({
            kind: data.error_code === "account_resigned"
              ? "resigned"
              : data.error_code === "account_disabled"
                ? "disabled"
                : "pending_invite",
            title: data.error,
            message: data.message,
            resignedAt: data.resigned_at ?? null
          });
          return;
        }
        setErr(data.error || t("login.error.generic"));
        return;
      }
      go(data);
    } finally {
      setBusy(false);
    }
  }

  if (autoLine) return <p className="py-8 text-center text-sm text-slate-500">กำลังเข้าสู่ระบบด้วย LINE</p>;

  return (
    <>
      {/* Login is unified (owner 2026-06-03) — no STAFF / ADMIN picker.
          Everyone signs in with their own credentials; the session role
          decides what they can reach. Admins land in employee view and
          flip to the admin console from the sidebar ("มุมมองผู้ดูแลระบบ"),
          so the entry point stays a single, unambiguous form. */}

      {/* The form is no longer its own card — the parent <div className="card">
          on login/page.tsx is the only card. Empty form tag for semantics +
          handler binding. */}
      <form onSubmit={submit} className="w-full">
        <div className="mb-4">
          <label className="label">{t("login.username")}</label>
          <input
            className="input" required autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
          <p className="text-[11px] text-slate-400 mt-1">
            ใช้ username หรือ เลขบัตรประชาชน 13 หลัก
          </p>
        </div>

        <div className="mb-4">
          <label className="label">{t("login.password")}</label>
          <input
            type="password" className="input" required autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>

        {err && (
          <div role="alert" className="mb-3 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-left text-sm leading-snug text-rose-700">
            <svg aria-hidden viewBox="0 0 24 24" className="mt-0.5 h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9" /><path strokeLinecap="round" d="M12 7.5v5.5M12 16.5h.01" /></svg>
            <span>{err}</span>
          </div>
        )}

        {accountNotice && (
          // Account-state callout. Friendlier than the generic auth
          // error because the staff did nothing wrong — their account
          // was closed (resigned) or paused (disabled). The colour
          // shifts per kind so it doesn't feel as alarming as a red
          // password-failure box.
          <div className={`rounded-xl border-2 p-3 mb-3 space-y-1.5 ${
            accountNotice.kind === "resigned"
              ? "border-sky-300 bg-sky-50"
              : accountNotice.kind === "disabled"
                ? "border-amber-300 bg-amber-50"
                : "border-violet-300 bg-violet-50"
          }`}>
            <div className={`text-sm font-bold ${
              accountNotice.kind === "resigned"
                ? "text-sky-800"
                : accountNotice.kind === "disabled"
                  ? "text-amber-800"
                  : "text-violet-800"
            }`}>
              {accountNotice.kind === "resigned"
                ? "ขอบคุณสำหรับการทำงานที่ผ่านมา"
                : accountNotice.kind === "disabled"
                  ? "บัญชีถูกปิดใช้งาน"
                  : "ยังไม่ได้ตั้งค่าครั้งแรก"}
            </div>
            <div className="text-xs text-slate-700 leading-relaxed">
              {accountNotice.title}
            </div>
            <div className="text-[11px] text-slate-600 leading-relaxed">
              {accountNotice.message}
            </div>
          </div>
        )}

        {busy ? (
          <div className="w-full py-3" aria-label={t("login.submitting")} role="status">
            <div className="loadbar" />
          </div>
        ) : (
          <button className="btn-primary w-full">
            {t("login.submit")}
          </button>
        )}
      </form>

      {/* Other ways in (owner 2026-12-08: tidy the sign-in page): same pill shape and height as the main button, stacked under one "or" divider. */}
      {(passkeyOk || lineLoginEnabled) && !busy && (
        <div className="mt-5 space-y-2.5">
          <div className="flex items-center gap-3">
            <div className="h-px flex-1 bg-slate-200" />
            <span className="text-[11px] font-medium text-slate-400">หรือเข้าสู่ระบบด้วย</span>
            <div className="h-px flex-1 bg-slate-200" />
          </div>
          {passkeyOk && (
            <div>
              <button type="button" onClick={passkeyLogin}
                className="flex min-h-[48px] w-full items-center justify-center gap-2.5 rounded-full border border-slate-300 bg-white px-4 py-3 text-sm font-bold text-slate-700 transition-colors hover:border-brand hover:bg-slate-50">
                <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5 text-brand" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2" /><path d="M9 10v1.5M15 10v1.5M12 10v3.5h-1M9 16c1.7 1.3 4.3 1.3 6 0" />
                </svg>
                สแกนหน้า / ลายนิ้วมือ
              </button>
              <p className="mt-1 text-center text-[11px] leading-snug text-slate-400">Passkey · สำหรับแอดมินและผู้บริหารที่ลงทะเบียนเครื่องไว้แล้ว</p>
            </div>
          )}
          {lineLoginEnabled && (
            <div>
              <a href={lineStartUrl}
                className="flex min-h-[48px] w-full items-center justify-center gap-2.5 rounded-full bg-[#06C755] px-4 py-3 text-sm font-bold text-white transition-opacity hover:opacity-90">
                <LineLogo size={24} onGreen />
                เข้าสู่ระบบด้วย LINE
              </a>
              <p className="mt-1 text-center text-[11px] leading-snug text-slate-400">บนคอมจะแสดง QR ให้สแกน · ไม่ต้องจำรหัส (บัญชีที่ผูก LINE ไว้แล้ว)</p>
            </div>
          )}
        </div>
      )}
      <div className="mt-5 flex flex-col items-center gap-1.5 text-center">
        {/* Forgot password — inline, never leaves the page. */}
      {!forgotOpen ? (
        <button
          type="button"
          onClick={() => { setForgotOpen(true); setForgotDone(false); setForgotId(username); }}
          className="text-xs text-slate-500 underline hover:text-brand"
        >
          ลืมรหัสผ่าน / เข้าไม่ได้?
        </button>
      ) : (
        <div className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-left">
          {forgotDone ? (
            <div className="text-xs text-slate-700 leading-relaxed">
              ถ้ามีบัญชีที่ผูก LINE ไว้ ระบบได้ส่ง<b>ลิงก์ตั้งรหัสใหม่ไปที่ LINE</b>แล้ว
              กรุณาเปิดแอป LINE แล้วกดลิงก์เพื่อตั้ง username / รหัสผ่าน / PIN ใหม่
              <div className="mt-2 text-[11px] text-slate-500">
                ไม่ได้รับลิงก์? แปลว่าบัญชียังไม่ได้ผูก LINE — กรุณาติดต่อแอดมิน
              </div>
              <button type="button" onClick={() => setForgotOpen(false)}
                className="mt-2 text-xs text-brand underline">ปิด</button>
            </div>
          ) : (
            <form onSubmit={submitForgot}>
              <label className="label !text-xs">ตั้งรหัสใหม่ผ่าน LINE</label>
              <p className="text-[11px] text-slate-500 mb-1.5">
                กรอก username หรือเลขบัตรประชาชน 13 หลัก — ระบบจะส่งลิงก์ไป LINE ที่ผูกไว้
              </p>
              <input
                className="input" required value={forgotId}
                onChange={(e) => setForgotId(e.target.value)}
                placeholder="username หรือ เลขบัตรประชาชน"
              />
              <div className="flex gap-2 mt-2">
                <button type="button" onClick={() => setForgotOpen(false)}
                  className="flex-1 py-2 rounded-lg border border-slate-300 text-slate-600 text-xs">
                  ยกเลิก
                </button>
                <button type="submit" disabled={forgotBusy || !forgotId.trim()}
                  className="flex-1 py-2 rounded-lg bg-brand text-white text-xs font-bold disabled:opacity-50">
                  {forgotBusy ? "กำลังส่ง…" : "ส่งลิงก์ไป LINE"}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

        {lineLoginEnabled && (
          <a href={apiUrl("/persona/register")} className="text-xs text-slate-500 underline hover:text-brand">พนักงานใหม่? ลงทะเบียนด้วย LINE</a>
        )}
      </div>
    </>
  );
}
