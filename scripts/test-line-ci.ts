// Every LINE card gets the same CI look (owner 2026-12-12). Run: node --import tsx scripts/test-line-ci.ts
import { skinFlex, skinMessages, ciCard, CI } from "../src/lib/line-ci";
let failed = 0;
const ok = (n: string, c: boolean) => { if (c) console.log(`  ✓ ${n}`); else { failed++; console.error(`  ✗ FAIL: ${n}`); } };
type J = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const legacy = (): J => ({ type: "flex", altText: "x", contents: { type: "bubble", size: "giga",
  header: { type: "box", layout: "vertical", backgroundColor: "#281a0e", paddingAll: "20px", contents: [{ type: "text", text: "NOKHOOK OS", color: "#d6a14d", size: "xxs" }, { type: "text", text: "ใบขอซื้อได้รับอนุมัติ", color: "#ffffff" }] },
  body: { type: "box", layout: "vertical", contents: [{ type: "text", text: "ยอด", color: "#a06820" }, { type: "text", text: "ปกติ", color: "#1a1a2e" }, { type: "text", text: "น้ำตาล", color: "#4a3f30" }, { type: "box", layout: "vertical", backgroundColor: "#fffbeb", contents: [] }] },
  footer: { type: "box", layout: "vertical", contents: [{ type: "button", style: "primary", color: "#a06820", action: { type: "uri", label: "เปิดดู", uri: "https://x" } }, { type: "button", style: "link", color: "#999999", action: { type: "uri", label: "อื่น", uri: "https://y" } }] },
  styles: { header: { backgroundColor: "#281a0e" }, body: { backgroundColor: "#ffffff" } } } });

const a = legacy(), before = JSON.stringify(a);
const r = skinFlex(a) as J;
ok("the input is never mutated", JSON.stringify(a) === before);
ok("the espresso header becomes the CI purple (box and styles)", r.contents.header.backgroundColor === CI.header && r.contents.styles.header.backgroundColor === CI.header);
ok("the gold eyebrow in the header becomes the light purple", r.contents.header.contents[0].color === CI.eyebrow && r.contents.header.contents[1].color === "#ffffff");
ok("gold figures in the body become the brand purple; ordinary and brown text are tidied", r.contents.body.contents[0].color === CI.link && r.contents.body.contents[1].color === "#1a1a2e" && r.contents.body.contents[2].color === CI.body);
ok("the main (primary) button is teal, a link button brand purple", r.contents.footer.contents[0].color === CI.cta && r.contents.footer.contents[1].color === CI.link);
ok("light callout fills are left alone", r.contents.body.contents[3].backgroundColor === "#fffbeb");

const tone = (bg: string): J => ({ type: "flex", altText: "t", contents: { type: "bubble", header: { type: "box", layout: "vertical", backgroundColor: bg, contents: [{ type: "text", text: "T", color: "#ffffff" }] }, styles: { header: { backgroundColor: bg } } } });
ok("status headers (green / red / navy / amber / violet / dark teal) all become the same header colour", ["#0F7A4F", "#B91C1C", "#1A2B50", "#B45309", "#7C3AED", "#0E2724", "#DC2626", "#1F2547"].every((c) => (skinFlex(tone(c)) as J).contents.header.backgroundColor === CI.header));
ok("a light header (already pale) is also unified, not left behind", (skinFlex(tone("#FFFFFF")) as J).contents.header.backgroundColor === CI.header);
const car: J = { type: "flex", altText: "c", contents: { type: "carousel", contents: [tone("#0F7A4F").contents, tone("#B91C1C").contents] } };
ok("every bubble of a carousel is restyled", (skinFlex(car) as J).contents.contents.every((b: J) => b.header.backgroundColor === CI.header));
ok("dark text of a pale header turns white on the purple", (() => { const c: J = { type: "flex", altText: "p", contents: { type: "bubble", header: { type: "box", layout: "vertical", backgroundColor: "#F4F7F6", contents: [{ type: "text", text: "T", color: "#1a1a2e" }] } } }; const r = skinFlex(c) as J; return r.contents.header.backgroundColor === CI.header && r.contents.header.contents[0].color === "#ffffff"; })());
ok("idempotent: skinning a skinned card changes nothing", JSON.stringify(skinFlex(skinFlex(a) as J)) === JSON.stringify(skinFlex(a)));
ok("text messages and unknown shapes pass through untouched", (skinFlex({ type: "text", text: "hi" } as J) as J).text === "hi" && skinMessages([{ type: "text", text: "a" }]).length === 1);
ok("a bubble with no header is only recoloured, not given one", (skinFlex({ type: "flex", altText: "n", contents: { type: "bubble", body: { type: "box", layout: "vertical", contents: [] } } } as J) as J).contents.header === undefined);
ok("ciCard builds the standard card with the CI colours", (() => { const c = ciCard({ altText: "a", badge: "ประกาศ", title: "หัวข้อ", lines: ["บรรทัด"], button: { label: "เปิด", url: "https://z" } }) as J; return c.contents.header.backgroundColor === CI.header && c.contents.header.contents[0].text === "NOKHOOK OS" && c.contents.footer.contents[0].color === CI.cta; })());
ok("and ciCard output is already stable under skinFlex", (() => { const c = ciCard({ altText: "a", title: "t", lines: ["l"], button: { label: "o", url: "https://z" } }); return JSON.stringify(skinFlex(c as J)) === JSON.stringify(c); })());
if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log("\nall passed");
