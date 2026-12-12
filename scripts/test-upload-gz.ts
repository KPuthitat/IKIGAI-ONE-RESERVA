// A browser-gzipped big upload is inflated on the server (owner 2026-12-12). Run: node --import tsx scripts/test-upload-gz.ts
import zlib from "node:zlib";
import { unwrapUpload } from "../src/lib/upload-gz";
let failed = 0;
const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
const code = (f: () => unknown) => { try { f(); return "none"; } catch (e) { return (e as Error).message; } };
const big = Buffer.alloc(20 * 1024 * 1024, "<row>รายการ</row>");
const gz = zlib.gzipSync(big);
ok("a 20 MB sheet gzips to far under nginx's 12 MB", gz.length < 1024 * 1024);
const r = unwrapUpload("รายงานใบเสร็จ.xlsx.gz", gz, 80 * 1024 * 1024);
ok("the real name comes back (.gz stripped) with the original bytes", r.name === "รายงานใบเสร็จ.xlsx" && r.data.equals(big));
const plain = Buffer.from("PK-plain");
ok("a file that is not .gz passes through untouched", unwrapUpload("a.xlsx", plain, 10).data === plain && unwrapUpload("a.xlsx", plain, 10).name === "a.xlsx");
ok("the suffix is case-insensitive", unwrapUpload("A.XLSX.GZ", gz, 80 * 1024 * 1024).name === "A.XLSX");
ok("the inflated size is capped (a gzip bomb is refused)", code(() => unwrapUpload("a.xlsx.gz", gz, 5 * 1024 * 1024)) === "too_large");
ok("a .gz name over data that is not gzip is refused", code(() => unwrapUpload("a.xlsx.gz", plain, 1024)) === "bad_gzip");
ok("truncated gzip data is refused", code(() => unwrapUpload("a.xlsx.gz", gz.subarray(0, 100), 80 * 1024 * 1024)) === "bad_gzip");
if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log("\nall passed");
