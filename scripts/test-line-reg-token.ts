// Run: node --import tsx scripts/test-line-reg-token.ts
import { signLineReg, verifyLineReg, LINE_REG_TTL_SEC } from "../src/lib/line-reg-token";
let failed = 0;
const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
const t = signLineReg("Uabc123", 1_000_000);
ok("a fresh token verifies to its LINE userId", verifyLineReg(t, 1_000_000 + 5000) === "Uabc123");
ok("expires after 15 minutes", verifyLineReg(t, 1_000_000 + (LINE_REG_TTL_SEC + 1) * 1000) === null);
const raw = Buffer.from(t, "base64url").toString("utf8").replace("Uabc123", "Uevil99");
ok("a swapped userId is rejected", verifyLineReg(Buffer.from(raw).toString("base64url"), 1_000_000) === null);
ok("garbage / empty is rejected", verifyLineReg("zzz", 0) === null && verifyLineReg(undefined) === null && verifyLineReg("") === null);
ok("a token from the future is rejected", verifyLineReg(t, 1_000_000 - 10) === null);
if (failed) process.exit(1);
console.log("\nall line-reg-token checks passed");
