// Passkeys — sign in with Face ID / fingerprint / Windows Hello (owner 2026-12-08), as an EXTRA way in for admins and executives; password and LINE still work.
// The device does the face / finger check and hands us a signature; we keep only a public key — never a picture or template of anyone's face (PDPA: nothing biometric
// is stored here). The one-time challenge travels in a short-lived SIGNED cookie, so no table is needed for it. Library: @simplewebauthn/server.
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse
} from "@simplewebauthn/server";
import type { AuthenticationResponseJSON, AuthenticatorTransportFuture, RegistrationResponseJSON } from "@simplewebauthn/types";
import { getDb } from "./db";
import { signValue, verifySignedValue } from "./secret-vault";

export const CHALLENGE_COOKIE = "pk_chal";
export const CHALLENGE_SECONDS = 300;
const RP_NAME = "NOKHOOK OS";
const MAX_PER_USER = 6;

export type Rp = { origin: string; rpID: string };
/** The origins an answer may come from: the configured one, and the same site over https (a base URL set to http:// by mistake must not lock everyone out). */
export const expectedOrigins = (rp: Rp, response?: { response: { clientDataJSON: string } }): string[] => {
  const list = [rp.origin, `https://${rp.rpID}`];
  // The browser only lets a page use an rpID that covers its own host, so the origin it reports is one of OUR sites (www., an app. subdomain …). Accept it when it is https and
  // the rpID itself or a subdomain of it — never any other host.
  const seen = originOf(response);
  if (seen) { try { const u = new URL(seen); if (u.protocol === "https:" && (u.hostname === rp.rpID || u.hostname.endsWith(`.${rp.rpID}`)) && u.origin === seen) list.push(seen); } catch { /* ignore */ } }
  return Array.from(new Set(list));
};
/** The origin the browser wrote into the signed client data (read only to compare it with our own domain; the library still verifies the signature over it). */
export function originOf(response?: { response: { clientDataJSON: string } }): string | null {
  try { const j = JSON.parse(Buffer.from(response?.response.clientDataJSON ?? "", "base64url").toString("utf8")); return typeof j.origin === "string" ? j.origin : null; } catch { return null; }
}
/** Why a check failed, as a short code the person can read out (shown on screen and written to the server log). */
export type Diag = { reason?: string };
function reasonOf(e: unknown): string {
  const m = (e instanceof Error ? e.message : String(e)).toLowerCase();
  if (m.includes("origin")) return "origin_mismatch";
  if (m.includes("rp id") || m.includes("rpid")) return "rpid_mismatch";
  if (m.includes("challenge")) return "challenge_mismatch";
  if (m.includes("user verification") || m.includes("user verified")) return "user_not_verified";
  if (m.includes("unique") || m.includes("constraint")) return "already_registered";
  if (m.includes("no such table")) return "db_table_missing";
  return "verify_error";
}
/** The site's origin / relying-party id: the configured public URL when there is one (the app sits behind Nginx, so the request URL is not the public one). */
export function rpFromRequest(req: Request): Rp {
  let origin = (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || "").replace(/\/$/, "");
  if (!origin) {
    const u = new URL(req.url);
    const proto = req.headers.get("x-forwarded-proto") ?? u.protocol.replace(":", "");
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? u.host;
    origin = `${proto}://${host}`;
  }
  return { origin, rpID: new URL(origin).hostname };
}

/** Who may use a passkey for now: admins, super admins and C-level executives whose account is open. */
export function isPasskeyEligible(userId: number): boolean {
  const u = getDb().prepare("SELECT role, is_c_level, status FROM users WHERE id = ?").get(userId) as { role: string; is_c_level: number | null; status: string } | undefined;
  if (!u) return false;
  if (u.status === "resigned" || u.status === "disabled" || u.status === "pending_invite") return false;
  return u.role === "admin" || u.role === "super_admin" || u.is_c_level === 1;
}

// ── the challenge cookie ──
type Purpose = "register" | "login";
export function makeChallengeToken(purpose: Purpose, userId: number, challenge: string, now = Date.now()): string {
  return signValue(`${purpose}|${userId}|${challenge}|${now + CHALLENGE_SECONDS * 1000}`, "pk-chal");
}
export function readChallengeToken(token: string | null | undefined, purpose: Purpose, now = Date.now()): { userId: number; challenge: string } | null {
  const v = verifySignedValue(token, "pk-chal");
  if (!v) return null;
  const [p, uid, challenge, exp] = v.split("|");
  if (p !== purpose || !challenge || !Number.isFinite(Number(exp)) || Number(exp) <= now) return null;
  return { userId: Number(uid), challenge };
}

// ── stored keys ──
export type PasskeyRow = { id: number; deviceName: string; createdAt: string; lastUsedAt: string | null };
export function listPasskeys(userId: number): PasskeyRow[] {
  return (getDb().prepare("SELECT id, device_name, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY id").all(userId) as Array<{ id: number; device_name: string; created_at: string; last_used_at: string | null }>)
    .map((r) => ({ id: r.id, deviceName: r.device_name, createdAt: r.created_at, lastUsedAt: r.last_used_at }));
}
export function deletePasskey(userId: number, id: number): boolean {
  return getDb().prepare("DELETE FROM passkeys WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
}

// ── registering a device (the person is signed in) ──
export async function beginRegistration(userId: number, rp: Rp) {
  const db = getDb();
  const u = db.prepare("SELECT username, display_name FROM users WHERE id = ?").get(userId) as { username: string; display_name: string | null } | undefined;
  if (!u) throw new Error("user_not_found");
  if (listPasskeys(userId).length >= MAX_PER_USER) throw new Error("too_many");
  const existing = db.prepare("SELECT credential_id, transports FROM passkeys WHERE user_id = ?").all(userId) as Array<{ credential_id: string; transports: string | null }>;
  const options = await generateRegistrationOptions({
    rpName: RP_NAME, rpID: rp.rpID, userID: new TextEncoder().encode(String(userId)), userName: u.username, userDisplayName: u.display_name ?? u.username,
    attestationType: "none",                                           // no attestation: we never need to know the make of the device
    excludeCredentials: existing.map((e) => ({ id: e.credential_id, transports: parseTransports(e.transports) })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" }   // "required": the face / finger check must really happen; resident: sign in without typing a name
  });
  return { options, token: makeChallengeToken("register", userId, options.challenge) };
}

export async function completeRegistration(userId: number, rp: Rp, token: string | undefined, response: RegistrationResponseJSON, deviceName: string, diag: Diag = {}): Promise<boolean> {
  const ch = readChallengeToken(token, "register");
  if (!ch) { diag.reason = "challenge_missing"; return false; }          // the cookie did not come back, or 5 minutes passed
  if (ch.userId !== userId) { diag.reason = "challenge_other_user"; return false; }
  try {
    const v = await verifyRegistrationResponse({ response, expectedChallenge: ch.challenge, expectedOrigin: expectedOrigins(rp, response), expectedRPID: rp.rpID, requireUserVerification: true });
    if (!v.verified || !v.registrationInfo) { diag.reason = "not_verified"; return false; }
    const info = v.registrationInfo;
    getDb().prepare("INSERT INTO passkeys (user_id, credential_id, public_key, counter, transports, device_name) VALUES (?,?,?,?,?,?)")
      .run(userId, info.credentialID, Buffer.from(info.credentialPublicKey), info.counter, JSON.stringify(response.response.transports ?? []), (deviceName || "อุปกรณ์ของฉัน").trim().slice(0, 60));
    return true;
  } catch (e) {
    diag.reason = reasonOf(e); if (diag.reason === "origin_mismatch") diag.reason += ` (เบราว์เซอร์ ${originOf(response) ?? "?"} · เซิร์ฟเวอร์ ${rp.origin})`;
    console.error(`[passkey] register failed (${diag.reason}) configured=${rp.origin} rpID=${rp.rpID} browser=${originOf(response)}:`, e instanceof Error ? e.message : e);
    return false;
  }
}

// ── signing in (nobody is signed in yet) ──
export async function beginLogin(rp: Rp) {
  const options = await generateAuthenticationOptions({ rpID: rp.rpID, userVerification: "required" });   // no allowCredentials: the device offers its own passkeys
  return { options, token: makeChallengeToken("login", 0, options.challenge) };
}

/** The user id when the signed answer is genuine for a passkey that is still allowed; null otherwise. The counter and last-used time are updated. */
export async function completeLogin(rp: Rp, token: string | undefined, response: AuthenticationResponseJSON, diag: Diag = {}): Promise<number | null> {
  const ch = readChallengeToken(token, "login");
  if (!ch) { diag.reason = "challenge_missing"; return null; }
  const db = getDb();
  const row = db.prepare("SELECT id, user_id, public_key, counter, transports FROM passkeys WHERE credential_id = ?").get(response.id) as
    { id: number; user_id: number; public_key: Buffer; counter: number; transports: string | null } | undefined;
  if (!row) { diag.reason = "device_not_registered"; return null; }
  let v;
  try {
    v = await verifyAuthenticationResponse({
      response, expectedChallenge: ch.challenge, expectedOrigin: expectedOrigins(rp, response), expectedRPID: rp.rpID, requireUserVerification: true,
      authenticator: { credentialID: response.id, credentialPublicKey: new Uint8Array(row.public_key), counter: row.counter, transports: parseTransports(row.transports) }
    });
  } catch (e) { diag.reason = reasonOf(e); console.error(`[passkey] login failed (${diag.reason}) origin=${rp.origin} rpID=${rp.rpID}:`, e instanceof Error ? e.message : e); return null; }
  if (!v.verified) { diag.reason = "not_verified"; return null; }
  if (!isPasskeyEligible(row.user_id)) { diag.reason = "not_eligible"; return null; }                    // demoted / resigned since the passkey was made
  db.prepare("UPDATE passkeys SET counter = ?, last_used_at = CURRENT_TIMESTAMP WHERE id = ?").run(v.authenticationInfo.newCounter, row.id);
  return row.user_id;
}

function parseTransports(s: string | null): AuthenticatorTransportFuture[] | undefined {
  try { const a = JSON.parse(s ?? "[]"); return Array.isArray(a) && a.length ? (a as AuthenticatorTransportFuture[]) : undefined; } catch { return undefined; }
}
