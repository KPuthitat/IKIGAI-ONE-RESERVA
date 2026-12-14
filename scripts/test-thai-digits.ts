// Thai-keyboard digits in number fields (owner 2026-12-12). Run: node --import tsx scripts/test-thai-digits.ts
import { NEEDS_FIX, toAsciiNumber, numericKeyFor } from "../src/lib/thai-digits";
let failed = 0;
const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
ok("Thai digits become 0-9", toAsciiNumber("๑๒๓๔๕๖๗๘๙๐") === "1234567890");
ok("full-width digits become 0-9", toAsciiNumber("１２３") === "123");
ok("the Thai keys for . and , are mapped (1,883.20)", toAsciiNumber("๑ม๘๘๓ใ๒๐") === "1,883.20");
ok("plain digits are left alone and need no fix", toAsciiNumber("1883.20") === "1883.20" && !NEEDS_FIX.test("1883.20"));
ok("Thai digits are detected", NEEDS_FIX.test("๕"));
// the physical key decides, whatever layout is active (a Thai layout's number row gives ๅ / ภ ถ … but KeyboardEvent.code stays Digit1 / Digit4 / Digit5)
const dec = { decimal: true, signed: false }, num = { decimal: false, signed: false };
ok("Thai layout: the Digit1 key (types ๅ) gives 1", numericKeyFor("Digit1", "ๅ", false, num) === "1");
ok("Thai layout: the Digit4 key (types ภ) gives 4", numericKeyFor("Digit4", "ภ", false, num) === "4");
ok("English layout: Digit5 already types 5 — left alone", numericKeyFor("Digit5", "5", false, num) === null);
ok("Shift + a digit key is a symbol — left alone", numericKeyFor("Digit1", "!", true, dec) === null);
ok("the Period key (Thai ใ) gives . in a decimal field only", numericKeyFor("Period", "ใ", false, dec) === "." && numericKeyFor("Period", "ใ", false, num) === null);
ok("the Comma key (Thai ม) gives , in a decimal field only", numericKeyFor("Comma", "ม", false, dec) === "," && numericKeyFor("Comma", "ม", false, num) === null);
ok("the Minus key gives - only in a signed field", numericKeyFor("Minus", "ข", false, { decimal: true, signed: true }) === "-" && numericKeyFor("Minus", "ข", false, dec) === null);
ok("a letter key is never turned into a number", numericKeyFor("KeyA", "ฟ", false, dec) === null);
if (failed) process.exit(1); console.log("all passed");
