// The purchase flow lives under INVENTA (owner 2026-12-10). Run: node --import tsx scripts/test-purchasing-moved.ts
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
let failed = 0;
const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
const root = process.cwd();
const exists = (p: string) => fs.existsSync(path.join(root, p));
const walk = (d: string): string[] => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);

(async () => {
  const NEW = { memos: "src/app/staff/inventa/purchasing/memos", requests: "src/app/staff/inventa/purchasing/requests", flow: "src/app/staff/inventa/purchasing/flow", authority: "src/app/staff/inventa/purchasing/authority" };
  ok("the four pages live under /staff/inventa/purchasing", Object.values(NEW).every((d) => exists(`${d}/page.tsx`)) && exists(`${NEW.requests}/delegations/page.tsx`));
  ok("the old page folders are gone (nothing left to serve at the old addresses)", !exists("src/app/admin/memos") && !exists("src/app/admin/purchase-flow") && !exists("src/app/admin/accounta/purchasing") && !exists("src/app/admin/accounta/authority"));

  const cfg = require(path.join(root, "next.config.js"));
  const rules: Array<{ source: string; destination: string }> = await cfg.redirects();
  const want: Record<string, string> = { "/admin/memos": "/staff/inventa/purchasing/memos", "/admin/purchase-flow": "/staff/inventa/purchasing/flow", "/admin/accounta/purchasing": "/staff/inventa/purchasing/requests", "/admin/accounta/authority": "/staff/inventa/purchasing/authority" };
  ok("every old address redirects to its new page", Object.entries(want).every(([from, to]) => rules.some((r) => r.source === from && r.destination === to)));
  ok("sub-pages of the PR area (e.g. delegations) are redirected too", rules.some((r) => r.source === "/admin/accounta/purchasing/:path*" && r.destination === "/staff/inventa/purchasing/requests/:path*"));
  ok("each redirect lands on a page that exists", rules.every((r) => { const d = r.destination.replace("/:path*", ""); return exists(`src/app${d}/page.tsx`); }));

  // nothing in the code still points at an old address (API routes under /api/admin/... are different and stay)
  const OLD = /(?<!\/api)\/admin\/(memos|purchase-flow|accounta\/purchasing|accounta\/authority)(?![\w-])/;
  const stale = walk("src").filter((f) => /\.(ts|tsx)$/.test(f) && OLD.test(fs.readFileSync(path.join(root, f), "utf8")));
  ok(`no source file still links to an old address${stale.length ? ` (${stale.join(", ")})` : ""}`, stale.length === 0);

  const staffLayout = fs.readFileSync(path.join(root, "src/app/staff/layout.tsx"), "utf8"), adminLayout = fs.readFileSync(path.join(root, "src/app/admin/layout.tsx"), "utf8");
  ok("INVENTA's menu carries the whole purchase flow (memos, PR/PO, flow, authority)", ["purchasing/memos", "purchasing/requests", "purchasing/flow", "purchasing/authority"].every((p) => staffLayout.includes(`/staff/inventa/${p}`)));
  ok("the admin console no longer has its own เบิกจ่าย section", !adminLayout.includes('label: "เบิกจ่าย"'));
  if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
  console.log("\nall purchasing-moved checks passed");
})();
