import { getDb } from "./db";
import { issueStandaloneRef, refByCode, voidRef } from "./transfer-refs";

// Daily sweep of the collection account (owner 2027-01-02). The KBank account receives each day's sales and also carries the petty-cash float (10,000):
// every day the balance is brought back to the floor — the excess is swept to the main account, a shortfall is refilled from it — but only when the gap is
// more than the tolerance (500), so tiny transfers are not needed. The balance is the one on the latest imported statement line; the moves between the
// two accounts are money moving inside the company (matched on both statements by the reconciliation), never income or expense.

export class SweepError extends Error { constructor(public code: "bad_role" | "bad_amount" | "bad_account" | "same_account", message: string) { super(message); } }
const round2 = (n: number) => Math.round(n * 100) / 100;
export const bkkToday = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.max(0, Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000));

export type Role = "collection" | "main" | "loan";
export type SweepRule = { accountId: number; role: Role; floor: number; tolerance: number; targetAccountId: number | null };
export function listRules(): SweepRule[] {
  return (getDb().prepare("SELECT account_id, role, floor_amount, tolerance, target_account_id FROM account_sweep_rules").all() as Array<{ account_id: number; role: Role; floor_amount: number; tolerance: number; target_account_id: number | null }>)
    .map((r) => ({ accountId: r.account_id, role: r.role, floor: r.floor_amount, tolerance: r.tolerance, targetAccountId: r.target_account_id }));
}
export function saveRule(r: SweepRule & { clear?: boolean }, userId: number): void {
  const db = getDb();
  if (!db.prepare("SELECT 1 FROM accounta_cash_accounts WHERE id = ? AND type = 'bank' AND active = 1").get(r.accountId)) throw new SweepError("bad_account", "เลือกบัญชีธนาคารไม่ถูกต้อง");
  if (r.clear) { db.prepare("DELETE FROM account_sweep_rules WHERE account_id = ?").run(r.accountId); return; }
  if (!["collection", "main", "loan"].includes(r.role)) throw new SweepError("bad_role", "บทบาทบัญชีไม่ถูกต้อง");
  if (!(r.floor >= 0 && r.floor <= 100_000_000) || !(r.tolerance >= 0 && r.tolerance <= 10_000_000)) throw new SweepError("bad_amount", "จำนวนเงินไม่ถูกต้อง");
  if (r.role === "collection") {
    if (r.targetAccountId == null || !db.prepare("SELECT 1 FROM accounta_cash_accounts WHERE id = ? AND type = 'bank' AND active = 1").get(r.targetAccountId)) throw new SweepError("bad_account", "เลือกบัญชีปลายทางของการตัดยอด");
    if (r.targetAccountId === r.accountId) throw new SweepError("same_account", "บัญชีปลายทางต้องไม่ใช่บัญชีเดียวกัน");
  }
  db.prepare(`INSERT INTO account_sweep_rules (account_id, role, floor_amount, tolerance, target_account_id, updated_by) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id) DO UPDATE SET role = excluded.role, floor_amount = excluded.floor_amount, tolerance = excluded.tolerance, target_account_id = excluded.target_account_id, updated_by = excluded.updated_by, updated_at = datetime('now')`)
    .run(r.accountId, r.role, round2(r.floor), round2(r.tolerance), r.role === "collection" ? r.targetAccountId : null, userId);
}

export type Unexplained = { id: number; date: string; description: string; amount: number };
export type SweepPosition = {
  rule: SweepRule; accountName: string; targetName: string | null;
  balance: number | null; asOf: string | null; staleDays: number | null;
  action: "ok" | "sweep" | "refill" | "no_data"; amount: number;      // amount to move (0 when ok)
  daysOver: number;                                                     // consecutive latest days the closing balance was above floor + tolerance
  unexplained: Unexplained[];                                           // money-out lines of the last 31 days with no match / explanation
  warnings: string[];
};

/** The position of one collection account today: what to sweep or refill, how stale the statement is, and money-out lines nobody has explained. */
export function position(accountId: number, today = bkkToday()): SweepPosition | null {
  const db = getDb();
  const rule = listRules().find((r) => r.accountId === accountId && r.role === "collection");
  if (!rule) return null;
  const name = (id: number | null) => id == null ? null : (db.prepare("SELECT name FROM accounta_cash_accounts WHERE id = ?").get(id) as { name: string } | undefined)?.name ?? null;
  const last = db.prepare("SELECT tx_date, balance FROM bank_lines WHERE account_id = ? AND balance IS NOT NULL ORDER BY tx_date DESC, id DESC LIMIT 1").get(accountId) as { tx_date: string; balance: number } | undefined;
  const warnings: string[] = [];
  const unexplained = (db.prepare("SELECT id, tx_date, description, debit FROM bank_lines WHERE account_id = ? AND status = 'unmatched' AND debit > 0 AND tx_date >= date(?, '-31 days') ORDER BY tx_date DESC, id DESC LIMIT 20")
    .all(accountId, today) as Array<{ id: number; tx_date: string; description: string; debit: number }>).map((x) => ({ id: x.id, date: x.tx_date, description: x.description, amount: x.debit }));
  if (!last) return { rule, accountName: name(accountId) ?? "", targetName: name(rule.targetAccountId), balance: null, asOf: null, staleDays: null, action: "no_data", amount: 0, daysOver: 0, unexplained, warnings: ["ยังไม่มีสเตทเมนต์ของบัญชีนี้ นำเข้าสเตทเมนต์ก่อน"] };
  const balance = round2(last.balance);
  const staleDays = daysBetween(last.tx_date, today);
  const diff = round2(balance - rule.floor);
  let action: SweepPosition["action"] = "ok", amount = 0;
  if (diff > rule.tolerance) { action = "sweep"; amount = diff; }
  else if (-diff > rule.tolerance) { action = "refill"; amount = round2(-diff); }
  // consecutive latest days (by closing balance of each day) above floor + tolerance
  const days = db.prepare(`SELECT d, balance FROM (SELECT tx_date AS d, balance, ROW_NUMBER() OVER (PARTITION BY tx_date ORDER BY id DESC) AS rn FROM bank_lines WHERE account_id = ? AND balance IS NOT NULL) WHERE rn = 1 ORDER BY d DESC LIMIT 14`).all(accountId) as Array<{ d: string; balance: number }>;
  let daysOver = 0;
  for (const x of days) { if (x.balance - rule.floor > rule.tolerance) daysOver++; else break; }
  if (staleDays >= 2) warnings.push(`สเตทเมนต์ล่าสุดเป็นของวันที่ ${last.tx_date} (${staleDays} วันก่อน) ยอดด้านล่างอาจไม่ตรงปัจจุบัน`);
  if (action === "refill") warnings.push(`ยอดต่ำกว่าเงินสดย่อยที่ตั้งไว้ ฿${amount.toLocaleString("th-TH")} เงินสดย่อยอาจไม่พอจ่าย`);
  if (daysOver >= 2) warnings.push(`ยอดค้างเกินเกณฑ์มา ${daysOver} วันติดต่อกัน ยังไม่ได้ตัดยอด`);
  if (unexplained.length > 0) warnings.push(`มีรายการเงินออก ${unexplained.length} รายการที่ยังไม่มีคำอธิบาย (ไม่ได้จับคู่กับรายจ่ายหรือการโอนไปบัญชีบริษัท)`);
  return { rule, accountName: name(accountId) ?? "", targetName: name(rule.targetAccountId), balance, asOf: last.tx_date, staleDays, action, amount, daysOver, unexplained, warnings };
}
export function allPositions(today = bkkToday()): SweepPosition[] {
  return listRules().filter((r) => r.role === "collection").map((r) => position(r.accountId, today)).filter((x): x is SweepPosition => x != null);
}

// ── transfer codes for the sweep ─────────────────────────────────────────────────
export type SweepTransfer = { id: number; code: string; fromName: string; toName: string; amount: number; status: "issued" | "done" | "void"; issuedAt: string; matchedOut: boolean; matchedIn: boolean };
const SW_SEL = `SELECT s.id, s.amount, s.status, s.issued_at, s.out_line_id, s.in_line_id, r.code, fa.name AS fname, ta.name AS tname FROM sweep_transfers s
  JOIN transfer_refs r ON r.id = s.ref_id JOIN accounta_cash_accounts fa ON fa.id = s.from_account_id JOIN accounta_cash_accounts ta ON ta.id = s.to_account_id`;
type SwRow = { id: number; amount: number; status: SweepTransfer["status"]; issued_at: string; out_line_id: number | null; in_line_id: number | null; code: string; fname: string; tname: string };
export function listSweepTransfers(limit = 15): SweepTransfer[] {
  return (getDb().prepare(`${SW_SEL} ORDER BY s.id DESC LIMIT ?`).all(limit) as SwRow[]).map((r) => ({ id: r.id, code: r.code, fromName: r.fname, toName: r.tname, amount: r.amount, status: r.status, issuedAt: r.issued_at, matchedOut: r.out_line_id != null, matchedIn: r.in_line_id != null }));
}
/** Issues the code for the transfer the position suggests (or a chosen amount in that direction): sweep = collection → target, refill = target → collection. */
export function issueSweepCode(accountId: number, direction: "sweep" | "refill", amount: number, branchId: number, userId: number): string {
  const rule = listRules().find((r) => r.accountId === accountId && r.role === "collection");
  if (!rule || rule.targetAccountId == null) throw new SweepError("bad_account", "บัญชีนี้ยังไม่ได้ตั้งเป็นบัญชีรับเงินขายรายวัน");
  const amt = round2(amount);
  if (!(amt > 0) || !Number.isFinite(amt)) throw new SweepError("bad_amount", "จำนวนเงินไม่ถูกต้อง");
  const [from, to] = direction === "sweep" ? [accountId, rule.targetAccountId] : [rule.targetAccountId, accountId];
  const db = getDb();
  const name = (id: number) => (db.prepare("SELECT name FROM accounta_cash_accounts WHERE id = ?").get(id) as { name: string }).name;
  return db.transaction(() => {
    const ref = issueStandaloneRef({ prefix: "SW", branchId, payee: `${name(from)} → ${name(to)}`, amount: amt, note: "ตัดยอดระหว่างบัญชีบริษัท", userId });
    db.prepare("INSERT INTO sweep_transfers (from_account_id, to_account_id, amount, ref_id, issued_by) VALUES (?, ?, ?, ?, ?)").run(from, to, amt, ref.id, userId);
    return ref.code;
  })();
}
export function voidSweepCode(id: number, userId: number): void {
  const db = getDb();
  const s = db.prepare("SELECT ref_id, status FROM sweep_transfers WHERE id = ?").get(id) as { ref_id: number; status: string } | undefined;
  if (!s || s.status !== "issued") throw new SweepError("bad_account", "ยกเลิกได้เฉพาะรหัสที่ยังไม่ถูกใช้");
  db.transaction(() => { voidRef(s.ref_id, "ยกเลิกรหัสตัดยอด", userId); db.prepare("UPDATE sweep_transfers SET status = 'void' WHERE id = ?").run(id); })();
}

const same = (a: number, b: number) => Math.abs(a - b) < 0.005;
const dayDiff = (a: string, b: string) => Math.abs(Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000));
const periodClosed = (accountId: number, period: string) => !!getDb().prepare("SELECT 1 FROM bank_recon_periods WHERE account_id = ? AND period = ? AND status = 'closed'").get(accountId, period);
type Line = { id: number; account_id: number; period: string; tx_date: string; debit: number; credit: number };
function explain(lineId: number, reason: string, actorId: number) {
  getDb().prepare("UPDATE bank_lines SET status = 'ignored', match_kind = 'explained', match_ref = NULL, reason = ?, auto = 1, matched_by = ?, matched_at = datetime('now') WHERE id = ?").run(reason, actorId, lineId);
}
/** Statement import: a money-out line of the sending account whose memo carries an SW code for that amount. Also pairs the receiving side when it is already imported. */
export function matchSweepOut(l: Line, code: string, actorId: number): boolean {
  const db = getDb();
  if (!(l.debit > 0) || periodClosed(l.account_id, l.period)) return false;
  const ref = refByCode(code);
  if (!ref || ref.prefix !== "SW" || ref.status !== "issued" || !same(ref.amount, l.debit)) return false;
  const s = db.prepare("SELECT id, from_account_id, to_account_id FROM sweep_transfers WHERE ref_id = ? AND status = 'issued'").get(ref.id) as { id: number; from_account_id: number; to_account_id: number } | undefined;
  if (!s || s.from_account_id !== l.account_id) return false;
  db.transaction(() => {
    explain(l.id, `ตัดยอดระหว่างบัญชี ${code}`, actorId);
    db.prepare("UPDATE sweep_transfers SET out_line_id = ?, status = 'done' WHERE id = ?").run(l.id, s.id);
    db.prepare("UPDATE transfer_refs SET status = 'cleared', bank_line_id = ? WHERE id = ?").run(l.id, ref.id);
  })();
  matchSweepInFor(s.id, actorId);
  return true;
}
function matchSweepInFor(sweepId: number, actorId: number): boolean {
  const db = getDb();
  const s = db.prepare("SELECT s.id, s.to_account_id, s.amount, s.in_line_id, o.tx_date AS out_date, r.code FROM sweep_transfers s JOIN transfer_refs r ON r.id = s.ref_id LEFT JOIN bank_lines o ON o.id = s.out_line_id WHERE s.id = ?").get(sweepId) as
    { id: number; to_account_id: number; amount: number; in_line_id: number | null; out_date: string | null; code: string } | undefined;
  if (!s || s.in_line_id != null || !s.out_date) return false;
  const c = (db.prepare("SELECT id, account_id, period, tx_date, credit, debit FROM bank_lines WHERE account_id = ? AND status = 'unmatched' AND credit > 0").all(s.to_account_id) as Line[])
    .filter((x) => same(x.credit, s.amount) && dayDiff(x.tx_date, s.out_date!) <= 3 && !periodClosed(x.account_id, x.period));
  if (c.length !== 1) return false;
  explain(c[0].id, `รับตัดยอดระหว่างบัญชี ${s.code}`, actorId);
  db.prepare("UPDATE sweep_transfers SET in_line_id = ? WHERE id = ?").run(c[0].id, s.id);
  return true;
}
/** Statement import: a money-in line on the receiving account that belongs to a sweep whose money-out side is already matched. */
export function matchSweepIn(l: Line, actorId: number): boolean {
  if (!(l.credit > 0) || periodClosed(l.account_id, l.period)) return false;
  const c = (getDb().prepare("SELECT s.id FROM sweep_transfers s JOIN bank_lines o ON o.id = s.out_line_id WHERE s.status = 'done' AND s.in_line_id IS NULL AND s.to_account_id = ? AND s.amount = ?").all(l.account_id, l.credit) as Array<{ id: number }>)
    .filter((x) => { const o = getDb().prepare("SELECT o.tx_date FROM sweep_transfers s JOIN bank_lines o ON o.id = s.out_line_id WHERE s.id = ?").get(x.id) as { tx_date: string }; return dayDiff(o.tx_date, l.tx_date) <= 3; });
  if (c.length !== 1) return false;
  return matchSweepInFor(c[0].id, actorId);
}
/** Unmatching a line on either side of a sweep puts the transfer back to "issued". */
export function unlinkSweepLine(lineId: number): void {
  const db = getDb();
  const o = db.prepare("SELECT id, ref_id FROM sweep_transfers WHERE out_line_id = ?").get(lineId) as { id: number; ref_id: number } | undefined;
  if (o) {
    db.prepare("UPDATE sweep_transfers SET out_line_id = NULL, status = 'issued' WHERE id = ?").run(o.id);
    db.prepare("UPDATE transfer_refs SET status = 'issued', bank_line_id = NULL WHERE id = ? AND status = 'cleared'").run(o.ref_id);
  }
  db.prepare("UPDATE sweep_transfers SET in_line_id = NULL WHERE in_line_id = ?").run(lineId);
}
