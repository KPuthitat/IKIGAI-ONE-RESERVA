// /go links behind the LINE digest buttons (owner 2026-12-03). Run: node --import tsx scripts/test-go-link.ts
import { safeInternalPath } from "../src/lib/safe-path";
import { pendingDigestFlex, type PendingDigest } from "../src/lib/pending-digest";

let failed = 0;
const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };

console.log("safeInternalPath");
ok("in-app admin and staff pages pass", safeInternalPath("/admin/persona/ot-approvals") === "/admin/persona/ot-approvals" && safeInternalPath("/staff/persona/leave") === "/staff/persona/leave" && safeInternalPath("/admin/accounta/expenses?month=2026-12") === "/admin/accounta/expenses?month=2026-12");
ok("other hosts, protocol-relative, backslash, traversal and non-app paths are refused",
  [null, "", "https://evil.com", "//evil.com", "/\\evil.com", "/admin/../etc/passwd", "/api/auth/logout", "/login", "javascript:alert(1)", "/admin//x", "admin/x"].every((p) => safeInternalPath(p as string | null) === null));

console.log("digest buttons");
const item = { name: "นาย ก", detail: "x", ref: null };
const digest: PendingDigest = { shiftChange: [], leave: [item], ot: [item], accountaDraft: [], roster: [], accountaUnpaid: [item] };
const flex = pendingDigestFlex({ branchName: "AT HOME CLINIC", branchId: 3, reportDate: "2026-12-04", digest });
const buttons = ((flex.contents as { footer: { contents: Array<{ action: { uri: string; label: string } }> } }).footer.contents).map((b) => b.action);
ok("one button per pending type (leave, OT, unpaid bills)", buttons.length === 3);
ok("every button goes through /go with this card's branch", buttons.every((b) => b.uri.includes("/go?branch=3&to=")));
ok("the target pages are the right ones", decodeURIComponent(buttons[1].uri).includes("to=/admin/persona/ot-approvals") && decodeURIComponent(buttons[2].uri).includes("to=/admin/accounta/expenses"));
ok("a target built by the card always passes the safety check", buttons.every((b) => safeInternalPath(decodeURIComponent(new URL(b.uri).searchParams.get("to") ?? "")) !== null));
const plain = pendingDigestFlex({ branchName: "X", reportDate: "2026-12-04", digest });
ok("without a branch id the old direct links remain", ((plain.contents as { footer: { contents: Array<{ action: { uri: string } }> } }).footer.contents).every((b) => !b.action.uri.includes("/go?")));
if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log("\nall go-link checks passed");
