// The shared track-and-trace link must start with the public address, never the server's own origin (owner 2026-12-10). Run: node --import tsx scripts/test-track-link-url.ts
import fs from "node:fs";
import path from "node:path";
const TMP = path.join(process.cwd(), "data", "test-track-link-url.db");
function cleanup() { for (const f of [TMP, `${TMP}-wal`, `${TMP}-shm`]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } } }
cleanup(); fs.mkdirSync(path.dirname(TMP), { recursive: true }); process.env.DATABASE_PATH = TMP;

(async () => {
  const T = await import("../src/lib/purchase-track-link");
  let failed = 0;
  const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
  ok("no env → the production address", T.publicBase({}) === "https://ikigaimedihealth.com");
  ok("PUBLIC_BASE_URL wins, trailing slash dropped", T.publicBase({ PUBLIC_BASE_URL: "https://example.org/" }) === "https://example.org");
  ok("NEXT_PUBLIC_PUBLIC_BASE_URL is used when PUBLIC_BASE_URL is empty", T.publicBase({ NEXT_PUBLIC_PUBLIC_BASE_URL: "https://x.example.com" }) === "https://x.example.com");
  ok("a localhost / loopback / non-http value is never used", ["http://localhost:3010", "https://localhost:3010", "http://127.0.0.1:3010", "http://0.0.0.0:3010", "ikigai.com", ""].every((v) => T.publicBase({ PUBLIC_BASE_URL: v }) === "https://ikigaimedihealth.com"));
  const url = T.trackUrl(T.makeTrackToken("p", 1), {});
  ok("the link is <public address>/track/<token> and the token opens", url.startsWith("https://ikigaimedihealth.com/track/") && !url.includes("localhost") && T.readTrackToken(decodeURIComponent(url.split("/track/")[1]))?.id === 1);
  cleanup();
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall track link checks passed");
})();
