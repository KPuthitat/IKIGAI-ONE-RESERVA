import { getDb } from "./db";

// Drawer cash → bank (owner 2027-01-01). The drawer is no longer spent from, so cash sales pile up in it until a deposit.
//   • Cash flow is kept apart from income/expense: cash sales are INCOME on the day of sale (ACCOUNTA income, channel เงินสด); the deposit is only a
//     MOVEMENT of money from the drawer to a bank account (cash_movements) and never changes profit/loss.
//   • Two steps: staff DECLARE the deposit (amount, slip reference, the day the cash sales are covered up to); a manager (another person) CONFIRMS it.
//   • Checks: the declared amount against the cash sales it covers; the drawer limit (amount / days) per branch; the confirmed deposit is matched
//     to a money-in line of the bank statement (same amount, within 3 days, the only candidate).

export class DepositError extends Error {
  constructor(public code: "not_enabled" | "bad_date" | "bad_amount" | "nothing_to_deposit" | "slip_required" | "diff_reason_required" | "bad_account" | "not_found" | "bad_status" | "same_person" | "forbidden" | "reason_required", message: string) { super(message); }
}
const round2 = (n: number) => Math.round(n * 100) / 100;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const realDay = (d: string) => ISO.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
export const bkkToday = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.max(0, Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000));

export type DrawerSettings = { branchId: number; enabled: boolean; trackingStart: string | null; maxAmount: number; maxDays: number; bankAccountId: number | null };
export function getSettings(branchId: number): DrawerSettings {
  const r = getDb().prepare("SELECT * FROM cash_drawer_settings WHERE branch_id = ?").get(branchId) as { enabled: number; tracking_start: string | null; max_amount: number; max_days: number; bank_account_id: number | null } | undefined;
  return { branchId, enabled: r?.enabled === 1, trackingStart: r?.tracking_start ?? null, maxAmount: r?.max_amount ?? 0, maxDays: r?.max_days ?? 0, bankAccountId: r?.bank_account_id ?? null };
}
export function saveSettings(branchId: number, s: { enabled: boolean; maxAmount: number; maxDays: number; bankAccountId: number | null; trackingStart?: string | null }, userId: number): void {
  const db = getDb();
  if (!(s.maxAmount >= 0 && s.maxAmount <= 100_000_000) || !Number.isInteger(s.maxDays) || s.maxDays < 0 || s.maxDays > 365) throw new DepositError("bad_amount", "วงเงินหรือจำนวนวันไม่ถูกต้อง");
  if (s.bankAccountId != null && !db.prepare("SELECT 1 FROM accounta_cash_accounts WHERE id = ? AND active = 1 AND type = 'bank'").get(s.bankAccountId)) throw new DepositError("bad_account", "เลือกบัญชีธนาคารไม่ถูกต้อง");
  const cur = getSettings(branchId);
  const start = s.trackingStart && realDay(s.trackingStart) ? s.trackingStart : (cur.trackingStart ?? bkkToday());
  db.prepare(`INSERT INTO cash_drawer_settings (branch_id, enabled, tracking_start, max_amount, max_days, bank_account_id, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(branch_id) DO UPDATE SET enabled = excluded.enabled, tracking_start = excluded.tracking_start, max_amount = excluded.max_amount, max_days = excluded.max_days, bank_account_id = excluded.bank_account_id, updated_by = excluded.updated_by, updated_at = datetime('now')`)
    .run(branchId, s.enabled ? 1 : 0, start, round2(s.maxAmount), s.maxDays, s.bankAccountId, userId);
}

/** The branch's cash-sales channel names: active, not on credit, named เงินสด. */
function cashChannels(branchId: number): string[] {
  return (getDb().prepare("SELECT name FROM accounta_income_channels WHERE branch_id = ? AND active = 1 AND is_credit = 0 AND name LIKE '%เงินสด%'").all(branchId) as Array<{ name: string }>).map((r) => r.name);
}
/** Cash sales per day in (after, through], from the tracking start on. */
function cashSalesByDay(branchId: number, after: string, through: string): Array<{ day: string; amount: number }> {
  const ch = cashChannels(branchId); if (!ch.length) return [];
  return (getDb().prepare(`SELECT income_date AS day, ROUND(SUM(amount), 2) AS amount FROM accounta_income WHERE branch_id = ? AND income_date > ? AND income_date <= ? AND channel IN (${ch.map(() => "?").join(",")})
      GROUP BY income_date HAVING SUM(amount) > 0 ORDER BY income_date`).all(branchId, after, through, ...ch) as Array<{ day: string; amount: number }>);
}
/** The day the last live (declared or confirmed) deposit covered, or the day before tracking started. */
function lastCovered(branchId: number, start: string): string {
  const r = getDb().prepare("SELECT MAX(covers_through) AS d FROM cash_deposits WHERE branch_id = ? AND status IN ('declared','confirmed')").get(branchId) as { d: string | null };
  const before = new Date(Date.parse(`${start}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return r.d && r.d > before ? r.d : before;
}

export type DrawerPosition = {
  settings: DrawerSettings; undeposited: number; oldestDay: string | null; daysHeld: number; latestSalesDay: string | null; coveredThrough: string | null;
  inFlight: number; warnings: string[];
};
/** Cash sales not yet covered by a deposit, how old the oldest is, and the limit warnings. */
export function position(branchId: number, today = bkkToday()): DrawerPosition {
  const settings = getSettings(branchId);
  if (!settings.enabled || !settings.trackingStart) return { settings, undeposited: 0, oldestDay: null, daysHeld: 0, latestSalesDay: null, coveredThrough: null, inFlight: 0, warnings: [] };
  const cov = lastCovered(branchId, settings.trackingStart);
  const rows = cashSalesByDay(branchId, cov, today);
  const undeposited = round2(rows.reduce((s, r) => s + r.amount, 0));
  const oldestDay = rows[0]?.day ?? null, latest = rows.length ? rows[rows.length - 1].day : null;
  const daysHeld = oldestDay ? daysBetween(oldestDay, today) : 0;
  const warnings: string[] = [];
  if (settings.maxAmount > 0 && undeposited > settings.maxAmount) warnings.push(`เงินสดสะสมในลิ้นชัก ฿${undeposited.toLocaleString("th-TH")} เกินวงเงิน ฿${settings.maxAmount.toLocaleString("th-TH")}`);
  if (settings.maxDays > 0 && oldestDay && daysHeld > settings.maxDays) warnings.push(`ยังไม่ได้นำฝากเงินสดตั้งแต่ ${oldestDay} (${daysHeld} วัน เกินกำหนด ${settings.maxDays} วัน)`);
  const inFlight = (getDb().prepare("SELECT COALESCE(SUM(declared_amount), 0) AS s FROM cash_deposits WHERE branch_id = ? AND status = 'declared'").get(branchId) as { s: number }).s;
  return { settings, undeposited, oldestDay, daysHeld, latestSalesDay: latest, coveredThrough: cov >= settings.trackingStart ? cov : null, inFlight: round2(inFlight), warnings };
}

export type Deposit = {
  id: number; branchId: number; coversThrough: string; expected: number; declared: number; declaredByName: string; declaredAt: string; slipRef: string; note: string; diffReason: string;
  bankAccountId: number | null; bankAccountName: string | null; status: "declared" | "confirmed" | "rejected" | "cancelled"; confirmedByName: string | null; confirmedAt: string | null;
  confirmedAmount: number | null; depositDate: string | null; confirmNote: string; rejectReason: string; bankLineId: number | null;
};
const SEL = `SELECT d.*, u.display_name AS by_name, cu.display_name AS conf_name, a.name AS acct FROM cash_deposits d JOIN users u ON u.id = d.declared_by LEFT JOIN users cu ON cu.id = d.confirmed_by LEFT JOIN accounta_cash_accounts a ON a.id = d.bank_account_id`;
type Row = { id: number; branch_id: number; covers_through: string; expected_amount: number; declared_amount: number; by_name: string; declared_at: string; slip_ref: string; note: string; diff_reason: string; bank_account_id: number | null; acct: string | null; status: Deposit["status"]; conf_name: string | null; confirmed_at: string | null; confirmed_amount: number | null; deposit_date: string | null; confirm_note: string; reject_reason: string; bank_line_id: number | null };
const toDep = (r: Row): Deposit => ({ id: r.id, branchId: r.branch_id, coversThrough: r.covers_through, expected: r.expected_amount, declared: r.declared_amount, declaredByName: r.by_name, declaredAt: r.declared_at, slipRef: r.slip_ref, note: r.note, diffReason: r.diff_reason, bankAccountId: r.bank_account_id, bankAccountName: r.acct, status: r.status, confirmedByName: r.conf_name, confirmedAt: r.confirmed_at, confirmedAmount: r.confirmed_amount, depositDate: r.deposit_date, confirmNote: r.confirm_note, rejectReason: r.reject_reason, bankLineId: r.bank_line_id });
export function listDeposits(branchId: number, limit = 60): Deposit[] { return (getDb().prepare(`${SEL} WHERE d.branch_id = ? ORDER BY d.id DESC LIMIT ?`).all(branchId, limit) as Row[]).map(toDep); }
export function getDeposit(id: number): Deposit | null { const r = getDb().prepare(`${SEL} WHERE d.id = ?`).get(id) as Row | undefined; return r ? toDep(r) : null; }

/** Staff declare a deposit: the cash sales up to `coversThrough` not yet covered by an earlier deposit. Needs the slip reference; a difference from the sales needs a reason. */
export function declareDeposit(branchId: number, a: { coversThrough: string; amount: number; slipRef: string; note?: string; diffReason?: string; bankAccountId?: number | null }, userId: number): number {
  const db = getDb();
  const st = getSettings(branchId);
  if (!st.enabled || !st.trackingStart) throw new DepositError("not_enabled", "สาขานี้ยังไม่ได้เปิดระบบนำฝากเงินสด");
  const today = bkkToday();
  if (!realDay(a.coversThrough) || a.coversThrough > today || a.coversThrough < st.trackingStart) throw new DepositError("bad_date", "วันที่ที่ครอบคลุมไม่ถูกต้อง");
  const amount = round2(Number(a.amount));
  if (!(amount > 0) || !Number.isFinite(amount) || amount > 100_000_000) throw new DepositError("bad_amount", "ยอดนำฝากไม่ถูกต้อง");
  const slip = (a.slipRef ?? "").trim().slice(0, 60);
  if (slip.length < 3) throw new DepositError("slip_required", "ใส่เลขที่อ้างอิงบนใบนำฝาก (สลิป) ก่อน");
  const cov = lastCovered(branchId, st.trackingStart);
  if (a.coversThrough <= cov) throw new DepositError("bad_date", `วันที่ครอบคลุมต้องหลัง ${cov} (ช่วงก่อนหน้านั้นมีการแจ้งนำฝากแล้ว)`);
  const expected = round2(cashSalesByDay(branchId, cov, a.coversThrough).reduce((s, r) => s + r.amount, 0));
  const reason = (a.diffReason ?? "").trim().slice(0, 300);
  if (Math.abs(amount - expected) > 0.5 && reason.length < 5) throw new DepositError("diff_reason_required", `ยอดที่ฝาก ฿${amount.toLocaleString("th-TH")} ไม่ตรงกับยอดขายเงินสดที่ครอบคลุม ฿${expected.toLocaleString("th-TH")} — ต้องเขียนเหตุผล`);
  const bank = a.bankAccountId ?? st.bankAccountId;
  if (bank != null && !db.prepare("SELECT 1 FROM accounta_cash_accounts WHERE id = ? AND active = 1 AND type = 'bank'").get(bank)) throw new DepositError("bad_account", "เลือกบัญชีธนาคารไม่ถูกต้อง");
  return Number(db.prepare(`INSERT INTO cash_deposits (branch_id, covers_through, expected_amount, declared_amount, declared_by, slip_ref, note, diff_reason, bank_account_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(branchId, a.coversThrough, expected, amount, userId, slip, (a.note ?? "").trim().slice(0, 300), Math.abs(amount - expected) > 0.5 ? reason : "", bank).lastInsertRowid);
}

/** The person who declared may take it back while it is not confirmed. */
export function cancelDeposit(id: number, userId: number): void {
  const d = getDeposit(id);
  if (!d) throw new DepositError("not_found", "ไม่พบรายการนำฝาก");
  if (d.status !== "declared") throw new DepositError("bad_status", "รายการนี้ดำเนินการไปแล้ว");
  const by = (getDb().prepare("SELECT declared_by AS u FROM cash_deposits WHERE id = ?").get(id) as { u: number }).u;
  if (by !== userId) throw new DepositError("forbidden", "ยกเลิกได้เฉพาะผู้แจ้ง");
  getDb().prepare("UPDATE cash_deposits SET status = 'cancelled' WHERE id = ?").run(id);
}

/** A manager (not the person who declared, unless the system owner) confirms after seeing the slip: the deposit becomes a cash movement drawer → bank. */
export function confirmDeposit(id: number, a: { depositDate: string; amount?: number; note?: string; bankAccountId?: number | null }, userId: number, isOwner = false): { movementId: number; matchedLineId: number | null } {
  const db = getDb();
  const d = getDeposit(id);
  if (!d) throw new DepositError("not_found", "ไม่พบรายการนำฝาก");
  if (d.status !== "declared") throw new DepositError("bad_status", "รายการนี้ดำเนินการไปแล้ว");
  const by = (db.prepare("SELECT declared_by AS u FROM cash_deposits WHERE id = ?").get(id) as { u: number }).u;
  if (by === userId && !isOwner) throw new DepositError("same_person", "ผู้แจ้งนำฝากยืนยันรายการของตัวเองไม่ได้ ต้องให้ผู้อื่นยืนยัน");
  if (!realDay(a.depositDate) || a.depositDate > bkkToday() || a.depositDate < d.coversThrough) throw new DepositError("bad_date", "วันที่นำฝากไม่ถูกต้อง (ต้องไม่ก่อนวันที่ครอบคลุม และไม่เกินวันนี้)");
  const amount = round2(a.amount ?? d.declared);
  if (!(amount > 0)) throw new DepositError("bad_amount", "ยอดไม่ถูกต้อง");
  const note = (a.note ?? "").trim().slice(0, 300);
  if (Math.abs(amount - d.declared) > 0.004 && note.length < 5) throw new DepositError("reason_required", "ยอดตามสลิปต่างจากที่แจ้ง ต้องเขียนเหตุผล");
  const bank = a.bankAccountId ?? d.bankAccountId;
  if (bank == null || !db.prepare("SELECT 1 FROM accounta_cash_accounts WHERE id = ? AND active = 1 AND type = 'bank'").get(bank)) throw new DepositError("bad_account", "เลือกบัญชีธนาคารที่นำฝากก่อน");
  let movementId = 0;
  db.transaction(() => {
    db.prepare("UPDATE cash_deposits SET status = 'confirmed', confirmed_by = ?, confirmed_at = datetime('now'), confirmed_amount = ?, deposit_date = ?, confirm_note = ?, bank_account_id = ? WHERE id = ?").run(userId, amount, a.depositDate, note, bank, id);
    movementId = Number(db.prepare("INSERT INTO cash_movements (branch_id, move_date, kind, from_kind, from_id, to_kind, to_id, amount, ref_table, ref_id, note, created_by) VALUES (?, ?, 'drawer_deposit', 'drawer', ?, 'account', ?, ?, 'cash_deposits', ?, ?, ?)")
      .run(d.branchId, a.depositDate, d.branchId, bank, amount, id, `นำฝากเงินสดจากลิ้นชัก · อ้างอิง ${d.slipRef}`, userId).lastInsertRowid);
  })();
  return { movementId, matchedLineId: matchDepositToStatement(id, userId) };
}

export function rejectDeposit(id: number, reason: string, userId: number): void {
  const d = getDeposit(id);
  if (!d) throw new DepositError("not_found", "ไม่พบรายการนำฝาก");
  if (d.status !== "declared") throw new DepositError("bad_status", "รายการนี้ดำเนินการไปแล้ว");
  if ((reason ?? "").trim().length < 5) throw new DepositError("reason_required", "ระบุเหตุผลที่ไม่รับ");
  getDb().prepare("UPDATE cash_deposits SET status = 'rejected', confirmed_by = ?, confirmed_at = datetime('now'), reject_reason = ? WHERE id = ?").run(userId, reason.trim().slice(0, 300), id);
}

// ── matching to the bank statement ──
const dayDiff = (a: string, b: string) => Math.abs((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
const periodClosed = (accountId: number, period: string) => !!getDb().prepare("SELECT 1 FROM bank_recon_periods WHERE account_id = ? AND period = ? AND status = 'closed'").get(accountId, period);

function link(depositId: number, lineId: number, actorId: number): void {
  const db = getDb();
  db.prepare("UPDATE bank_lines SET status = 'ignored', match_kind = 'explained', match_ref = NULL, reason = ?, auto = 1, matched_by = ?, matched_at = datetime('now') WHERE id = ?").run(`นำฝากเงินสดจากลิ้นชัก #${depositId}`, actorId, lineId);
  db.prepare("UPDATE cash_deposits SET bank_line_id = ? WHERE id = ?").run(lineId, depositId);
}
/** A confirmed deposit with the only money-in line of its account: same amount, within 3 days of the deposit date. Returns the line id. */
export function matchDepositToStatement(depositId: number, actorId: number): number | null {
  const db = getDb();
  const d = getDeposit(depositId);
  if (!d || d.status !== "confirmed" || d.bankLineId || !d.bankAccountId || !d.depositDate || d.confirmedAmount == null) return null;
  const lines = (db.prepare("SELECT id, tx_date, period FROM bank_lines WHERE account_id = ? AND status = 'unmatched' AND credit > 0 AND ABS(credit - ?) < 0.005").all(d.bankAccountId, d.confirmedAmount) as Array<{ id: number; tx_date: string; period: string }>)
    .filter((l) => dayDiff(l.tx_date, d.depositDate!) <= 3 && !periodClosed(d.bankAccountId!, l.period));
  if (lines.length !== 1) return null;
  const others = (db.prepare("SELECT COUNT(*) AS n FROM cash_deposits WHERE bank_account_id = ? AND status = 'confirmed' AND bank_line_id IS NULL AND id <> ? AND ABS(confirmed_amount - ?) < 0.005").get(d.bankAccountId, d.id, d.confirmedAmount) as { n: number }).n;
  if (others > 0) return null;   // two identical deposits waiting: a person decides
  link(d.id, lines[0].id, actorId);
  return lines[0].id;
}
/** For the statement import: a money-in line and the only confirmed deposit that fits it. */
export function matchStatementLineToDeposit(line: { id: number; account_id: number; tx_date: string; credit: number; period: string }, actorId: number): boolean {
  if (!(line.credit > 0) || periodClosed(line.account_id, line.period)) return false;
  const cands = (getDb().prepare("SELECT id, deposit_date FROM cash_deposits WHERE status = 'confirmed' AND bank_line_id IS NULL AND bank_account_id = ? AND ABS(confirmed_amount - ?) < 0.005").all(line.account_id, line.credit) as Array<{ id: number; deposit_date: string }>)
    .filter((c) => dayDiff(c.deposit_date, line.tx_date) <= 3);
  if (cands.length !== 1) return false;
  link(cands[0].id, line.id, actorId);
  return true;
}
/** The statement match was undone. */
export function unlinkDepositLine(lineId: number): void { getDb().prepare("UPDATE cash_deposits SET bank_line_id = NULL WHERE bank_line_id = ?").run(lineId); }

/** The cash-flow ledger of a branch: every movement of real money (deposits for now), newest first. */
export function listMovements(branchId: number, limit = 60): Array<{ id: number; date: string; kind: string; amount: number; note: string }> {
  return (getDb().prepare("SELECT id, move_date AS date, kind, amount, note FROM cash_movements WHERE branch_id = ? ORDER BY move_date DESC, id DESC LIMIT ?").all(branchId, limit) as Array<{ id: number; date: string; kind: string; amount: number; note: string }>);
}
