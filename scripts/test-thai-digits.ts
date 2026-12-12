// Thai-keyboard digits in number fields (owner 2026-12-12). Run: node --import tsx scripts/test-thai-digits.ts
import { NEEDS_FIX, toAsciiNumber } from "../src/lib/thai-digits";
let failed = 0;
const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
ok("Thai digits become 0-9", toAsciiNumber("๑๒๓๔๕๖๗๘๙๐") === "1234567890");
ok("full-width digits become 0-9", toAsciiNumber("１２３") === "123");
ok("the Thai keys for . and , are mapped (1,883.20)", toAsciiNumber("๑ม๘๘๓ใ๒๐") === "1,883.20");
ok("plain digits are left alone and need no fix", toAsciiNumber("1883.20") === "1883.20" && !NEEDS_FIX.test("1883.20"));
ok("Thai digits are detected", NEEDS_FIX.test("๕"));
if (failed) process.exit(1); console.log("all passed");
