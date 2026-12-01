// Short-lived, signed proof that a browser just completed LINE Login (QR scan)
// as a given LINE userId — used by browser self-registration (owner 2026-12-01)
// in place of the LIFF accessToken that only exists inside the LINE app.
// The userId is never client-asserted: the token is minted by our own OAuth
// callback and HMAC-signed, so it can't be forged or swapped.
import crypto from "node:crypto";

export const LINE_REG_COOKIE = "line_reg";
export const LINE_REG_TTL_SEC = 15 * 60;

const secret = () => process.env.RESERVA_SECRET_KEY || "line-reg-token";
const sign = (payload: string) => crypto.createHmac("sha256", secret()).update(payload).digest("hex").slice(0, 40);

export function signLineReg(lineUserId: string, now = Date.now()): string {
  const payload = `${lineUserId}.${now}`;
  return Buffer.from(`${payload}.${sign(payload)}`).toString("base64url");
}

/** The verified LINE userId, or null when missing / tampered / older than 15 minutes. */
export function verifyLineReg(token: string | undefined | null, now = Date.now()): string | null {
  if (!token) return null;
  try {
    const raw = Buffer.from(token, "base64url").toString("utf8");
    const i = raw.lastIndexOf("."), j = raw.lastIndexOf(".", i - 1);
    const lineUserId = raw.slice(0, j), ts = raw.slice(j + 1, i), sig = raw.slice(i + 1);
    const expect = sign(`${lineUserId}.${ts}`);
    if (!lineUserId || sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
    const age = now - Number(ts);
    return age >= 0 && age <= LINE_REG_TTL_SEC * 1000 ? lineUserId : null;
  } catch { return null; }
}
