// Where does each notification go? (owner 2026-12-13)
//   line_destinations — every LINE group / person the system may message (groups are added by themselves when the bot is invited)
//   line_routes       — event → destinations, company-wide (branch 0) or for one branch
// A sender asks `routeFor(eventKey, branchId, legacy)`: a branch route wins, else the company-wide route, else the OLD per-feature setting
// (`legacy`) — so nothing breaks before a route has been set. To add a notification in the future: add it to EVENTS and call routeFor().
import { getDb } from "./db";

export type LineEvent = { key: string; label: string; module: string; hint: string };
export const EVENTS: LineEvent[] = [
  { key: "ot.request", label: "การ์ดขอทำงานล่วงเวลา", module: "PERSONA", hint: "หัวหน้างานแจ้งขอทำงานล่วงเวลา ผู้บริหารกดอนุมัติในการ์ด" },
  { key: "survey.new", label: "การ์ดแบบสำรวจพนักงาน", module: "PERSONA", hint: "นกฮูกส่งแบบสำรวจ (เช่น ไปงานเลี้ยงหรือไม่) พร้อมปุ่มตอบ และเตือนก่อนวันสุดท้าย ถ้าไม่ตั้ง จะส่งเข้ากลุ่มพนักงานของสาขา หรือกลุ่มพนักงานรวม" },
  { key: "pr.combined", label: "การ์ดใบขอซื้อรวม", module: "จัดซื้อ", hint: "กด \"ส่งเข้ากลุ่ม\" จากรายการใบขอซื้อ" },
  { key: "pr.approval.purchasing", label: "ใบขอซื้อรออนุมัติ (กลุ่มจัดซื้อ)", module: "จัดซื้อ", hint: "ทุกครั้งที่มีใบขอซื้อส่งอนุมัติ หรือรออนุมัติต่อ การ์ดบอกสาขาชัดเจน" },
  { key: "po.issued.purchasing", label: "ออกใบสั่งซื้อแล้ว (กลุ่มจัดซื้อ)", module: "จัดซื้อ", hint: "ทุกครั้งที่ออกใบสั่งซื้อ" },
  { key: "po.payment.accounting", label: "ใบสั่งซื้อจ่ายล่วงหน้ารอชำระ (ฝ่ายบัญชี)", module: "จัดซื้อ", hint: "ทันทีที่ออกใบสั่งซื้อแบบชำระล่วงหน้า และเตือนทุกเช้าจนกว่าจะบันทึกว่าชำระแล้ว" },
  { key: "bill.due.soon", label: "บิลใกล้ครบกำหนดชำระ (ฝ่ายบัญชี)", module: "ACCOUNTA", hint: "เตือนล่วงหน้า 3 วันก่อนครบกำหนด สำหรับบิลเครดิตที่ระบุวันครบกำหนด" },
  { key: "po.issued.hod", label: "ออกใบสั่งซื้อแล้ว (กลุ่มหัวหน้าแผนก)", module: "จัดซื้อ", hint: "ทุกครั้งที่ออกใบสั่งซื้อ" }
];
export const eventByKey = (k: string): LineEvent | undefined => EVENTS.find((e) => e.key === k);

export type Destination = { id: number; kind: "group" | "user"; lineId: string; name: string; botIn: boolean; userId: number | null };
type DestRow = { id: number; kind: "group" | "user"; line_id: string; name: string; bot_in: number; user_id: number | null };
const toDest = (r: DestRow): Destination => ({ id: r.id, kind: r.kind, lineId: r.line_id, name: r.name, botIn: r.bot_in === 1, userId: r.user_id });

export function listDestinations(): Destination[] {
  return (getDb().prepare("SELECT * FROM line_destinations ORDER BY kind, name COLLATE NOCASE, id").all() as DestRow[]).map(toDest);
}

/** A group the bot was invited to is registered at once (name filled in when LINE tells it); a group the bot left is marked so. */
export function noteGroupJoined(groupId: string, name?: string | null): void {
  const db = getDb();
  const nowIso = new Date().toISOString();
  db.prepare(`INSERT INTO line_destinations (kind, line_id, name, bot_in, last_seen_at) VALUES ('group', ?, ?, 1, ?)
    ON CONFLICT(line_id) DO UPDATE SET bot_in = 1, last_seen_at = excluded.last_seen_at, name = CASE WHEN line_destinations.name = '' THEN excluded.name ELSE line_destinations.name END`)
    .run(groupId, (name ?? "").trim(), nowIso);
}
export function noteGroupLeft(groupId: string): void {
  getDb().prepare("UPDATE line_destinations SET bot_in = 0, last_seen_at = ? WHERE line_id = ?").run(new Date().toISOString(), groupId);
}

const idsOf = (eventKey: string, branchId: number): string[] =>
  (getDb().prepare(`SELECT d.line_id AS id FROM line_routes r JOIN line_destinations d ON d.id = r.destination_id WHERE r.event_key = ? AND r.branch_id = ? ORDER BY d.id`).all(eventKey, branchId) as Array<{ id: string }>).map((r) => r.id);

/** Where this notification goes: the branch's route, else the company-wide route, else the old setting passed as `legacy`. De-duplicated. */
export function routeFor(eventKey: string, branchId: number | null, legacy: () => Array<string | null | undefined> = () => []): { ids: string[]; source: "branch" | "company" | "legacy" } {
  const clean = (xs: Array<string | null | undefined>) => [...new Set(xs.map((x) => (x ?? "").trim()).filter(Boolean))];
  if (branchId != null) { const b = idsOf(eventKey, branchId); if (b.length) return { ids: b, source: "branch" }; }
  const c = idsOf(eventKey, 0);
  if (c.length) return { ids: c, source: "company" };
  return { ids: clean(legacy()), source: "legacy" };
}

/** Replace the destinations of one event (branch 0 = company-wide). An empty list removes the route (the old setting is used again). */
export function setRoute(eventKey: string, branchId: number, destinationIds: number[]): void {
  const db = getDb();
  db.transaction(() => {
    db.prepare("DELETE FROM line_routes WHERE event_key = ? AND branch_id = ?").run(eventKey, branchId);
    for (const id of new Set(destinationIds)) db.prepare("INSERT OR IGNORE INTO line_routes (event_key, branch_id, destination_id) SELECT ?, ?, id FROM line_destinations WHERE id = ?").run(eventKey, branchId, id);
  })();
}

export function allRoutes(): Array<{ eventKey: string; branchId: number; destinationIds: number[] }> {
  const rows = getDb().prepare("SELECT event_key, branch_id, destination_id FROM line_routes ORDER BY event_key, branch_id").all() as Array<{ event_key: string; branch_id: number; destination_id: number }>;
  const m = new Map<string, { eventKey: string; branchId: number; destinationIds: number[] }>();
  for (const r of rows) { const k = `${r.event_key}|${r.branch_id}`; const e = m.get(k) ?? { eventKey: r.event_key, branchId: r.branch_id, destinationIds: [] }; e.destinationIds.push(r.destination_id); m.set(k, e); }
  return [...m.values()];
}

/** The group's name from LINE (needs the bot to be in it). Best effort — null when it cannot be read. */
export async function fetchGroupName(channelToken: string, groupId: string): Promise<string | null> {
  if (process.env.NODE_ENV !== "production" && process.env.LINE_DEV_SEND !== "1") return null;
  try {
    const r = await fetch(`https://api.line.me/v2/bot/group/${encodeURIComponent(groupId)}/summary`, { headers: { Authorization: `Bearer ${channelToken}` } });
    if (!r.ok) return null;
    const j = (await r.json()) as { groupName?: string };
    return j.groupName?.trim() || null;
  } catch { return null; }
}
