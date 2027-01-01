import { getDb } from "./db";

// Transfer reference codes (owner 2026-12-31). Every transfer out of a company account is first given a code like PO27010042
// (prefix = what the money is for · YYMM · running number). The code is pasted into the bank transfer's memo; the payment is booked
// in ACCOUNTA with the code, and the bank statement line carrying the same code is matched to it automatically.
// Round 1 covers purchasing (prefix PO). New prefixes (capital spending, pay) are added to PREFIXES when those flows are wired.

export const PREFIXES = { PO: "ซื้อของ/จ้างตามใบสั่งซื้อ", PC: "เติมเงินสดย่อย", SW: "ตัดยอดระหว่างบัญชีบริษัท", PT: "จ่ายเงินสดย่อยผ่าน KBiz" } as const;
export type RefStatus = "issued" | "booked" | "cleared" | "void";
export type TransferRef = {
  id: number; code: string; prefix: string; prId: number | null; branchId: number; payee: string; amount: number; status: RefStatus;
  expenseId: number | null; bankLineId: number | null; note: string; issuedAt: string; issuedByName: string | null; voidReason: string | null;
};

export class RefError extends Error { constructor(public code: "ref_required" | "ref_unknown" | "ref_used" | "ref_wrong_po" | "ref_amount" | "ref_void" | "invalid_amount" | "reason_required" | "not_found" | "ref_over_total", message: string) { super(message); } }

const round2 = (n: number) => Math.round(n * 100) / 100;
// New codes are letters + digits only (PO27010042) because the bank app's memo rejects special characters (owner 2027-01-02); old hyphenated codes (PO-2701-0042) are still recognised.
const CODE_RE = /\b([A-Z]{2,3}-\d{4}-\d{4}|[A-Z]{2,3}\d{8})\b/;
/** The reference code found in a bank memo / description (upper-cased first, so a lower-case paste still matches). */
export function extractRefCode(text: string | null | undefined): string | null { const m = CODE_RE.exec((text ?? "").toUpperCase()); return m ? m[1] : null; }

const getSetting = (k: string): string | null => (getDb().prepare("SELECT value FROM pr_authority_settings WHERE key = ?").get(k) as { value: string } | undefined)?.value ?? null;
const bkkToday = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

/** When on, a transfer cannot be booked without a code, and statement lines from {since} on are checked for one. */
export function refRequired(): boolean { return getSetting("transfer_ref_required") === "1"; }
export function refSince(): string | null { return refRequired() ? (getSetting("transfer_ref_since") ?? null) : null; }
export function setRefRequired(on: boolean): void {
  const db = getDb();
  db.prepare("INSERT INTO pr_authority_settings (key, value) VALUES ('transfer_ref_required', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(on ? "1" : "0");
  if (on && !getSetting("transfer_ref_since")) db.prepare("INSERT INTO pr_authority_settings (key, value) VALUES ('transfer_ref_since', ?)").run(bkkToday());
  if (on) db.prepare("UPDATE pr_authority_settings SET value = ? WHERE key = 'transfer_ref_since'").run(bkkToday());
}

function nextCode(prefix: string): string {
  const yymm = bkkToday().slice(2, 4) + bkkToday().slice(5, 7);
  const head = `${prefix}${yymm}`;
  const r = getDb().prepare("SELECT MAX(CAST(substr(code, ?) AS INTEGER)) AS n FROM transfer_refs WHERE code LIKE ?").get(head.length + 1, `${head}%`) as { n: number | null };
  const code = `${head}${String((r.n ?? 0) + 1).padStart(4, "0")}`;
  if (!/^[A-Z0-9]{1,20}$/.test(code)) throw new Error(`transfer code must be letters/digits, max 20 chars: ${code}`);   // the bank app's memo box limit (owner 2027-01-02)
  return code;
}

const SELECT = `SELECT t.*, u.display_name AS by_name FROM transfer_refs t LEFT JOIN users u ON u.id = t.issued_by`;
type Db = { id: number; code: string; prefix: string; pr_id: number | null; branch_id: number; payee: string; amount: number; status: RefStatus; expense_id: number | null; bank_line_id: number | null; note: string; issued_at: string; by_name: string | null; void_reason: string | null };
const toRef = (r: Db): TransferRef => ({ id: r.id, code: r.code, prefix: r.prefix, prId: r.pr_id, branchId: r.branch_id, payee: r.payee, amount: r.amount, status: r.status, expenseId: r.expense_id, bankLineId: r.bank_line_id, note: r.note, issuedAt: r.issued_at, issuedByName: r.by_name, voidReason: r.void_reason });

export function refByCode(code: string): TransferRef | null { const r = getDb().prepare(`${SELECT} WHERE t.code = ?`).get((code ?? "").trim().toUpperCase()) as Db | undefined; return r ? toRef(r) : null; }
export function refsOfPr(prId: number): TransferRef[] { return (getDb().prepare(`${SELECT} WHERE t.pr_id = ? ORDER BY t.id`).all(prId) as Db[]).map(toRef); }

/** Issue a code for one transfer of a purchase. The caller has already checked who may and the PO's state; the sum of live codes may not pass the PO total. */
export function issueRef(a: { prefix: keyof typeof PREFIXES; prId: number; branchId: number; payee: string; amount: number; poTotal: number; note?: string; userId: number }): TransferRef {
  const amount = round2(Number(a.amount));
  if (!(amount > 0) || !Number.isFinite(amount) || amount > 1_000_000_000) throw new RefError("invalid_amount", "ยอดโอนไม่ถูกต้อง");
  const db = getDb();
  return db.transaction(() => {
    const used = (db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM transfer_refs WHERE pr_id = ? AND status <> 'void'").get(a.prId) as { s: number }).s;
    if (round2(used + amount) > round2(a.poTotal) + 0.004) throw new RefError("ref_over_total", `ยอดรหัสโอนรวมเกินยอดใบสั่งซื้อ (ออกรหัสไปแล้ว ฿${used.toLocaleString("th-TH")} จากยอด ฿${a.poTotal.toLocaleString("th-TH")})`);
    const code = nextCode(a.prefix);
    const id = Number(db.prepare("INSERT INTO transfer_refs (code, prefix, pr_id, branch_id, payee, amount, note, issued_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(code, a.prefix, a.prId, a.branchId, a.payee.slice(0, 200), amount, (a.note ?? "").trim().slice(0, 200), a.userId).lastInsertRowid);
    return refByCode(code)!;
    void id;
  })();
}

/** A code nobody has used yet can be cancelled (with a reason); a used one stays as the record. */
export function voidRef(id: number, reason: string, userId: number): void {
  const r = getDb().prepare("SELECT status FROM transfer_refs WHERE id = ?").get(id) as { status: RefStatus } | undefined;
  if (!r) throw new RefError("not_found", "ไม่พบรหัสโอน");
  if (r.status !== "issued") throw new RefError("ref_used", "รหัสนี้ถูกใช้บันทึกการจ่ายแล้ว ยกเลิกไม่ได้");
  if ((reason ?? "").trim().length < 5) throw new RefError("reason_required", "ระบุเหตุผลที่ยกเลิกรหัส");
  getDb().prepare("UPDATE transfer_refs SET status = 'void', void_reason = ?, voided_by = ?, voided_at = datetime('now') WHERE id = ?").run(reason.trim().slice(0, 200), userId, id);
}

/** Check that `code` is a live code of this purchase for exactly this amount, before a payment is booked with it. Returns the ref. */
export function checkRefFor(code: string | null | undefined, prId: number, amount: number): TransferRef {
  const c = (code ?? "").trim();
  if (!c) throw new RefError("ref_required", "ต้องใส่รหัสอ้างอิงโอนก่อนบันทึกการจ่ายแบบโอน — ออกรหัสที่ใบสั่งซื้อแล้วนำไปแปะในรายการโอน");
  const r = refByCode(c);
  if (!r) throw new RefError("ref_unknown", `ไม่พบรหัสโอน ${c}`);
  if (r.status === "void") throw new RefError("ref_void", `รหัส ${r.code} ถูกยกเลิกแล้ว`);
  if (r.status !== "issued") throw new RefError("ref_used", `รหัส ${r.code} ถูกใช้บันทึกการจ่ายแล้ว`);
  if (r.prId !== prId) throw new RefError("ref_wrong_po", `รหัส ${r.code} เป็นของใบสั่งซื้ออื่น`);
  if (Math.abs(r.amount - round2(amount)) > 0.004) throw new RefError("ref_amount", `รหัส ${r.code} ออกไว้สำหรับยอด ฿${r.amount.toLocaleString("th-TH")} แต่ที่จะบันทึกคือ ฿${round2(amount).toLocaleString("th-TH")}`);
  return r;
}
export function bookRef(code: string, expenseId: number): void {
  getDb().prepare("UPDATE transfer_refs SET status = 'booked', expense_id = ? WHERE code = ? AND status = 'issued'").run(expenseId, code.trim().toUpperCase());
}
/** The payment record is undone: its code becomes usable again. */
export function releaseRefOfExpense(expenseId: number): void {
  getDb().prepare("UPDATE transfer_refs SET status = 'issued', expense_id = NULL, bank_line_id = NULL WHERE expense_id = ? AND status IN ('booked','cleared')").run(expenseId);
}
/** The statement line matched to the payment booked with this code (or to its expense) was confirmed / undone. */
export function clearRefOfExpense(expenseId: number, bankLineId: number): void {
  getDb().prepare("UPDATE transfer_refs SET status = 'cleared', bank_line_id = ? WHERE expense_id = ? AND status = 'booked'").run(bankLineId, expenseId);
}
export function unclearRefOfLine(bankLineId: number): void {
  getDb().prepare("UPDATE transfer_refs SET status = 'booked', bank_line_id = NULL WHERE bank_line_id = ? AND status = 'cleared'").run(bankLineId);
}

/** A code that belongs to no purchase (e.g. PC = a petty-cash top-up). The caller has already checked who may and the amount. */
export function issueStandaloneRef(a: { prefix: keyof typeof PREFIXES; branchId: number; payee: string; amount: number; note?: string; userId: number }): TransferRef {
  const amount = round2(Number(a.amount));
  if (!(amount > 0) || !Number.isFinite(amount) || amount > 1_000_000_000) throw new RefError("invalid_amount", "ยอดโอนไม่ถูกต้อง");
  const db = getDb();
  return db.transaction(() => {
    const code = nextCode(a.prefix);
    db.prepare("INSERT INTO transfer_refs (code, prefix, pr_id, branch_id, payee, amount, note, issued_by) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)").run(code, a.prefix, a.branchId, a.payee.slice(0, 200), amount, (a.note ?? "").slice(0, 300), a.userId);
    return refByCode(code)!;
  })();
}
/** Mark a standalone code as booked (the transfer is recorded, e.g. the petty-cash top-up). */
export function bookStandaloneRef(refId: number): void { getDb().prepare("UPDATE transfer_refs SET status = 'booked' WHERE id = ? AND status = 'issued'").run(refId); }
export function clearStandaloneRef(refId: number, bankLineId: number): void { getDb().prepare("UPDATE transfer_refs SET status = 'cleared', bank_line_id = ? WHERE id = ? AND status = 'booked'").run(bankLineId, refId); }
