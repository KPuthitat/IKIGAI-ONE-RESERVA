// Live sales of the day (owner 2026-12-12). The shop's POS report (FeedMe "Summary") shows the bill nett split by payment channel and the draft bills (customers
// not yet paid); together they are the day's real sales. Someone (or Claude cowork, hourly) keys that into the day's รายรับ while the shift is still open, so
// the forecasts / quota / 100% rule move during the day instead of after the close. When the staff close the shift, the final figures REPLACE these.
import { getDb } from "./db";
import { createIncomeChannel } from "./accounta-db";

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const DRAFT_CHANNEL = "บิลรอชำระ (ยังไม่ปิดบิล)";
export const bkkToday = () => new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);

/** FeedMe payment names → the ledger's own channel names (when the branch has none of the exact name). Order matters: first match wins. */
const ALIASES: Array<[RegExp, string[]]> = [
  [/^cash$|เงินสด/i, ["เงินสด"]],
  [/grab/i, ["Grab delivery", "Grab"]],
  [/line\s*man|lineman/i, ["Lineman delivery", "Lineman"]],
  [/master/i, ["บัตรเครดิต MasterCard", "บัตรเครดิต Mastercard"]],
  [/visa/i, ["บัตรเครดิต VISA", "บัตรเครดิต Visa"]],
  [/jcb/i, ["บัตรเครดิต JCB"]],
  [/prompt\s*pay|promptpay|qr|พร้อมเพย์/i, ["QR / พร้อมเพย์", "QR/พร้อมเพย์", "PromptPay"]]
];

/** The ledger channel for a name coming from the POS: an exact (case-insensitive) match of the branch's channels, else the alias, else the name as given. */
export function resolveChannel(branchId: number, raw: string, known: string[]): string {
  const t = raw.trim();
  const lower = new Map(known.map((k) => [k.trim().toLowerCase(), k]));
  const exact = lower.get(t.toLowerCase());
  if (exact) return exact;
  for (const [re, names] of ALIASES) {
    if (!re.test(t)) continue;
    for (const n of names) { const hit = lower.get(n.toLowerCase()); if (hit) return hit; }
    return names[0];
  }
  return t;
}

export type LiveInput = {
  date: string;
  channels: Array<{ channel: string; amount: number }>;
  draftNett?: number; draftCount?: number; billCount?: number; voidCount?: number; note?: string;
};
export type LiveError = "bad_date" | "future" | "too_old" | "closed" | "clinic_day" | "bad_channel" | "bad_amount" | "nothing";
export type LiveResult = { ok: true; total: number; billNett: number; draftNett: number; rows: number; renamed: Array<{ from: string; to: string }> } | { ok: false; error: LiveError };

export function saveLiveSales(branchId: number, userId: number, i: LiveInput): LiveResult {
  const db = getDb();
  if (!ISO.test(i.date) || new Date(`${i.date}T00:00:00Z`).toISOString().slice(0, 10) !== i.date) return { ok: false, error: "bad_date" };
  const today = bkkToday();
  if (i.date > today) return { ok: false, error: "future" };
  if (i.date < new Date(new Date(`${today}T00:00:00Z`).getTime() - 7 * 86400_000).toISOString().slice(0, 10)) return { ok: false, error: "too_old" };
  // the staff's shift close is the final word for a day
  if (db.prepare("SELECT 1 FROM accounta_income WHERE branch_id = ? AND income_date = ? AND source = 'shift_close' AND TRIM(COALESCE(channel,'')) != '' LIMIT 1").get(branchId, i.date)) return { ok: false, error: "closed" };
  if (db.prepare("SELECT 1 FROM accounta_income WHERE branch_id = ? AND income_date = ? AND source = 'clinic' LIMIT 1").get(branchId, i.date)) return { ok: false, error: "clinic_day" };
  const known = (db.prepare("SELECT name FROM accounta_income_channels WHERE branch_id = ? AND active = 1").all(branchId) as Array<{ name: string }>).map((r) => r.name);
  const merged = new Map<string, number>();
  const renamed: Array<{ from: string; to: string }> = [];
  for (const c of i.channels ?? []) {
    const raw = (c?.channel ?? "").trim();
    if (!raw || raw.length > 120) return { ok: false, error: "bad_channel" };
    const amt = Number(c.amount);
    if (!Number.isFinite(amt) || amt < 0 || amt > 100_000_000) return { ok: false, error: "bad_amount" };
    const name = resolveChannel(branchId, raw, known);
    if (name !== raw && !renamed.some((r) => r.from === raw)) renamed.push({ from: raw, to: name });
    merged.set(name, round2((merged.get(name) ?? 0) + amt));
  }
  const draft = round2(Math.max(0, Number(i.draftNett) || 0));
  if (draft > 100_000_000) return { ok: false, error: "bad_amount" };
  const billNett = round2([...merged.values()].reduce((a, b) => a + b, 0));
  if (billNett <= 0 && draft <= 0) return { ok: false, error: "nothing" };
  const companyId = (db.prepare("SELECT company_id c FROM branches WHERE id = ?").get(branchId) as { c: number | null } | undefined)?.c ?? null;
  db.transaction(() => {
    db.prepare("DELETE FROM accounta_income WHERE branch_id = ? AND income_date = ? AND source = 'live_sales'").run(branchId, i.date);
    const ins = db.prepare(`INSERT INTO accounta_income (branch_id, company_id, income_date, channel, amount, note, created_by, source, is_outstanding) VALUES (?, ?, ?, ?, ?, ?, ?, 'live_sales', 0)`);
    const stamp = new Date(Date.now() + 7 * 3600_000).toISOString().slice(11, 16);
    for (const [name, amt] of merged) {
      if (amt <= 0) continue;
      createIncomeChannel({ name, branchId, showOnClose: false });
      ins.run(branchId, companyId, i.date, name, amt, `ยอดขายปัจจุบัน (อัพเดต ${stamp.replace(":", ".")} น.) · ${name}`, userId);
    }
    if (draft > 0) {
      createIncomeChannel({ name: DRAFT_CHANNEL, branchId, showOnClose: false });
      ins.run(branchId, companyId, i.date, DRAFT_CHANNEL, draft, `บิลลูกค้ารอชำระ (Draft) ยังไม่ปิดบิล (อัพเดต ${stamp.replace(":", ".")} น.)`, userId);
    }
    db.prepare(`INSERT INTO live_sales (branch_id, sales_date, bill_count, draft_count, draft_nett, void_count, bill_nett, note, captured_at, captured_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)
                ON CONFLICT (branch_id, sales_date) DO UPDATE SET bill_count = excluded.bill_count, draft_count = excluded.draft_count, draft_nett = excluded.draft_nett,
                  void_count = excluded.void_count, bill_nett = excluded.bill_nett, note = excluded.note, captured_at = excluded.captured_at, captured_by = excluded.captured_by`)
      .run(branchId, i.date, Math.max(0, Math.round(Number(i.billCount) || 0)), Math.max(0, Math.round(Number(i.draftCount) || 0)), draft, Math.max(0, Math.round(Number(i.voidCount) || 0)), billNett, (i.note ?? "").trim().slice(0, 300) || null, userId);
  })();
  return { ok: true, total: round2(billNett + draft), billNett, draftNett: draft, rows: merged.size + (draft > 0 ? 1 : 0), renamed };
}

export type LiveInfo = { billCount: number; draftCount: number; draftNett: number; voidCount: number; billNett: number; capturedAt: string; note: string | null };
export function liveSalesOf(branchId: number, date: string): LiveInfo | null {
  const r = getDb().prepare("SELECT bill_count, draft_count, draft_nett, void_count, bill_nett, captured_at, note FROM live_sales WHERE branch_id = ? AND sales_date = ?").get(branchId, date) as
    { bill_count: number; draft_count: number; draft_nett: number; void_count: number; bill_nett: number; captured_at: string; note: string | null } | undefined;
  return r ? { billCount: r.bill_count, draftCount: r.draft_count, draftNett: r.draft_nett, voidCount: r.void_count, billNett: r.bill_nett, capturedAt: r.captured_at, note: r.note } : null;
}

/** Remove the live figures of a day (e.g. keyed on the wrong day). */
export function clearLiveSales(branchId: number, date: string): void {
  const db = getDb();
  db.transaction(() => {
    db.prepare("DELETE FROM accounta_income WHERE branch_id = ? AND income_date = ? AND source = 'live_sales'").run(branchId, date);
    db.prepare("DELETE FROM live_sales WHERE branch_id = ? AND sales_date = ?").run(branchId, date);
  })();
}
