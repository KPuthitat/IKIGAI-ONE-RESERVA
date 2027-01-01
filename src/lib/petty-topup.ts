import { getDb } from "./db";
import { PettyError, fundBalance, getFund } from "./petty-cash";
import { kbizMode } from "./petty-bank";
import { issueStandaloneRef, bookStandaloneRef, clearStandaloneRef, refByCode, refRequired, voidRef } from "./transfer-refs";

// Petty-cash top-up by request (owner 2027-01-02, round 1). The box is no longer fed from the drawer: the holder (or an admin) asks for a top-up, a manager
// approves — which issues a transfer code (PC-YYMM-NNNN) to paste in the bank transfer's memo — the transfer is made and booked, and the top-up enters the box.
// Money moving from the bank to the box is a CASH MOVEMENT (cash_movements), not income or expense. The statement line carrying the code is matched on import.

const round2 = (n: number) => Math.round(n * 100) / 100;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const bkkToday = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

export type Topup = {
  id: number; fundId: number; amount: number; note: string; requestedByName: string; requestedAt: string; status: "requested" | "approved" | "rejected" | "cancelled" | "booked";
  decidedByName: string | null; rejectReason: string; refCode: string | null; bankAccountName: string | null; transferDate: string | null; bankLineId: number | null;
};
const SEL = `SELECT t.*, ru.display_name AS rname, du.display_name AS dname, r.code AS ref_code, a.name AS acct FROM petty_topups t JOIN users ru ON ru.id = t.requested_by
  LEFT JOIN users du ON du.id = t.decided_by LEFT JOIN transfer_refs r ON r.id = t.ref_id LEFT JOIN accounta_cash_accounts a ON a.id = t.bank_account_id`;
type Row = { id: number; fund_id: number; amount: number; note: string; rname: string; requested_at: string; status: Topup["status"]; dname: string | null; reject_reason: string; ref_code: string | null; acct: string | null; transfer_date: string | null; bank_line_id: number | null; ref_id: number | null; bank_account_id: number | null; requested_by: number };
const toTopup = (r: Row): Topup => ({ id: r.id, fundId: r.fund_id, amount: r.amount, note: r.note, requestedByName: r.rname, requestedAt: r.requested_at, status: r.status, decidedByName: r.dname, rejectReason: r.reject_reason, refCode: r.ref_code, bankAccountName: r.acct, transferDate: r.transfer_date, bankLineId: r.bank_line_id });
export const listTopups = (fundId: number, limit = 40): Topup[] => (getDb().prepare(`${SEL} WHERE t.fund_id = ? ORDER BY t.id DESC LIMIT ?`).all(fundId, limit) as Row[]).map(toTopup);
const getRow = (id: number): Row | undefined => getDb().prepare(`${SEL} WHERE t.id = ?`).get(id) as Row | undefined;

/** What can still be asked for: the limit minus the balance minus requests already on their way (requested / approved, not yet booked). */
export function roomForRequest(fundId: number, limit: number): number {
  const pending = (getDb().prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM petty_topups WHERE fund_id = ? AND status IN ('requested','approved')").get(fundId) as { s: number }).s;
  return round2(limit - fundBalance(fundId) - pending);
}

export function requestTopup(branchId: number, amount: number, note: string, userId: number): number {
  if (kbizMode()) throw new PettyError("use_kbiz", "เงินสดย่อยจ่ายผ่าน KBiz ไม่มีกล่องเงินสดให้เติม");
  const f = getFund(branchId);
  if (!f || !f.active) throw new PettyError("no_fund", "สาขานี้ยังไม่ได้ตั้งเงินสดย่อย");
  const amt = round2(amount);
  if (!(amt > 0) || !Number.isFinite(amt)) throw new PettyError("bad_amount", "จำนวนเงินไม่ถูกต้อง");
  const room = roomForRequest(f.id, f.limitAmount);
  if (amt > room + 0.001) throw new PettyError("over_limit", `ขอเกินวงเงินไม่ได้ ขอได้อีกไม่เกิน ${Math.max(0, room).toLocaleString("th-TH")} บาท (หักคำขอที่ค้างอยู่แล้ว)`);
  return Number(getDb().prepare("INSERT INTO petty_topups (fund_id, amount, note, requested_by) VALUES (?, ?, ?, ?)").run(f.id, amt, (note ?? "").trim().slice(0, 300), userId).lastInsertRowid);
}

function guard(branchId: number, id: number): Row {
  const f = getFund(branchId);
  const r = getRow(id);
  if (!f || !r || r.fund_id !== f.id) throw new PettyError("not_found", "ไม่พบคำขอเติมเงิน");
  return r;
}
export function cancelTopup(branchId: number, id: number, userId: number): void {
  const r = guard(branchId, id);
  if (r.status !== "requested") throw new PettyError("bad_status", "คำขอนี้ดำเนินการไปแล้ว");
  if (r.requested_by !== userId) throw new PettyError("forbidden", "ยกเลิกได้เฉพาะผู้ขอ");
  getDb().prepare("UPDATE petty_topups SET status = 'cancelled' WHERE id = ?").run(id);
}
export function rejectTopup(branchId: number, id: number, reason: string, userId: number): void {
  const r = guard(branchId, id);
  if (r.status !== "requested") throw new PettyError("bad_status", "คำขอนี้ดำเนินการไปแล้ว");
  if ((reason ?? "").trim().length < 5) throw new PettyError("need_reason", "ระบุเหตุผลที่ไม่อนุมัติ");
  getDb().prepare("UPDATE petty_topups SET status = 'rejected', decided_by = ?, decided_at = datetime('now'), reject_reason = ? WHERE id = ?").run(userId, reason.trim().slice(0, 300), id);
}
/** A manager (not the requester, unless the system owner) approves: a PC transfer code is issued for the amount. */
export function approveTopup(branchId: number, id: number, userId: number, isOwner = false): string {
  const r = guard(branchId, id);
  if (r.status !== "requested") throw new PettyError("bad_status", "คำขอนี้ดำเนินการไปแล้ว");
  if (r.requested_by === userId && !isOwner) throw new PettyError("same_person", "อนุมัติคำขอของตัวเองไม่ได้ ต้องให้ผู้อื่นอนุมัติ");
  const f = getFund(branchId)!;
  if (r.amount > round2(f.limitAmount - fundBalance(f.id)) + 0.001) throw new PettyError("over_limit", "ยอดเงินคงเหลือเปลี่ยนไป ขอเกินวงเงินแล้ว ให้ปฏิเสธคำขอนี้แล้วขอใหม่");
  const db = getDb();
  return db.transaction(() => {
    const branch = db.prepare("SELECT name FROM branches WHERE id = ?").get(branchId) as { name: string } | undefined;
    const ref = issueStandaloneRef({ prefix: "PC", branchId, payee: `เงินสดย่อย ${branch?.name ?? ""}`.trim(), amount: r.amount, note: r.note, userId });
    db.prepare("UPDATE petty_topups SET status = 'approved', decided_by = ?, decided_at = datetime('now'), ref_id = ? WHERE id = ?").run(userId, ref.id, id);
    return ref.code;
  })();
}
/** The approval is taken back before the transfer is booked: the code is cancelled and the request returns to "requested". */
export function withdrawApproval(branchId: number, id: number, reason: string, userId: number): void {
  const r = guard(branchId, id);
  if (r.status !== "approved" || r.ref_id == null) throw new PettyError("bad_status", "ถอนได้เฉพาะคำขอที่อนุมัติแล้วและยังไม่บันทึกการโอน");
  getDb().transaction(() => {
    voidRef(r.ref_id!, reason, userId);
    getDb().prepare("UPDATE petty_topups SET status = 'requested', decided_by = NULL, decided_at = NULL, ref_id = NULL WHERE id = ?").run(id);
  })();
}

/** After the bank transfer was made with the code: the top-up enters the box and a cash movement (bank → petty cash) is booked. */
export function bookTopup(branchId: number, id: number, a: { transferDate: string; bankAccountId: number }, userId: number): void {
  const db = getDb();
  const r = guard(branchId, id);
  if (r.status !== "approved" || r.ref_id == null) throw new PettyError("bad_status", "บันทึกการโอนได้เฉพาะคำขอที่อนุมัติแล้ว");
  if (!ISO.test(a.transferDate) || a.transferDate > bkkToday()) throw new PettyError("bad_date", "วันที่โอนไม่ถูกต้อง");
  if (!db.prepare("SELECT 1 FROM accounta_cash_accounts WHERE id = ? AND active = 1 AND type = 'bank'").get(a.bankAccountId)) throw new PettyError("bad_account", "เลือกบัญชีธนาคารที่โอนออกไม่ถูกต้อง");
  const f = getFund(branchId)!;
  if (r.amount > round2(f.limitAmount - fundBalance(f.id)) + 0.001) throw new PettyError("over_limit", "เติมแล้วเกินวงเงิน");
  db.transaction(() => {
    const entry = Number(db.prepare("INSERT INTO petty_cash_entries (fund_id, kind, entry_date, amount, description, paid_by) VALUES (?, 'topup', ?, ?, ?, ?)")
      .run(f.id, a.transferDate, r.amount, `เติมเงินสดย่อย · รหัสโอน ${r.ref_code}`, userId).lastInsertRowid);
    db.prepare("INSERT INTO cash_movements (branch_id, move_date, kind, from_kind, from_id, to_kind, to_id, amount, ref_table, ref_id, note, created_by) VALUES (?, ?, 'petty_topup', 'account', ?, 'petty_cash', ?, ?, 'petty_topups', ?, ?, ?)")
      .run(branchId, a.transferDate, a.bankAccountId, f.id, r.amount, id, `เติมเงินสดย่อย · รหัสโอน ${r.ref_code}`, userId);
    db.prepare("UPDATE petty_topups SET status = 'booked', bank_account_id = ?, transfer_date = ?, booked_by = ?, booked_at = datetime('now'), entry_id = ? WHERE id = ?").run(a.bankAccountId, a.transferDate, userId, entry, id);
    bookStandaloneRef(r.ref_id!);
  })();
  // keep the cash account "เงินสดย่อย" in step (same as a direct top-up)
  if (f.cashAccountId != null) db.prepare("UPDATE accounta_cash_accounts SET balance = ?, balance_as_of = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(fundBalance(f.id), bkkToday(), f.cashAccountId);
  matchTopupToStatement(id, userId);
}

const same = (a: number, b: number) => Math.abs(a - b) < 0.005;
const periodClosed = (accountId: number, period: string) => !!getDb().prepare("SELECT 1 FROM bank_recon_periods WHERE account_id = ? AND period = ? AND status = 'closed'").get(accountId, period);
function link(topupId: number, refId: number, lineId: number, actorId: number): void {
  const db = getDb();
  db.prepare("UPDATE bank_lines SET status = 'ignored', match_kind = 'explained', match_ref = NULL, reason = ?, auto = 1, matched_by = ?, matched_at = datetime('now') WHERE id = ?").run(`เติมเงินสดย่อย #${topupId}`, actorId, lineId);
  db.prepare("UPDATE petty_topups SET bank_line_id = ? WHERE id = ?").run(lineId, topupId);
  clearStandaloneRef(refId, lineId);
}
/** A booked top-up and the only money-out line of its account that carries its code with the same amount. */
export function matchTopupToStatement(topupId: number, actorId: number): number | null {
  const r = getRow(topupId);
  if (!r || r.status !== "booked" || r.bank_line_id || !r.bank_account_id || !r.ref_code || r.ref_id == null) return null;
  const lines = (getDb().prepare("SELECT id, account_id, period, description, debit FROM bank_lines WHERE account_id = ? AND status = 'unmatched' AND debit > 0").all(r.bank_account_id) as Array<{ id: number; period: string; description: string | null; debit: number }>)
    .filter((l) => same(l.debit, r.amount) && (l.description ?? "").toUpperCase().includes(r.ref_code!) && !periodClosed(r.bank_account_id!, l.period));
  if (lines.length !== 1) return null;
  link(topupId, r.ref_id, lines[0].id, actorId);
  return lines[0].id;
}
/** For the statement import: a money-out line whose memo carries a PC code of a booked top-up. */
export function matchStatementLineToTopup(line: { id: number; account_id: number; debit: number; description: string | null; period: string }, code: string, actorId: number): boolean {
  if (!(line.debit > 0) || periodClosed(line.account_id, line.period)) return false;
  const ref = refByCode(code);
  if (!ref || ref.prefix !== "PC" || ref.status !== "booked" || !same(ref.amount, line.debit)) return false;
  const t = getDb().prepare("SELECT id, bank_account_id FROM petty_topups WHERE ref_id = ? AND status = 'booked' AND bank_line_id IS NULL").get(ref.id) as { id: number; bank_account_id: number | null } | undefined;
  if (!t || t.bank_account_id !== line.account_id) return false;
  link(t.id, ref.id, line.id, actorId);
  return true;
}
export function unlinkTopupLine(lineId: number): void { getDb().prepare("UPDATE petty_topups SET bank_line_id = NULL WHERE bank_line_id = ?").run(lineId); }

/** While the transfer-code switch is on, the box can no longer be filled by typing a number — only through a request. */
export const directTopupBlocked = (): boolean => refRequired();
