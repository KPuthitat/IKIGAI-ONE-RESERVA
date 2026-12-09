// Passkeys end to end with a software authenticator (no browser): register → sign in → replay / tamper / demote / limits.
// Run: node --import tsx scripts/test-passkeys.ts
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
const TMP = path.join(process.cwd(), "data", "test-passkeys.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const { getDb } = await import("../src/lib/db");
  const PK = await import("../src/lib/passkeys");
  const { isoCBOR, isoBase64URL } = await import("@simplewebauthn/server/helpers");
  const db = getDb();
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  const mk = (u: string, role: string, c = 0) => Number(db.prepare("INSERT INTO users (username,password_hash,display_name,role,status,is_c_level) VALUES (?,?,?,?, 'active', ?)").run(u, "x", u, role, c).lastInsertRowid);
  const exec = mk("exec", "staff", 1), admin = mk("adm", "admin"), staff = mk("stf", "staff");
  const rp = { origin: "https://example.test", rpID: "example.test" };

  // a software authenticator: one P-256 key, a credential id, a counter
  const sha = (b: Buffer | string) => crypto.createHash("sha256").update(b).digest();
  const makeAuthenticator = () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
    const credId = crypto.randomBytes(32);
    let counter = 0;
    const cose = isoCBOR.encode(new Map<string | number, Uint8Array | number>([[1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(Buffer.from(jwk.x, "base64url"))], [-3, new Uint8Array(Buffer.from(jwk.y, "base64url"))]]));
    const b64 = (b: Buffer | Uint8Array) => Buffer.from(b).toString("base64url");
    const flagsReg = 0x45, flagsGet = 0x05;       // user present + user verified (+ attested data)
    const ctr = () => { const x = Buffer.alloc(4); x.writeUInt32BE(counter); return x; };
    return {
      credId, id: b64(credId),
      register(challenge: string, origin = rp.origin) {
        const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin, crossOrigin: false }));
        const len = Buffer.alloc(2); len.writeUInt16BE(credId.length);
        const authData = Buffer.concat([sha(rp.rpID), Buffer.from([flagsReg]), ctr(), Buffer.alloc(16), len, credId, Buffer.from(cose)]);
        const attestationObject = Buffer.from(isoCBOR.encode(new Map<string, string | Map<string, string> | Uint8Array>([["fmt", "none"], ["attStmt", new Map<string, string>()], ["authData", new Uint8Array(authData)]])));
        return { id: b64(credId), rawId: b64(credId), type: "public-key" as const, clientExtensionResults: {}, response: { clientDataJSON: b64(clientDataJSON), attestationObject: b64(attestationObject), transports: ["internal" as const] } };
      },
      login(challenge: string, o: { origin?: string; userId?: number; tamper?: boolean; bumpCounter?: boolean } = {}) {
        if (o.bumpCounter !== false) counter++;
        const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin: o.origin ?? rp.origin, crossOrigin: false }));
        const authData = Buffer.concat([sha(rp.rpID), Buffer.from([flagsGet]), ctr()]);
        const sig = crypto.sign("sha256", Buffer.concat([authData, sha(clientDataJSON)]), privateKey);
        if (o.tamper) sig[sig.length - 1] ^= 0xff;
        return { id: b64(credId), rawId: b64(credId), type: "public-key" as const, clientExtensionResults: {}, response: { clientDataJSON: b64(clientDataJSON), authenticatorData: b64(authData), signature: b64(sig), userHandle: b64(Buffer.from(String(o.userId ?? exec))) } };
      }
    };
  };
  const device = makeAuthenticator();
  void isoBase64URL;

  console.log("who may use it:");
  ok("an executive and an admin may; plain staff may not (for now)", PK.isPasskeyEligible(exec) && PK.isPasskeyEligible(admin) && !PK.isPasskeyEligible(staff));
  db.prepare("UPDATE users SET status = 'resigned' WHERE id = ?").run(admin);
  ok("a resigned admin may not", !PK.isPasskeyEligible(admin));
  db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(admin);

  console.log("\nthe challenge cookie:");
  const t = PK.makeChallengeToken("login", 0, "abc");
  ok("it reads back for its purpose and carries the challenge", PK.readChallengeToken(t, "login")?.challenge === "abc");
  ok("it is refused for another purpose, after 5 minutes, or when altered", PK.readChallengeToken(t, "register") === null && PK.readChallengeToken(t, "login", Date.now() + 6 * 60_000) === null && PK.readChallengeToken(t.slice(0, -2) + "xx", "login") === null && PK.readChallengeToken(undefined, "login") === null);

  console.log("\nregistering a device:");
  const reg = await PK.beginRegistration(exec, rp);
  ok("the options ask for a resident, user-verified credential and carry no attestation", reg.options.authenticatorSelection?.residentKey === "required" && reg.options.authenticatorSelection?.userVerification === "required" && reg.options.attestation === "none");
  const bad1 = await PK.completeRegistration(exec, rp, reg.token, device.register("not-the-challenge"), "x").catch(() => false);
  ok("an answer to a different challenge is refused", bad1 === false && PK.listPasskeys(exec).length === 0);
  const other = await PK.completeRegistration(admin, rp, reg.token, device.register(reg.options.challenge), "x").catch(() => false);
  ok("a challenge made for one person cannot register a device for another", other === false && PK.listPasskeys(admin).length === 0);
  const wrongOrigin = await PK.completeRegistration(exec, rp, reg.token, device.register(reg.options.challenge, "https://evil.test"), "x").catch(() => false);
  ok("an answer from another website (origin) is refused", wrongOrigin === false);
  const done = await PK.completeRegistration(exec, rp, reg.token, device.register(reg.options.challenge), "iPhone ของหมอ");
  ok("a genuine answer registers the device", done === true && PK.listPasskeys(exec).length === 1 && PK.listPasskeys(exec)[0].deviceName === "iPhone ของหมอ");
  const stored = db.prepare("SELECT * FROM passkeys WHERE user_id = ?").get(exec) as Record<string, unknown>;
  ok("only a public key and a counter are kept — no image or face data column exists", Object.keys(stored).sort().join() === ["counter", "created_at", "credential_id", "device_name", "id", "last_used_at", "public_key", "transports", "user_id"].sort().join());

  console.log("\nsigning in:");
  const lg = await PK.beginLogin(rp);
  const uid = await PK.completeLogin(rp, lg.token, device.login(lg.options.challenge));
  ok("a genuine signature from the registered device signs the executive in", uid === exec);
  const row = db.prepare("SELECT counter, last_used_at FROM passkeys WHERE user_id = ?").get(exec) as { counter: number; last_used_at: string | null };
  ok("the counter moves and the last-used time is stamped", row.counter === 1 && !!row.last_used_at);
  const lg2 = await PK.beginLogin(rp);
  ok("a tampered signature is refused", await PK.completeLogin(rp, lg2.token, device.login(lg2.options.challenge, { tamper: true })) === null);
  ok("an answer signed for another challenge is refused (no replay)", await PK.completeLogin(rp, lg2.token, device.login("some-old-challenge")) === null);
  ok("an answer from another website is refused", await PK.completeLogin(rp, lg2.token, device.login(lg2.options.challenge, { origin: "https://evil.test" })) === null);
  ok("a login without the challenge cookie is refused", await PK.completeLogin(rp, undefined, device.login(lg2.options.challenge)) === null);
  const stranger = makeAuthenticator();
  ok("a device that was never registered is refused", await PK.completeLogin(rp, lg2.token, stranger.login(lg2.options.challenge)) === null);
  db.prepare("UPDATE users SET is_c_level = 0 WHERE id = ?").run(exec);
  const lg3 = await PK.beginLogin(rp);
  ok("once the person is no longer an executive / admin the passkey no longer signs in", await PK.completeLogin(rp, lg3.token, device.login(lg3.options.challenge)) === null);
  db.prepare("UPDATE users SET is_c_level = 1 WHERE id = ?").run(exec);

  console.log("\nmanaging devices:");
  ok("someone else cannot delete a device; its owner can", PK.deletePasskey(admin, PK.listPasskeys(exec)[0].id) === false && PK.deletePasskey(exec, PK.listPasskeys(exec)[0].id) === true && PK.listPasskeys(exec).length === 0);
  for (let i = 0; i < 6; i++) db.prepare("INSERT INTO passkeys (user_id, credential_id, public_key, device_name) VALUES (?,?,?,?)").run(exec, `c${i}`, Buffer.from([1]), `d${i}`);
  let blocked = ""; try { await PK.beginRegistration(exec, rp); } catch (e) { blocked = (e as Error).message; }
  ok("at most 6 devices per person", blocked === "too_many");

  console.log("\nwhen the configured address is wrong (a real case: http:// instead of https://):");
  db.prepare("DELETE FROM passkeys").run();
  const httpRp = { origin: "http://example.test", rpID: "example.test" };
  const d2 = makeAuthenticator();
  const r2 = await PK.beginRegistration(exec, httpRp);
  const dg: { reason?: string } = {};
  ok("a device on https:// still registers when the configured base URL says http://", await PK.completeRegistration(exec, httpRp, r2.token, d2.register(r2.options.challenge, "https://example.test"), "iPhone", dg) === true && PK.listPasskeys(exec).length === 1);
  const l2 = await PK.beginLogin(httpRp);
  ok("and signs in", await PK.completeLogin(httpRp, l2.token, d2.login(l2.options.challenge, { origin: "https://example.test" })) === exec);
  const dg2: { reason?: string } = {};
  const r3 = await PK.beginRegistration(admin, httpRp);
  ok("a failure says why: another website → origin_mismatch", await PK.completeRegistration(admin, httpRp, r3.token, makeAuthenticator().register(r3.options.challenge, "https://evil.test"), "x", dg2) === false && /^origin_mismatch/.test(dg2.reason ?? ""));
  const dg3: { reason?: string } = {};
  ok("a failure says why: no challenge cookie → challenge_missing", await PK.completeRegistration(admin, httpRp, undefined, makeAuthenticator().register(r3.options.challenge), "x", dg3) === false && dg3.reason === "challenge_missing");
  const dg4: { reason?: string } = {};
  const l3 = await PK.beginLogin(httpRp);
  ok("a failure says why: unknown device → device_not_registered", await PK.completeLogin(httpRp, l3.token, makeAuthenticator().login(l3.options.challenge), dg4) === null && dg4.reason === "device_not_registered");

  console.log("\nthe page is on a subdomain of the site (www.):");
  db.prepare("DELETE FROM passkeys").run();
  const rpW = { origin: "https://example.test", rpID: "example.test" };
  const dw = makeAuthenticator();
  const rw = await PK.beginRegistration(exec, rpW);
  ok("a device on https://www.<site> registers (the rpID covers its host)", await PK.completeRegistration(exec, rpW, rw.token, dw.register(rw.options.challenge, "https://www.example.test"), "Mac") === true);
  const lw = await PK.beginLogin(rpW);
  ok("and signs in from there", await PK.completeLogin(rpW, lw.token, dw.login(lw.options.challenge, { origin: "https://www.example.test" })) === exec);
  const dx: { reason?: string } = {};
  const rx = await PK.beginRegistration(admin, rpW);
  ok("a look-alike host (example.test.evil.com) is refused, and the reason names both origins", await PK.completeRegistration(admin, rpW, rx.token, makeAuthenticator().register(rx.options.challenge, "https://example.test.evil.com"), "x", dx) === false && /origin_mismatch/.test(dx.reason ?? "") && /evil\.com/.test(dx.reason ?? ""));
  const dy: { reason?: string } = {};
  const ry = await PK.beginRegistration(admin, rpW);
  ok("a subdomain over plain http is refused", await PK.completeRegistration(admin, rpW, ry.token, makeAuthenticator().register(ry.options.challenge, "http://www.example.test"), "x", dy) === false);

  console.log(`\n${failed ? "FAILED" : "all passkey checks passed"}`);
  cleanup(); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); cleanup(); process.exit(1); });
