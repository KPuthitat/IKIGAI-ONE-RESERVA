// One look for every LINE card (owner 2026-12-12: "การ์ดที่ส่งเข้าไลน์ทั้งหมด ให้ปรับตาม UI UX CI ในปัจจุบัน ให้เป็นภาพเดียวกัน").
// The platform CI is purple (header, links) with a teal main action (OMNICHECK palette, see globals.css). ~70 card builders across the code base grew their own
// colours (espresso brown headers, mustard buttons, green / red / navy headers…), so the look is enforced in ONE place: every Flex message passes through
// skinFlex() on its way out (sendLinePush / sendLineReply). New cards should still start from CI + ciCard() so the source matches what is sent.

export const CI = {
  header: "#4C2FBF",      // card header (brand purple, dark)
  eyebrow: "#C9BEF5",     // the small "NOKHOOK OS" line on the header
  cta: "#0FA596",         // the main action button (teal)
  link: "#6B4FD8",        // links, secondary buttons, highlighted figures
  ink: "#1E2547",         // titles on white
  body: "#475569",        // body text
  muted: "#94A3B8",
  line: "#E2E8F0"
} as const;

type Json = Record<string, unknown>;
const HEX6 = /^#[0-9a-f]{6}$/i;
const luma = (hex: string): number => { const n = parseInt(hex.slice(1), 16); return 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255); };
const isHex = (v: unknown): v is string => typeof v === "string" && HEX6.test(v);
const DARK = 115;   // luma below this is a "dark fill" (headers, status banners): all of them become the CI header colour
const GOLD = new Set(["#a06820", "#d6a14d", "#c9b27a", "#e9c88b", "#b8860b", "#854f0b", "#9a6b1f"]);   // the old espresso/mustard accents
const BROWN_TEXT = new Set(["#4a3f30", "#5c4a33", "#3b2f22"]);

function recolorText(color: string, inHeader: boolean): string {
  const c = color.toLowerCase();
  if (GOLD.has(c)) return inHeader ? CI.eyebrow : CI.link;
  if (BROWN_TEXT.has(c)) return CI.body;
  return color;
}

function walk(node: unknown, inHeader: boolean): unknown {
  if (Array.isArray(node)) return node.map((n) => walk(n, inHeader));
  if (!node || typeof node !== "object") return node;
  const o = { ...(node as Json) };
  const t = o.type;
  if (t === "box") {
    if (isHex(o.backgroundColor) && luma(o.backgroundColor) < DARK) o.backgroundColor = CI.header;
    if (isHex(o.borderColor) && GOLD.has(o.borderColor.toLowerCase())) o.borderColor = CI.link;
    if (Array.isArray(o.contents)) o.contents = (o.contents as unknown[]).map((c) => walk(c, inHeader || (isHex(o.backgroundColor) && o.backgroundColor === CI.header)));
    return o;
  }
  if (t === "text" || t === "span") {
    if (isHex(o.color)) o.color = recolorText(o.color, inHeader);
    if (Array.isArray(o.contents)) o.contents = (o.contents as unknown[]).map((c) => walk(c, inHeader));
    return o;
  }
  if (t === "button") {
    if (o.style === "primary") o.color = CI.cta;
    else if (o.style === "link") o.color = CI.link;
    else if (isHex(o.color)) o.color = GOLD.has(o.color.toLowerCase()) ? CI.link : o.color;
    return o;
  }
  if (t === "icon" || t === "image") return o;
  if (t === "separator") { if (isHex(o.color)) o.color = CI.line; return o; }
  return o;
}

/** Dark text of a pale header → white (applied only when the header fill is replaced by the dark CI purple). */
function whiten(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(whiten);
  if (!node || typeof node !== "object") return node;
  const o = { ...(node as Json) };
  if ((o.type === "text" || o.type === "span") && isHex(o.color) && luma(o.color) < 170) o.color = "#ffffff";
  if (Array.isArray(o.contents)) o.contents = whiten(o.contents);
  return o;
}

function skinBubble(b: Json): Json {
  const out: Json = { ...b };
  if (out.header) {
    const h0 = out.header as Json;
    const wasLight = isHex(h0.backgroundColor) && luma(h0.backgroundColor) >= 170;   // a pale header: its dark text must turn white on the purple
    const h = walk(wasLight ? whiten(h0) : h0, true) as Json;
    h.backgroundColor = CI.header;          // every card has the same header colour, whatever tone it used before
    if (h.paddingAll == null && h.paddingTop == null) h.paddingAll = "20px";
    out.header = h;
  }
  for (const k of ["hero", "body", "footer"] as const) if (out[k]) out[k] = walk(out[k], false);
  if (out.styles && typeof out.styles === "object") {
    const st = { ...(out.styles as Json) };
    if (st.header && typeof st.header === "object") st.header = { ...(st.header as Json), backgroundColor: CI.header };
    out.styles = st;
  }
  return out;
}

function skinContents(c: unknown): unknown {
  if (!c || typeof c !== "object") return c;
  const j = c as Json;
  if (j.type === "bubble") return skinBubble(j);
  if (j.type === "carousel" && Array.isArray(j.contents)) return { ...j, contents: (j.contents as unknown[]).map(skinContents) };
  return c;
}

/** Restyle a Flex message to the CI (idempotent, never mutates the input). Anything that is not a Flex message is returned as it is. */
export function skinFlex<T extends { type: string; contents?: unknown }>(msg: T): T {
  if (!msg || msg.type !== "flex") return msg;
  return { ...msg, contents: skinContents(msg.contents) };
}
export const skinMessages = <T extends { type: string; contents?: unknown }>(msgs: T[]): T[] => msgs.map(skinFlex);

/** The standard card: eyebrow, optional badge, title, body lines and ONE main button — what new notifications should use (same look as skinFlex output). */
export function ciCard(args: { altText: string; badge?: string; title: string; lines?: string[]; button?: { label: string; url: string } }) {
  return {
    type: "flex" as const, altText: args.altText,
    contents: {
      type: "bubble", size: "giga",
      header: { type: "box", layout: "vertical", backgroundColor: CI.header, paddingAll: "20px", contents: [
        { type: "text", text: "NOKHOOK OS", color: CI.eyebrow, size: "xxs", weight: "bold" },
        ...(args.badge ? [{ type: "text", text: args.badge, color: "#ffffff", size: "xs", margin: "sm" }] : []),
        { type: "text", text: args.title, color: "#ffffff", size: "lg", weight: "bold", wrap: true, margin: "md" }
      ] },
      ...((args.lines?.length) ? { body: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "20px", contents: args.lines.map((t) => ({ type: "text", text: t, size: "sm", color: CI.body, wrap: true })) } } : {}),
      ...(args.button ? { footer: { type: "box", layout: "vertical", paddingAll: "12px", contents: [{ type: "button", style: "primary", color: CI.cta, action: { type: "uri", label: args.button.label, uri: args.button.url } }] } } : {})
    }
  };
}
