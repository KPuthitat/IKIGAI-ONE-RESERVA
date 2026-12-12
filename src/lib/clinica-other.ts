// Other billed amounts (owner 2026-12-12): ยอดวางบิลอื่นๆ of the clinic that the HIS files do not carry — keyed in the clinic report, counted there (total,
// receivable, by customer) through the clinica_bills_all view, and posted to ACCOUNTA as an open receivable (a credit "channel" named after the customer)
// until it is marked paid. Posting is a REBUILD of the branch's source='clinic_other' rows, independent of the HIS autopost switch.
import { getDb } from "./db";
import { createIncomeChannel, setIncomeChannelCredit } from "./accounta-db";

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const realDay = (d: string) => ISO.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

export type OtherBill = { id: number; billDate: string; customer: string; docNo: string; description: string; amount: number; paidDate: string | null; channel: string | null };
export type OtherInput = { billDate: string; customer: string; docNo?: string; description?: string; amount: number };
export type OtherError = "bad_date" | "bad_customer" | "bad_amount" | "not_found" | "bad_paid" | "possible_duplicate";
export type Duplicate = { billNo: string; billDate: string; payer: string; net: number };

const row = (r: { id: number; bill_date: string; customer: string; doc_no: string; description: string; amount: number; paid_date: string | null; channel: string | null }): OtherBill =>
  ({ id: r.id, billDate: r.bill_date, customer: r.customer, docNo: r.doc_no, description: r.description, amount: r.amount, paidDate: r.paid_date, channel: r.channel });

/** The month's keyed bills, plus every bill still owed (whatever its month) — what the card shows. */
export function listOtherBills(branchId: number, ym: string): { month: OtherBill[]; open: OtherBill[]; monthTotal: number; openTotal: number } {
  const db = getDb();
  const sel = "SELECT id, bill_date, customer, doc_no, description, amount, paid_date, channel FROM clinica_other_bills";
  const month = (db.prepare(`${sel} WHERE branch_id = ? AND substr(bill_date,1,7) = ? ORDER BY bill_date DESC, id DESC`).all(branchId, ym) as Parameters<typeof row>[0][]).map(row);
  const open = (db.prepare(`${sel} WHERE branch_id = ? AND paid_date IS NULL ORDER BY bill_date, id`).all(branchId) as Parameters<typeof row>[0][]).map(row);
  return { month, open, monthTotal: r2(month.reduce((s, b) => s + b.amount, 0)), openTotal: r2(open.reduce((s, b) => s + b.amount, 0)) };
}

/** HIS bills that look like the same money (same payer name, amount within 1 baht, ±3 days) — warn before the revenue is counted twice. */
export function findDuplicate(branchId: number, i: OtherInput): Duplicate | null {
  const r = getDb().prepare(
    `SELECT bill_no, bill_date, payer_group, net FROM clinica_bills WHERE branch_id = ? AND ABS(net - ?) <= 1 AND bill_date BETWEEN date(?, '-3 days') AND date(?, '+3 days')
        AND lower(TRIM(COALESCE(payer_group,''))) = lower(TRIM(?)) ORDER BY ABS(net - ?) LIMIT 1`
  ).get(branchId, i.amount, i.billDate, i.billDate, i.customer, i.amount) as { bill_no: string; bill_date: string; payer_group: string; net: number } | undefined;
  return r ? { billNo: r.bill_no, billDate: r.bill_date, payer: r.payer_group, net: r.net } : null;
}

function clean(i: OtherInput): { ok: true; v: { billDate: string; customer: string; docNo: string; description: string; amount: number } } | { ok: false; error: OtherError } {
  const customer = (i.customer ?? "").trim().slice(0, 120);
  if (!realDay(i.billDate)) return { ok: false, error: "bad_date" };
  if (!customer) return { ok: false, error: "bad_customer" };
  const amount = r2(Number(i.amount));
  if (!(amount > 0) || amount > 100_000_000) return { ok: false, error: "bad_amount" };
  return { ok: true, v: { billDate: i.billDate, customer, docNo: (i.docNo ?? "").trim().slice(0, 60), description: (i.description ?? "").trim().slice(0, 300), amount } };
}

export function addOtherBill(branchId: number, userId: number, i: OtherInput, force = false): { ok: true; id: number } | { ok: false; error: OtherError; duplicate?: Duplicate } {
  const c = clean(i); if (!c.ok) return c;
  if (!force) { const d = findDuplicate(branchId, { ...i, ...c.v }); if (d) return { ok: false, error: "possible_duplicate", duplicate: d }; }
  const id = Number(getDb().prepare("INSERT INTO clinica_other_bills (branch_id, bill_date, customer, doc_no, description, amount, created_by) VALUES (?,?,?,?,?,?,?)")
    .run(branchId, c.v.billDate, c.v.customer, c.v.docNo, c.v.description, c.v.amount, userId).lastInsertRowid);
  postOtherBillsToAccounta(branchId, userId);
  return { ok: true, id };
}

export function updateOtherBill(branchId: number, userId: number, id: number, i: OtherInput): { ok: true } | { ok: false; error: OtherError } {
  const c = clean(i); if (!c.ok) return c;
  const r = getDb().prepare("UPDATE clinica_other_bills SET bill_date = ?, customer = ?, doc_no = ?, description = ?, amount = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND branch_id = ?")
    .run(c.v.billDate, c.v.customer, c.v.docNo, c.v.description, c.v.amount, id, branchId);
  if (!r.changes) return { ok: false, error: "not_found" };
  postOtherBillsToAccounta(branchId, userId);
  return { ok: true };
}

export function deleteOtherBill(branchId: number, userId: number, id: number): { ok: true } | { ok: false; error: OtherError } {
  const r = getDb().prepare("DELETE FROM clinica_other_bills WHERE id = ? AND branch_id = ?").run(id, branchId);
  if (!r.changes) return { ok: false, error: "not_found" };
  postOtherBillsToAccounta(branchId, userId);
  return { ok: true };
}

/** Money arrived (or take it back with paidDate = null). */
export function payOtherBill(branchId: number, userId: number, id: number, paidDate: string | null, channel: string | null): { ok: true } | { ok: false; error: OtherError } {
  const b = getDb().prepare("SELECT bill_date FROM clinica_other_bills WHERE id = ? AND branch_id = ?").get(id, branchId) as { bill_date: string } | undefined;
  if (!b) return { ok: false, error: "not_found" };
  if (paidDate != null && (!realDay(paidDate) || paidDate < b.bill_date)) return { ok: false, error: "bad_paid" };
  getDb().prepare("UPDATE clinica_other_bills SET paid_date = ?, channel = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(paidDate, paidDate ? ((channel ?? "").trim().slice(0, 80) || null) : null, id);
  postOtherBillsToAccounta(branchId, userId);
  return { ok: true };
}

/** Rebuild the branch's source='clinic_other' ACCOUNTA income rows: one credit row per bill on the bill date, open until paid (then settled on the paid date). */
export function postOtherBillsToAccounta(branchId: number, userId: number): { rows: number } {
  const db = getDb();
  const companyId = (db.prepare("SELECT company_id c FROM branches WHERE id = ?").get(branchId) as { c: number | null } | undefined)?.c ?? null;
  const bills = db.prepare("SELECT id, bill_date, customer, doc_no, description, amount, paid_date, channel FROM clinica_other_bills WHERE branch_id = ? ORDER BY bill_date, id").all(branchId) as Parameters<typeof row>[0][];
  db.transaction(() => {
    db.prepare("DELETE FROM accounta_income WHERE branch_id = ? AND source = 'clinic_other'").run(branchId);
    const hasChannel = db.prepare("SELECT 1 FROM accounta_income_channels WHERE branch_id = ? AND name = ? COLLATE NOCASE");
    const seen = new Set<string>();
    for (const b of bills) {
      if (seen.has(b.customer)) continue; seen.add(b.customer);
      if (hasChannel.get(branchId, b.customer)) continue;
      const cid = createIncomeChannel({ name: b.customer, branchId, showOnClose: false });
      setIncomeChannelCredit(cid, branchId, true);
    }
    const ins = db.prepare(`INSERT INTO accounta_income (branch_id, company_id, income_date, channel, amount, note, created_by, source, is_outstanding, settled_date, ref) VALUES (?, ?, ?, ?, ?, ?, ?, 'clinic_other', 1, ?, ?)`);
    for (const b of bills) {
      const what = [b.doc_no && `ใบวางบิล ${b.doc_no}`, b.description].filter(Boolean).join(" · ") || "ยอดวางบิลอื่นๆ";
      ins.run(branchId, companyId, b.bill_date, b.customer, b.amount, `${what} · ${b.paid_date ? `รับชำระ ${b.paid_date}${b.channel ? ` · เข้า ${b.channel}` : ""}` : "ค้างรับ (กดรับชำระที่ ANALYTICA › คลินิก)"}`, userId, b.paid_date, `ob:${b.id}`);
    }
  })();
  return { rows: bills.length };
}
