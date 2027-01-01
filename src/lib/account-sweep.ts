import { getDb } from "./db";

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
