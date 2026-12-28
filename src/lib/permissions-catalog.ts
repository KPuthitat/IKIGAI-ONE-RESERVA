// Permission catalog by POSITION (owner 2026-12-27) — pure data + pure rules (no DB), shared by the settings page and the server.
//
// A permission is one ACTION (not a whole module). It is one of three kinds:
//   flag  — a position has it or not
//   limit — a position has it up to a limit (baht, days…); beyond it someone higher must act
//   scope — a position has it for its own branch, or for every branch
// The six positions are the DOA ones (Supervisor … CEO). Who holds a position is set on the authority page and does not change here.
// Until a permission is "wired" into the feature it names, saving it has no effect on the system (the page says so) — each feature is switched over
// in its own release, with the default policy reproducing today's behaviour.
import { POSITIONS, type Position } from "./approval-rule";

export type PermKind = "flag" | "limit" | "scope";
export type PermScope = "own_branch" | "all";
export type PermDef = {
  key: string; group: string; labelTh: string; descTh: string; kind: PermKind;
  /** unit of the limit ("บาท", "วัน") */ unit?: string;
  /** a view permission on items that move through approval rounds: may be closed once a higher position has acted */ roundBoundCapable?: boolean;
  /** true once the feature really uses this policy; false = saved but not yet in force */ wired: boolean;
  /** where the permission is set today when it is not set on this page */ managedAt?: { href: string; labelTh: string };
};

export const PERMISSIONS: PermDef[] = [
  { key: "pr.approve", group: "จัดซื้อและบัญชี", labelTh: "อนุมัติใบขอซื้อ", descTh: "อนุมัติใบขอซื้อตามวงเงินและการอนุมัติร่วม", kind: "limit", unit: "บาท", wired: true,
    managedAt: { href: "/staff/inventa/purchasing/authority", labelTh: "ตั้งที่หน้า อำนาจอนุมัติใบขอซื้อ" } },
  { key: "pr.create", group: "จัดซื้อและบัญชี", labelTh: "เปิดใบขอซื้อและบันทึกข้อความ", descTh: "สร้างใบขอซื้อ และเขียนบันทึกข้อความขอซื้อ", kind: "scope", wired: false },
  { key: "po.issue", group: "จัดซื้อและบัญชี", labelTh: "ออกใบสั่งซื้อ", descTh: "ออกใบสั่งซื้อจากใบขอซื้อที่อนุมัติแล้ว", kind: "scope", wired: false },
  { key: "expenses.record", group: "จัดซื้อและบัญชี", labelTh: "บันทึกรายจ่ายและจ่ายเงิน", descTh: "ลงบัญชีรายจ่าย และบันทึกการจ่ายเงิน", kind: "scope", wired: false },
  { key: "leave.approve", group: "ลาและเวลาทำงาน", labelTh: "อนุมัติการลา", descTh: "อนุมัติคำขอลาของพนักงานในสาขาหรือแผนก ตามจำนวนวันที่ตั้งไว้", kind: "limit", unit: "วัน", roundBoundCapable: true, wired: false },
  { key: "ot.approve", group: "ลาและเวลาทำงาน", labelTh: "อนุมัติค่าล่วงเวลา (OT)", descTh: "อนุมัติคำขอทำงานล่วงเวลา ตามวงเงินค่าล่วงเวลาต่อรายการ", kind: "limit", unit: "บาท", roundBoundCapable: true, wired: false },
  { key: "ot.file_batch", group: "ลาและเวลาทำงาน", labelTh: "ยื่นคำขอ OT ให้ทั้งทีม", descTh: "ยื่นคำขอทำงานล่วงเวลาแทนพนักงานทั้งชุด", kind: "scope", wired: false },
  { key: "shift_request.approve", group: "ลาและเวลาทำงาน", labelTh: "อนุมัติคำขอเปลี่ยนเวลางาน", descTh: "อนุมัติขอเพิ่มกะ ขอสลับวันหยุด ขอเปลี่ยนกะในวัน", kind: "scope", roundBoundCapable: true, wired: false },
  { key: "roster.edit", group: "ตารางงานและพนักงาน", labelTh: "แก้ตารางงาน", descTh: "จัดและแก้ตารางงานของสาขา", kind: "scope", wired: false },
  { key: "roster.publish", group: "ตารางงานและพนักงาน", labelTh: "ประกาศตารางงาน", descTh: "ประกาศตารางงานรายเดือนให้พนักงานเห็น", kind: "scope", wired: false },
  { key: "employees.view", group: "ตารางงานและพนักงาน", labelTh: "ดูข้อมูลพนักงาน", descTh: "ดูประวัติและข้อมูลส่วนตัวของพนักงาน", kind: "scope", wired: false },
  { key: "employees.edit", group: "ตารางงานและพนักงาน", labelTh: "แก้ข้อมูลพนักงาน", descTh: "แก้ไขข้อมูลและตำแหน่งงานของพนักงาน", kind: "scope", wired: false },
  { key: "payroll.view", group: "เงินเดือนและรายงาน", labelTh: "ดูเงินเดือน", descTh: "ดูรอบเงินเดือนและรายการจ่าย (ข้อมูลอ่อนไหว ตั้งทีหลังสุด)", kind: "scope", roundBoundCapable: true, wired: false },
  { key: "reports.view", group: "เงินเดือนและรายงาน", labelTh: "ดูรายงานยอดขายและต้นทุน", descTh: "ดูรายงานยอดขาย ต้นทุน และตัวชี้วัดของสาขา", kind: "scope", wired: false },
  { key: "stock.count", group: "คลังสินค้า", labelTh: "นับและบันทึกสต็อก", descTh: "นับสต็อกและบันทึกของเสีย", kind: "scope", wired: false },
  { key: "stock.adjust", group: "คลังสินค้า", labelTh: "ปรับยอดสต็อก", descTh: "ปรับยอดสต็อกที่นับต่างจากระบบ", kind: "scope", wired: false }
];
export const permDef = (key: string): PermDef | undefined => PERMISSIONS.find((p) => p.key === key);
export const permGroups = (): string[] => [...new Set(PERMISSIONS.map((p) => p.group))];

/** What one position has for one permission. limit null = no limit. */
export type PosGrant = { allowed: boolean; limit: number | null; scope: PermScope; roundBound: boolean };
export type Override = { effect: "grant" | "deny"; limit: number | null; scope: PermScope; roundBound: boolean };
export type Decision = { allowed: boolean; limit: number | null; scope: PermScope; roundBound: boolean; via: string[] };
export type Held = { position: Position; /** held at the branch in question (or no branch asked) */ local: boolean };

export const NO: Decision = { allowed: false, limit: null, scope: "own_branch", roundBound: false, via: [] };

/**
 * The decision for one person: a super admin always may; an active "deny" exception beats everything; otherwise the grants of the positions held
 * (a position held at another branch counts only for a permission set to "all branches") plus "grant" exceptions are added up — the most generous
 * limit and scope win; the view is bound to its round only when EVERY grant that gives it is bound.
 */
export function resolve(isSuper: boolean, held: Held[], rows: Partial<Record<Position, PosGrant>>, overrides: Override[]): Decision {
  if (isSuper) return { allowed: true, limit: null, scope: "all", roundBound: false, via: ["super_admin"] };
  if (overrides.some((o) => o.effect === "deny")) return { ...NO, via: ["deny"] };
  const grants: Array<{ g: PosGrant; via: string }> = [];
  for (const h of held) { const r = rows[h.position]; if (r?.allowed && (h.local || r.scope === "all")) grants.push({ g: r, via: h.position }); }
  for (const o of overrides) if (o.effect === "grant") grants.push({ g: { allowed: true, limit: o.limit, scope: o.scope, roundBound: o.roundBound }, via: "grant" });
  if (!grants.length) return { ...NO };
  return {
    allowed: true,
    limit: grants.some((x) => x.g.limit == null) ? null : Math.max(...grants.map((x) => x.g.limit as number)),
    scope: grants.some((x) => x.g.scope === "all") ? "all" : "own_branch",
    roundBound: grants.every((x) => x.g.roundBound),
    via: [...new Set(grants.map((x) => x.via))]
  };
}

/** Within the limit? (a permission with no limit kind always is) */
export const withinLimit = (d: Decision, amount: number | null | undefined): boolean => d.allowed && (d.limit == null || amount == null || amount <= d.limit);

const RANK = (p: Position) => POSITIONS.indexOf(p);   // 0 = highest
/**
 * Round-bound view (owner 2026-12-27): a person whose view is bound to the round sees an item only until a HIGHER position has acted on it.
 * `viewer` = the positions the viewer holds; `acted` = the positions of the people who already acted on the item. Closed when anyone who acted ranks above
 * the viewer's own highest position.
 */
export function closedByHigher(viewer: Position[], acted: Position[]): boolean {
  if (!viewer.length || !acted.length) return false;
  const mine = Math.min(...viewer.map(RANK));
  return acted.some((a) => RANK(a) < mine);
}

export type PolicyInput = Partial<Record<Position, { allowed?: unknown; limit?: unknown; scope?: unknown; roundBound?: unknown }>>;
/** Clean what the page sends for one permission into rows (unknown positions dropped, limit only for a limit kind, round-bound only where the permission can). */
export function sanitizeRows(def: PermDef, raw: PolicyInput): Partial<Record<Position, PosGrant>> {
  const out: Partial<Record<Position, PosGrant>> = {};
  for (const p of POSITIONS) {
    const r = raw?.[p]; if (!r || r.allowed !== true) continue;
    const lim = def.kind === "limit" && r.limit != null && r.limit !== "" && Number.isFinite(Number(r.limit)) && Number(r.limit) >= 0 ? Math.round(Number(r.limit) * 100) / 100 : null;
    out[p] = { allowed: true, limit: lim, scope: def.kind === "scope" ? (r.scope === "all" ? "all" : "own_branch") : (p === "top" || p === "exec" ? "all" : "own_branch"), roundBound: !!def.roundBoundCapable && r.roundBound === true };
  }
  return out;
}
