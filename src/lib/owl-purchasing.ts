// นกฮูกจัดซื้อ (owner 2026-12-07): in a purchasing group (bound to one branch by the owner) a tagged order list becomes DRAFT PRs, one per vendor.
// Rules, all in code: the model only splits the text into lines; vendors are matched to the branch's vendor master (no match / ambiguous → ask back,
// nothing is created); the sender must be allowed to key PRs for the branch (canKeyPr); nothing is made until the sender presses confirm (signed,
// 5 minutes, same LINE account); the PR stays a DRAFT so quota / quote comparison / approval / PO run as usual.

import crypto from "node:crypto";
import { getDb, logPersonaAction } from "./db";
import { askOwlJson, OwlAiError, owlAiEnabled } from "./owl-ai";
import { canKeyPr, createPr, memoSkipDefault, materialCategoryName, viewerOf, PurchasingError, PURCHASING_ERROR_TH, type Viewer } from "./purchasing";

export type ParsedLine = { vendor: string; item: string; qty: number; unit: string; total: number };
export type ParsedOrder = { date: string | null; statedTotal: number | null; lines: ParsedLine[] };
export type PurchasingReply = string | { flex: { type: "flex"; altText: string; contents: unknown } } | null;

const TTL_SEC = 300;
const sign = (p: string, secret: string) => crypto.createHmac("sha256", secret).update(p).digest("hex").slice(0, 20);
const baht = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 2 });

/** A message that looks like an order list: several lines and at least two "=<number>" amounts. */
export const looksLikeOrder = (t: string) => t.split(/\n/).length >= 3 && (t.match(/=\s*[\d,]+/g) ?? []).length >= 2;

// ── vendor matching ──────────────────────────────────────────────────────
const norm = (s: string) => s.toLowerCase().replace(/บริษัท|จำกัด|\(มหาชน\)|หจก\.?|ห้างหุ้นส่วน|ร้าน|co\.?,?|ltd\.?/g, "").replace(/[\s.\-_,()]/g, "");
export function matchVendor(branchId: number, name: string): { id: number; name: string } | "none" | "ambiguous" {
  const rows = getDb().prepare("SELECT id, name FROM inventa_suppliers WHERE branch_id = ? AND active = 1").all(branchId) as Array<{ id: number; name: string }>;
  const n = norm(name);
  if (!n) return "none";
  const exact = rows.filter((r) => norm(r.name) === n);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return "ambiguous";
  const part = rows.filter((r) => { const m = norm(r.name); return m.length >= 3 && n.length >= 3 && (m.includes(n) || n.includes(m)); });
  return part.length === 1 ? part[0] : part.length > 1 ? "ambiguous" : "none";
}

// ── parsing (the only model step) ────────────────────────────────────────
const PARSE_SYSTEM = `คุณแยกข้อความสั่งซื้อของร้านอาหารภาษาไทยเป็น JSON เท่านั้น ห้ามมีข้อความอื่น ห้ามคาดเดาตัวเลข
รูปแบบ: {"date":"YYYY-MM-DD หรือ null","statedTotal":ตัวเลขหรือ null,"lines":[{"vendor":"ชื่อผู้จำหน่าย","item":"ชื่อสินค้า","qty":ตัวเลข,"unit":"หน่วย","total":ยอดเงินบาทของรายการนั้น}]}
กฎ: ผู้จำหน่ายมักอยู่บรรทัดถัดจากรายการสินค้า (ใช้กับรายการที่อยู่บรรทัดก่อนหน้าและรายการถัดๆ ไปที่ยังไม่มีผู้จำหน่ายจนถึงชื่อนั้น);
บรรทัดที่มีแค่ชื่อร้านกับยอดเงิน (เช่น "Freshket =1,870บาท") ให้เป็น 1 รายการ item "ตามบิล" qty 1 unit "รายการ" vendor ชื่อร้านนั้น;
"5โล" = qty 5 unit "กก."; ไม่ระบุจำนวนให้ qty 1; total คือยอดเงินท้าย "=" ; statedTotal คือยอดรวมท้ายข้อความ ("ทั้งหมด=");
วันที่แบบ 7/12/26 = วัน/เดือน/ปี ค.ศ. 20yy; ถ้าอ่านไม่ได้ให้ใช้ null`;

export async function parseOrderText(text: string, today: string): Promise<ParsedOrder> {
  const raw = await askOwlJson(PARSE_SYSTEM, `วันนี้ ${today}\n---\n${text}`);
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) throw new OwlAiError("bad_response", "อ่านข้อความสั่งซื้อไม่ได้");
  const j = JSON.parse(m[0]) as { date?: string | null; statedTotal?: number | null; lines?: Array<Record<string, unknown>> };
  const lines = (j.lines ?? []).map((l) => ({ vendor: String(l.vendor ?? "").trim(), item: String(l.item ?? "").trim(), qty: Number(l.qty), unit: String(l.unit ?? "").trim(), total: Number(l.total) }));
  return { date: typeof j.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(j.date) ? j.date : null, statedTotal: typeof j.statedTotal === "number" ? j.statedTotal : null, lines };
}

// ── setup commands (owner only) + order handling ─────────────────────────
const ownerOf = (line?: string) => line ? (getDb().prepare("SELECT id FROM users WHERE line_user_id = ? AND role = 'super_admin' AND status NOT IN ('disabled','resigned','terminated')").get(line) as { id: number } | undefined) ?? null : null;
type Br = { id: number; name: string; slug: string | null };
export const purchasingGroupBranches = (groupId: string): Br[] =>
  getDb().prepare("SELECT b.id, b.name, b.slug FROM owl_purchasing_branches g JOIN branches b ON b.id = g.branch_id WHERE g.group_id = ? ORDER BY b.id").all(groupId) as Br[];

/** Short names a branch is called by: its slug, the first word of its name (and its first 4 letters), plus the Thai nicknames the owner uses. */
const THAI_ALIAS: Record<string, string> = { nama: "นามะ", hypo: "ไฮโป" };
export function branchAliases(b: Br): string[] {
  const first = norm(b.name.split(/\s+/)[0] ?? "");
  const out = new Set<string>([norm(b.slug ?? ""), first, first.length >= 6 ? first.slice(0, 4) : ""]);
  for (const k of Array.from(out)) if (THAI_ALIAS[k]) out.add(THAI_ALIAS[k]);
  return Array.from(out).filter((x) => x.length >= 3);
}
/** Branches (of those given) that a token, or a whole message, points to. */
const branchesNamedIn = (text: string, list: Br[]) => { const t = norm(text); return list.filter((b) => branchAliases(b).some((al) => t.includes(al))); };
const branchesForToken = (token: string, list: Br[]) => { const t = norm(token); return t.length < 3 ? [] : list.filter((b) => norm(b.name).includes(t) || branchAliases(b).includes(t)); };

/** "ตั้งกลุ่มจัดซื้อ นามะ ไฮโป" (adds the branches) / "เลิกกลุ่มจัดซื้อ [สาขา]" — null when the text is neither. */
export function handlePurchasingSetup(a: { groupId: string; lineUserId?: string; text: string }): string | null {
  const t = a.text.trim();
  const set = t.match(/^ตั้งกลุ่มจัดซื้อ\s*(.*)$/), off = t.match(/^(?:เลิก|ปิด)กลุ่มจัดซื้อ\s*(.*)$/);
  if (!set && !off) return null;
  const owner = ownerOf(a.lineUserId);
  if (!owner) return "การตั้งค่านี้ทำได้เฉพาะเจ้าของครับ";
  const all = getDb().prepare("SELECT id, name, slug FROM branches ORDER BY id").all() as Br[];
  const hint = `ระบุชื่อสาขาครับ เช่น “@นกฮูก ตั้งกลุ่มจัดซื้อ ${all.map((b) => b.name.split(/\s+/)[0]).join(" ")}” หรือ “ทุกสาขา” (สาขา: ${all.map((b) => b.name).join(", ")})`;
  const rest = (set ?? off)![1].trim();
  const tokens = rest.split(/[\s,]+|และ/).map((x) => x.trim()).filter(Boolean);
  const pick: Br[] = [];
  for (const tok of tokens) {
    if (/^(ทุกสาขา|ทั้งหมด)$/.test(tok)) { pick.push(...all); continue; }
    const h = branchesForToken(tok, all);
    if (h.length !== 1) return `ไม่แน่ใจว่า “${tok}” คือสาขาไหนครับ ${hint}`;
    pick.push(h[0]);
  }
  const ids = Array.from(new Set(pick.map((b) => b.id)));
  if (off) {
    if (ids.length === 0) { getDb().prepare("DELETE FROM owl_purchasing_branches WHERE group_id = ?").run(a.groupId); return "เลิกใช้กลุ่มนี้เป็นกลุ่มจัดซื้อแล้วครับ"; }
    for (const id of ids) getDb().prepare("DELETE FROM owl_purchasing_branches WHERE group_id = ? AND branch_id = ?").run(a.groupId, id);
    return `เอาสาขา ${all.filter((b) => ids.includes(b.id)).map((b) => b.name).join(", ")} ออกจากกลุ่มจัดซื้อนี้แล้วครับ`;
  }
  if (ids.length === 0) return hint;
  for (const id of ids) getDb().prepare("INSERT OR IGNORE INTO owl_purchasing_branches (group_id, branch_id, set_by) VALUES (?, ?, ?)").run(a.groupId, id, owner.id);
  const now = purchasingGroupBranches(a.groupId);
  return `ตั้งกลุ่มนี้เป็นกลุ่มจัดซื้อแล้วครับ สาขาในกลุ่มนี้: ${now.map((b) => b.name).join(", ")}\nคนที่มีสิทธิ์คีย์ใบขอซื้อแท็กนกฮูกพร้อมรายการสั่งของได้เลย ถ้ากลุ่มมีหลายสาขา ให้เขียนชื่อสาขาไว้ในข้อความ (เช่น “สั่งของ นามะ …”) นกฮูกจะเตรียมใบขอซื้อร่างให้ (ต้องกดยืนยัน)`;
}

function viewerForLine(line: string | undefined, branchId: number): { name: string; viewer: Viewer } | null {
  if (!line) return null;
  const u = getDb().prepare("SELECT id, role, display_name FROM users WHERE line_user_id = ? AND status NOT IN ('disabled','resigned','terminated')").get(line) as { id: number; role: Viewer["role"]; display_name: string } | undefined;
  if (!u) return null;
  const adminBranchIds = u.role === "super_admin"
    ? (getDb().prepare("SELECT id FROM branches").all() as Array<{ id: number }>).map((b) => b.id)
    : u.role === "admin" ? (getDb().prepare("SELECT branch_id AS id FROM user_branches WHERE user_id = ? AND is_admin = 1").all(u.id) as Array<{ id: number }>).map((b) => b.id) : [];
  const viewer = viewerOf({ id: u.id, role: u.role, adminBranchIds });
  return canKeyPr(viewer, branchId) ? { name: u.display_name, viewer } : null;
}

type Draft = { date: string; vendors: Array<{ vendorId: number; vendorName: string; items: Array<{ description: string; qty: number; unit: string; unit_price: number }> }> };
const dataOf = (kind: "y" | "n", id: number, line: string, secret: string, now = Math.floor(Date.now() / 1000)) => {
  const body = `owl_pr:${kind}:${id}:${now + TTL_SEC}:${line}`;
  return `${body}:${sign(body, secret)}`;
};

// ── link-based ordering: ask the vendor, then send a card that opens that vendor's item list ──────────

/** A short message asking to order something ("สั่งของ", "นกฮูก สั่งแก๊สหน่อย", "จะสั่งกุ้ง") — not a question about past orders ("สั่งไปเท่าไร"). */
export const isOrderIntent = (text: string) => { const t = text.trim(); return t.length <= 120 && /สั่ง/.test(t) && !/(เท่าไร|เท่าไหร่|กี่|ทำไม|อะไร|ไหม|หรือยัง|แล้วยัง|\?)/.test(t); };
const baseUrl = () => (process.env.PUBLIC_BASE_URL ?? "https://ikigaimedihealth.com").replace(/\/$/, "");

/** Which branch an order is for: named in the text → the only group branch the sender may key → ask. */
function resolveBranch(groupBranches: Br[], text: string, line: string | undefined): { branch: Br } | { reply: string } | { choose: Br[] } {
  if (!line) return { reply: "ผู้สั่งต้องผูก LINE กับระบบก่อนครับ" };
  const named = branchesNamedIn(text, groupBranches);
  if (named.length > 1) return { reply: `ข้อความมีหลายสาขา (${named.map((b) => b.name).join(", ")}) ครับ กรุณาแยกส่งทีละสาขา` };
  if (named[0]) return viewerForLine(line, named[0].id) ? { branch: named[0] } : { reply: `ผู้สั่งไม่มีสิทธิ์คีย์ใบขอซื้อของสาขา ${named[0].name} ครับ (หัวหน้าสาขา หรือผู้ที่ได้รับมอบหมายและหัวหน้ากดรับทราบแล้ววันนี้)` };
  const mine = groupBranches.filter((b) => viewerForLine(line, b.id));
  if (mine.length === 1) return { branch: mine[0] };
  if (mine.length === 0) return { reply: "ผู้สั่งต้องผูก LINE กับระบบและมีสิทธิ์คีย์ใบขอซื้อของสาขาในกลุ่มนี้ก่อนครับ (หัวหน้าสาขา หรือผู้ที่ได้รับมอบหมายและหัวหน้ากดรับทราบแล้ววันนี้)" };
  return { choose: mine };
}

/** The card with the link to that vendor's item list (the page re-checks login, branch and PR-keying rights). */
export function vendorLinkCard(branch: { id: number; name: string }, vendor: { id: number; name: string }) {
  const url = `${baseUrl()}/staff/purchasing?branch=${branch.id}&vendor=${vendor.id}`;
  return { flex: { type: "flex" as const, altText: `เลือกสินค้า ${vendor.name} · ${branch.name}`, contents: {
    type: "bubble" as const, size: "kilo" as const,
    header: { type: "box" as const, layout: "vertical" as const, backgroundColor: "#14532d", paddingAll: "14px", contents: [{ type: "text" as const, text: `สั่งของ ${vendor.name}`, color: "#ffffff", weight: "bold" as const, size: "md" as const, wrap: true }] },
    body: { type: "box" as const, layout: "vertical" as const, spacing: "sm" as const, paddingAll: "14px", contents: [
      { type: "text" as const, text: branch.name, weight: "bold" as const, size: "md" as const, color: "#1a1a2e" },
      { type: "text" as const, text: "กดปุ่มเพื่อเข้าไปเลือกสินค้าและจำนวนของร้านนี้ แล้วบันทึกเป็นใบขอซื้อในระบบ", size: "sm" as const, color: "#1a1a2e", wrap: true } ] },
    footer: { type: "box" as const, layout: "vertical" as const, contents: [{ type: "button" as const, style: "primary" as const, color: "#15803d", action: { type: "uri" as const, label: "เลือกสินค้า", uri: url } }] }
  } } };
}

function vendorNamedIn(branchId: number, text: string): { id: number; name: string } | "none" | "ambiguous" {
  const t = norm(text);
  const rows = getDb().prepare("SELECT id, name FROM inventa_suppliers WHERE branch_id = ? AND active = 1").all(branchId) as Array<{ id: number; name: string }>;
  const hit = rows.filter((r) => { const m = norm(r.name); return m.length >= 3 && t.includes(m); });
  if (hit.length === 1) return hit[0];
  if (hit.length > 1) return "ambiguous";
  return matchVendor(branchId, text.replace(/^นกฮูก\s*/, "").replace(/^(?:แจ้ง|จะ|ขอ)?\s*สั่ง(?:ของ|ซื้อ|วัตถุดิบ)?\s*/, "").replace(/(?:หน่อย|ด้วย|นะ|ครับ|ค่ะ|คะ)\s*$/g, "").trim());
}

function startVendorAsk(a: { groupId: string; lineUserId?: string; text: string }, groupBranches: Br[]): PurchasingReply {
  const r = resolveBranch(groupBranches, a.text, a.lineUserId);
  if ("reply" in r) return r.reply;
  if ("choose" in r) {
    // the sender may key several branches of this group: ask the branch first (branch_id 0 = not chosen yet), answered by a short tagged reply
    getDb().prepare("INSERT INTO owl_pr_asks (group_id, issuer_line, branch_id) VALUES (?, ?, 0) ON CONFLICT(group_id, issuer_line) DO UPDATE SET branch_id = 0, created_at = CURRENT_TIMESTAMP").run(a.groupId, a.lineUserId as string);
    return `สั่งของสาขาไหนครับ? พิมพ์ชื่อสาขาตอบมาได้เลย ไม่ต้องแท็ก (${r.choose.map((b) => b.name).join(" / ")}) เช่น “${r.choose[0].name.split(/\s+/)[0]}”`;
  }
  const v = vendorNamedIn(r.branch.id, a.text);
  if (typeof v === "object") return vendorLinkCard(r.branch, v);   // the vendor was already named: no question needed
  getDb().prepare("INSERT INTO owl_pr_asks (group_id, issuer_line, branch_id) VALUES (?, ?, ?) ON CONFLICT(group_id, issuer_line) DO UPDATE SET branch_id = excluded.branch_id, created_at = CURRENT_TIMESTAMP").run(a.groupId, a.lineUserId as string, r.branch.id);
  return `สั่งของ ${r.branch.name} กับ vendor เจ้าไหนครับ? พิมพ์ชื่อ vendor ตอบมาได้เลย ไม่ต้องแท็ก (ภายใน 10 นาที) เช่น “Freshket”`;
}

/** The sender was asked which branch: a short tagged reply names it, then the vendor question follows (or the card, when the vendor is in the same reply). */
function answerBranchAsk(a: { groupId: string; lineUserId?: string; text: string }, groupBranches: Br[], quiet = false): PurchasingReply | undefined {
  if (!a.lineUserId) return undefined;
  const del = () => getDb().prepare("DELETE FROM owl_pr_asks WHERE group_id = ? AND issuer_line = ?").run(a.groupId, a.lineUserId);
  if (/^(ยกเลิก|ไม่สั่ง|ไม่เอา)/.test(a.text.trim())) { del(); return "ยกเลิกแล้วครับ"; }
  const named = branchesNamedIn(a.text, groupBranches);
  if (named.length !== 1) return quiet ? undefined : `ไม่แน่ใจว่าสาขาไหนครับ พิมพ์ชื่อสาขาเดียว (${groupBranches.map((b) => b.name).join(" / ")}) หรือพิมพ์ “ยกเลิก”`;
  const b = named[0];
  if (!viewerForLine(a.lineUserId, b.id)) { del(); return `ผู้สั่งไม่มีสิทธิ์คีย์ใบขอซื้อของสาขา ${b.name} ครับ`; }
  const v = vendorNamedIn(b.id, a.text.replace(new RegExp(branchAliases(b).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi"), " "));
  if (typeof v === "object") { del(); return vendorLinkCard(b, v); }
  getDb().prepare("UPDATE owl_pr_asks SET branch_id = ?, created_at = CURRENT_TIMESTAMP WHERE group_id = ? AND issuer_line = ?").run(b.id, a.groupId, a.lineUserId);
  return `สั่งของ ${b.name} กับ vendor เจ้าไหนครับ? พิมพ์ชื่อ vendor ตอบมาได้เลย ไม่ต้องแท็ก (ภายใน 10 นาที) เช่น “Freshket”`;
}

function answerVendorAsk(a: { groupId: string; lineUserId?: string; text: string }, branch: Br | undefined, quiet = false): PurchasingReply | undefined {
  if (!branch || !a.lineUserId) return undefined;
  const del = () => getDb().prepare("DELETE FROM owl_pr_asks WHERE group_id = ? AND issuer_line = ?").run(a.groupId, a.lineUserId);
  if (/^(ยกเลิก|ไม่สั่ง|ไม่เอา)/.test(a.text.trim())) { del(); return "ยกเลิกแล้วครับ"; }
  if (!viewerForLine(a.lineUserId, branch.id)) { del(); return `ผู้สั่งไม่มีสิทธิ์คีย์ใบขอซื้อของสาขา ${branch.name} แล้วครับ`; }
  const v = vendorNamedIn(branch.id, a.text);
  if (typeof v === "object") { del(); return vendorLinkCard(branch, v); }
  if (quiet && v === "none") return undefined;   // untagged chatter that matches nothing: stay silent
  return v === "ambiguous" ? "ชื่อนี้ตรงกับ vendor หลายรายครับ พิมพ์ชื่อให้เจาะจงขึ้นหน่อย (หรือพิมพ์ “ยกเลิก”)"
    : "ไม่พบ vendor ชื่อนี้ในรายชื่อของสาขาครับ พิมพ์ชื่อใหม่ หรือพิมพ์ “ยกเลิก” — เพิ่ม vendor ได้ที่ ACCOUNTA → ผู้จำหน่าย / คู่ค้า";
}

/** Handle an order text in a purchasing group. Returns a reply, or undefined when the group is not a purchasing group / the text is no order. */
export async function handleOrderMessage(a: {
  groupId: string; lineUserId?: string; text: string; secret: string; today?: string;
  parse?: (text: string, today: string) => Promise<ParsedOrder>;
}): Promise<PurchasingReply | undefined> {
  const groupBranches = purchasingGroupBranches(a.groupId);
  if (groupBranches.length === 0) return undefined;
  const isOrder = looksLikeOrder(a.text);
  const pendingAsk = a.lineUserId ? getDb().prepare("SELECT branch_id FROM owl_pr_asks WHERE group_id = ? AND issuer_line = ? AND created_at >= datetime('now', '-10 minutes')").get(a.groupId, a.lineUserId) as { branch_id: number } | undefined : undefined;
  // "สั่งกับ vendor เจ้าไหน": a short tagged text is either the answer to that question or the start of a link-based order
  if (!isOrder) {
    if (pendingAsk && pendingAsk.branch_id === 0) return answerBranchAsk(a, groupBranches);
    if (pendingAsk) return answerVendorAsk(a, groupBranches.find((b) => b.id === pendingAsk.branch_id));
    if (isOrderIntent(a.text)) return startVendorAsk(a, groupBranches);
    return undefined;
  }
  const r = resolveBranch(groupBranches, a.text, a.lineUserId);
  if ("reply" in r) return r.reply;
  if ("choose" in r) return `สั่งของสาขาไหนครับ? กรุณาเขียนชื่อสาขาในข้อความ (${r.choose.map((b) => b.name).join(" / ")}) แล้วแท็กนกฮูกส่งใหม่`;
  const branch = r.branch;
  if (!a.lineUserId) return undefined;
  const branchId = branch.id;
  const who = viewerForLine(a.lineUserId, branchId);
  if (!who) return `ผู้สั่งไม่มีสิทธิ์คีย์ใบขอซื้อของสาขา ${branch.name} ครับ (หัวหน้าสาขา หรือผู้ที่ได้รับมอบหมายและหัวหน้ากดรับทราบแล้ววันนี้)`;
  if (!materialCategoryName()) return "ยังไม่มีหมวดวัตถุดิบ (GD) ในระบบครับ";
  const today = a.today ?? new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  let parsed: ParsedOrder;
  try {
    if (!a.parse && !owlAiEnabled()) return "นกฮูก (AI) ยังไม่ได้เปิดใช้งานครับ เปิดได้ที่ตั้งค่าระบบ";
    parsed = await (a.parse ?? parseOrderText)(a.text, today);
  } catch (e) { return e instanceof OwlAiError ? e.message : "อ่านข้อความสั่งซื้อไม่สำเร็จ ลองใหม่อีกครั้งครับ"; }

  const bad = parsed.lines.filter((l) => !l.vendor || !l.item || !(l.qty > 0) || !Number.isFinite(l.total) || l.total < 0);
  if (parsed.lines.length === 0 || bad.length) return `อ่านบางรายการไม่ได้ครับ จึงยังไม่สร้างอะไร${bad.length ? `:\n${bad.map((l) => `• ${l.item || "(ไม่มีชื่อ)"} / ${l.vendor || "(ไม่มีผู้จำหน่าย)"}`).join("\n")}` : ""}\nกรุณาส่งใหม่โดยให้ชื่อผู้จำหน่ายอยู่ใต้รายการ และมียอดเงินหลัง “=” ทุกรายการ`;

  const byVendor = new Map<string, { id: number; name: string; lines: ParsedLine[] }>();
  const none: string[] = [], amb: string[] = [];
  for (const l of parsed.lines) {
    const m = matchVendor(branchId, l.vendor);
    if (m === "none") { if (!none.includes(l.vendor)) none.push(l.vendor); continue; }
    if (m === "ambiguous") { if (!amb.includes(l.vendor)) amb.push(l.vendor); continue; }
    const e = byVendor.get(m.name) ?? { id: m.id, name: m.name, lines: [] };
    e.lines.push(l); byVendor.set(m.name, e);
  }
  if (none.length || amb.length) {
    return `ยังไม่สร้างใบขอซื้อครับ เพราะชื่อผู้จำหน่ายไม่ตรงกับระบบ:\n${none.map((v) => `• ${v} — ไม่พบในรายชื่อ`).join("\n")}${none.length && amb.length ? "\n" : ""}${amb.map((v) => `• ${v} — ตรงหลายราย`).join("\n")}\nแก้ชื่อในข้อความให้ตรง หรือให้เพิ่ม vendor ที่ ACCOUNTA → ผู้จำหน่าย / คู่ค้า แล้วส่งใหม่ครับ`;
  }

  const draft: Draft = { date: parsed.date ?? today, vendors: [...byVendor.values()].map((v) => ({ vendorId: v.id, vendorName: v.name, items: v.lines.map((l) => ({ description: l.item, qty: l.qty, unit: l.unit, unit_price: Math.round((l.total / l.qty) * 100) / 100 })) })) };
  const sum = parsed.lines.reduce((s, l) => s + l.total, 0);
  const id = Number(getDb().prepare("INSERT INTO owl_pr_drafts (group_id, branch_id, issuer_line, payload) VALUES (?, ?, ?, ?)").run(a.groupId, branchId, a.lineUserId, JSON.stringify(draft)).lastInsertRowid);
  const mismatch = parsed.statedTotal != null && Math.abs(parsed.statedTotal - sum) > 0.5;
  const lines = [
    `${branch.name} · ${who.name} · ${draft.vendors.length} ผู้จำหน่าย · ${draft.date}`,
    ...draft.vendors.map((v) => `• ${v.vendorName}: ${baht(v.items.reduce((s, i) => s + i.qty * i.unit_price, 0))} บาท (${v.items.length} รายการ)`),
    `รวม ${baht(sum)} บาท${parsed.statedTotal != null ? ` (ข้อความเขียน ${baht(parsed.statedTotal)})` : ""}`,
    ...(mismatch ? ["⚠ ยอดรวมที่เขียนไม่ตรงกับผลรวมรายการ กรุณาตรวจก่อนกดยืนยัน"] : []),
    "สร้างเป็นใบขอซื้อสถานะ “ร่าง” ยังไม่ส่งอนุมัติ ตรวจ/แก้ในระบบก่อนส่ง", "กดยืนยันภายใน 5 นาที เฉพาะผู้สั่งเท่านั้นที่กดได้"
  ];
  return { flex: { type: "flex", altText: `ยืนยันสร้างใบขอซื้อร่าง ${draft.vendors.length} ใบ`, contents: {
    type: "bubble", size: "kilo",
    header: { type: "box", layout: "vertical", backgroundColor: mismatch ? "#92400e" : "#14532d", paddingAll: "14px", contents: [{ type: "text", text: "ยืนยันสร้างใบขอซื้อร่างจากรายการสั่งของ", color: "#ffffff", weight: "bold", size: "md", wrap: true }] },
    body: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "14px", contents: lines.map((t, i) => ({ type: "text", text: t, size: i === 0 ? "md" : "sm", weight: i === 0 ? "bold" : "regular", color: "#1a1a2e", wrap: true })) },
    footer: { type: "box", layout: "horizontal", spacing: "sm", contents: [
      { type: "button", style: "secondary", action: { type: "postback", label: "ยกเลิก", data: dataOf("n", id, a.lineUserId, a.secret) } },
      { type: "button", style: "primary", color: "#15803d", action: { type: "postback", label: "สร้างใบขอซื้อร่าง", data: dataOf("y", id, a.lineUserId, a.secret) } }] }
  } } };
}

/** The confirm / cancel button. Returns the text to post, or null to stay silent. */
export function handlePrPostback(a: { data: string; groupId: string; lineUserId?: string; secret: string; nowSec?: number }): string | null {
  const p = a.data.split(":");
  if (p.length !== 6 || p[0] !== "owl_pr") return null;
  const [, kind, idStr, expStr, issuer, sig] = p;
  const good = sign(p.slice(0, 5).join(":"), a.secret);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  if (!a.lineUserId || a.lineUserId !== issuer) return null;
  if ((a.nowSec ?? Math.floor(Date.now() / 1000)) > Number(expStr)) return "ปุ่มยืนยันหมดอายุแล้วครับ (เกิน 5 นาที) ส่งรายการใหม่ได้เลย";
  const db = getDb();
  const row = db.prepare("SELECT * FROM owl_pr_drafts WHERE id = ? AND group_id = ?").get(Number(idStr), a.groupId) as { id: number; branch_id: number; payload: string; used_at: string | null } | undefined;
  if (!row) return null;
  if (kind === "n") { db.prepare("UPDATE owl_pr_drafts SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL").run(row.id); return "ยกเลิกแล้วครับ ไม่ได้สร้างใบขอซื้อ"; }
  if (kind !== "y") return null;
  // claim first so a double tap can never create twins
  if (db.prepare("UPDATE owl_pr_drafts SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL").run(row.id).changes === 0) return "รายการนี้ถูกดำเนินการไปแล้วครับ";
  const who = viewerForLine(a.lineUserId, row.branch_id);
  if (!who) { db.prepare("UPDATE owl_pr_drafts SET used_at = NULL WHERE id = ?").run(row.id); return "สิทธิ์คีย์ใบขอซื้อของท่านใช้ไม่ได้แล้วครับ"; }
  const d = JSON.parse(row.payload) as Draft;
  const made: string[] = [];
  try {
    db.transaction(() => {
      for (const v of d.vendors) {
        const id = createPr({ branchId: row.branch_id, category: materialCategoryName() as string, title: `สั่งของ ${d.date} · ${v.vendorName}`, reason: "สร้างจากรายการสั่งของในกลุ่มจัดซื้อผ่านนกฮูก",
          neededDate: d.date, vendorId: v.vendorId, items: v.items, memoSkipReason: memoSkipDefault() }, who.viewer);
        const no = (db.prepare("SELECT pr_no FROM purchase_requests WHERE id = ?").get(id) as { pr_no: string }).pr_no;
        made.push(`${no} ${v.vendorName}`);
        logPersonaAction(who.viewer.userId, "purchasing.pr.create.line_group", id);
      }
    })();
  } catch (e) {
    db.prepare("UPDATE owl_pr_drafts SET used_at = NULL WHERE id = ?").run(row.id);
    return e instanceof PurchasingError ? `สร้างไม่สำเร็จ: ${PURCHASING_ERROR_TH[e.code]}` : "สร้างไม่สำเร็จ ลองใหม่อีกครั้งครับ";
  }
  return `สร้างใบขอซื้อร่างแล้ว ${made.length} ใบครับ\n${made.map((m) => `• ${m}`).join("\n")}\nเปิดตรวจ/แก้ที่ระบบจัดซื้อ แล้วกดส่งอนุมัติ (ยังไม่ได้ส่ง)`;
}

// ── answers without the tag (owner 2026-12-07): ONLY the reply to a question the bot itself opened for that person, for 10 minutes ──

export const hasOpenAsk = (groupId: string, line: string | undefined): boolean =>
  !!line && !!getDb().prepare("SELECT 1 FROM owl_pr_asks WHERE group_id = ? AND issuer_line = ? AND created_at >= datetime('now', '-10 minutes')").get(groupId, line);

/** An untagged message from the person the bot is waiting for. Anything that does not match the open question is ignored (undefined = stay silent). */
export function handleUntaggedAnswer(a: { groupId: string; lineUserId?: string; text: string }): PurchasingReply | undefined {
  if (!a.lineUserId || a.text.length > 80) return undefined;
  const groupBranches = purchasingGroupBranches(a.groupId);
  if (groupBranches.length === 0) return undefined;
  const ask = getDb().prepare("SELECT branch_id FROM owl_pr_asks WHERE group_id = ? AND issuer_line = ? AND created_at >= datetime('now', '-10 minutes')").get(a.groupId, a.lineUserId) as { branch_id: number } | undefined;
  if (!ask) return undefined;
  return ask.branch_id === 0 ? answerBranchAsk(a, groupBranches, true) : answerVendorAsk(a, groupBranches.find((b) => b.id === ask.branch_id), true);
}
