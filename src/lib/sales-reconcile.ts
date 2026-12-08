// POS file (ANALYTICA, salesa_daily) vs the shift-close sales that reached ACCOUNTA (owner 2026-12-08): the same day's sales should be the same number
// whichever way it came in. A day is MATCH, or one of: the POS file was not imported yet, the shift was not closed / not booked in ACCOUNTA, or the two
// DIFFER (with the likely reason: other income on the day, a POS component such as service charge / VAT, or simply a wrong entry on one side).
import { getDb } from "./db";

export type ReconStatus = "match" | "pos_missing" | "close_missing" | "differ";
export type ReconRow = {
  date: string;
  pos: number | null; posBills: number | null;
  close: number;                  // sales mirrored from the shift close (accounta_income source='shift_close', else the close total in branch_daily_revenue)
  closeBills: number | null;
  other: number;                  // sales rows that did NOT come from the shift close (revenue share, manual, clinic)
  diff: number | null;            // close − pos  (positive: ACCOUNTA higher than POS)
  status: ReconStatus; hint: string;
};
export type ReconSummary = { days: number; match: number; posMissing: number; closeMissing: number; differ: number; posTotal: number; closeTotal: number; diffTotal: number };

const r2 = (n: number) => Math.round(n * 100) / 100;
const TOL = 1;   // baht: POS and the shift close are typed / rounded differently by a satang or two

export function salesReconcile(branchId: number, start: string, end: string): ReconRow[] {
  const db = getDb();
  const pos = new Map((db.prepare(
    "SELECT sale_date AS d, nett, bill_count AS bills, service_charge AS sc, vat, delivery_fee AS df, rounding AS rd, discount AS ds, other_charge AS oc, void_amount AS vo FROM salesa_daily WHERE branch_id = ? AND sale_date BETWEEN ? AND ? AND has_sales = 1"
  ).all(branchId, start, end) as Array<{ d: string; nett: number; bills: number; sc: number; vat: number; df: number; rd: number; ds: number; oc: number; vo: number }>).map((r) => [r.d, r]));
  type Inc = { d: string; shiftCh: number; shiftLump: number; other: number };
  const inc = new Map((db.prepare(
    `SELECT income_date AS d,
            COALESCE(SUM(CASE WHEN source='shift_close' AND NULLIF(TRIM(channel),'') IS NOT NULL AND COALESCE(is_revenue,1)=1 THEN amount ELSE 0 END),0) AS shiftCh,
            COALESCE(SUM(CASE WHEN source='shift_close' AND NULLIF(TRIM(channel),'') IS NULL AND COALESCE(is_revenue,1)=1 THEN amount ELSE 0 END),0) AS shiftLump,
            COALESCE(SUM(CASE WHEN COALESCE(source,'') <> 'shift_close' AND COALESCE(is_revenue,1)=1 THEN amount ELSE 0 END),0) AS other
       FROM accounta_income WHERE branch_id = ? AND income_date BETWEEN ? AND ? GROUP BY income_date`
  ).all(branchId, start, end) as Inc[]).map((r) => [r.d, r]));
  const bdr = new Map((db.prepare("SELECT date AS d, revenue, bill_count AS bills FROM branch_daily_revenue WHERE branch_id = ? AND date BETWEEN ? AND ?")
    .all(branchId, start, end) as Array<{ d: string; revenue: number; bills: number | null }>).map((r) => [r.d, r]));
  const days = new Set<string>([...pos.keys(), ...inc.keys(), ...bdr.keys()]);
  const rows: ReconRow[] = [];
  for (const d of Array.from(days).sort()) {
    const p = pos.get(d), i = inc.get(d), b = bdr.get(d);
    // the close figure: the per-channel rows when there are any (the lump is then a duplicate), else the lump, else the close total of the day
    const fromLedger = i ? (i.shiftCh > 0 ? i.shiftCh : i.shiftLump) : 0;
    const close = r2(fromLedger > 0 ? fromLedger : b?.revenue ?? 0);
    const other = r2(i?.other ?? 0);
    const posV = p ? r2(p.nett) : null;
    if (posV == null && close <= 0 && other <= 0) continue;
    const row: ReconRow = { date: d, pos: posV, posBills: p ? p.bills : null, close, closeBills: b?.bills ?? null, other, diff: posV != null ? r2(close - posV) : null, status: "match", hint: "" };
    if (posV == null) { row.status = "pos_missing"; row.hint = "ยังไม่ได้นำเข้าไฟล์ POS ของวันนี้ใน ANALYTICA"; }
    else if (close <= 0) {
      row.status = "close_missing";
      row.hint = other > 0 ? "ไม่มียอดจากรายงานปิดกะ (มีแต่รายรับอื่นที่ลงมือ/ส่วนแบ่ง) — ตรวจว่าปิดกะแล้วหรือยัง" : "ยังไม่ได้ปิดกะ หรือปิดกะแล้วแต่ยอดไม่เข้า ACCOUNTA";
    } else if (Math.abs(close - posV) <= TOL) { row.status = "match"; }
    else {
      row.status = "differ";
      const diff = close - posV, ad = Math.abs(diff);
      const parts: Array<[string, number]> = p ? [["ค่าบริการ (service charge)", p.sc], ["VAT", p.vat], ["ค่าส่ง", p.df], ["ปัดเศษ", p.rd], ["ส่วนลด", p.ds], ["ค่าอื่นๆ", p.oc], ["บิลยกเลิก (void)", p.vo]] : [];
      const hit = parts.find(([, v]) => Math.abs(Math.abs(v) - ad) <= TOL && ad > TOL);
      if (other > 0 && Math.abs(close + other - posV) <= TOL) row.hint = `ตรงเมื่อรวมรายรับอื่น ฿${other.toLocaleString("en-US")} (ส่วนแบ่ง/ลงมือ) — ปิดกะกับ POS ตรงกัน`;
      else if (hit) row.hint = `ต่างกันเท่ากับ${hit[0]} ฿${Math.abs(hit[1]).toLocaleString("en-US")} — น่าจะเอายอดคนละฐานกัน (ก่อน/หลังค่านี้)`;
      else if (diff > 0) row.hint = "ACCOUNTA (ปิดกะ) สูงกว่า POS — ตรวจว่าลงยอดปิดกะเกิน หรือไฟล์ POS ขาดบิล/นำเข้าไฟล์ผิดวัน";
      else row.hint = "ACCOUNTA (ปิดกะ) ต่ำกว่า POS — ตรวจว่าลงยอดปิดกะขาด หรือบิลที่ POS นับแต่ยังไม่ได้ปิดกะ";
      if (p && b?.bills != null && b.bills !== p.bills) row.hint += ` · จำนวนบิลต่างกัน (POS ${p.bills} / ปิดกะ ${b.bills})`;
    }
    rows.push(row);
  }
  return rows;
}

export function summarizeRecon(rows: ReconRow[]): ReconSummary {
  const s: ReconSummary = { days: rows.length, match: 0, posMissing: 0, closeMissing: 0, differ: 0, posTotal: 0, closeTotal: 0, diffTotal: 0 };
  for (const r of rows) {
    if (r.status === "match") s.match++; else if (r.status === "pos_missing") s.posMissing++; else if (r.status === "close_missing") s.closeMissing++; else s.differ++;
    s.posTotal = r2(s.posTotal + (r.pos ?? 0)); s.closeTotal = r2(s.closeTotal + r.close);
    if (r.diff != null && r.status === "differ") s.diffTotal = r2(s.diffTotal + r.diff);
  }
  return s;
}


// ── per payment type (owner 2026-12-08: "แยกเทียบไปถึงยอดรายรับแยกประเภทการชำระ") ─────────────────────────────────────────────────────
// POS payment names ("Cash", "QR Payment" …) and ACCOUNTA channels ("เงินสด", "โอน" …) are different vocabularies. A name is matched, in order, by the owner's
// saved pairing (pos_payment_map), then by a guess from the words in it; a POS name nothing matches is listed on its own so it is never lost from the check.
const SYN: string[][] = [
  ["cash", "เงินสด"], ["promptpay", "prompt", "qr", "transfer", "โอน", "พร้อมเพย์", "สแกน", "payment"], ["credit", "card", "บัตร", "visa", "master", "edc"],
  ["grab", "แกร็บ"], ["lineman", "ไลน์แมน", "line man"], ["shopee", "ช้อปปี้"], ["robinhood", "โรบินฮู้ด"], ["foodpanda", "panda", "แพนด้า"], ["voucher", "coupon", "คูปอง", "บัตรกำนัล"]
];
const norm = (s: string) => s.toLowerCase().replace(/[\s\-_.()]/g, "");
export type PayGuess = { channel: string | null; how: "saved" | "exact" | "guess" | "none" | "ignore" };

/** The ACCOUNTA channel a POS payment name belongs to. `saved` is the owner's pairing (null = none saved; "" = do not compare). */
export function guessChannel(posName: string, channels: string[], saved: string | null | undefined): PayGuess {
  if (saved != null) return saved === "" ? { channel: null, how: "ignore" } : { channel: saved, how: "saved" };
  const n = norm(posName);
  const exact = channels.find((c) => norm(c) === n);
  if (exact) return { channel: exact, how: "exact" };
  // a card brand in the name (JCB, Mastercard, VISA …) goes to the channel with the same brand, so each card network keeps its own line
  for (const brand of ["visa", "master", "jcb", "unionpay", "amex", "americanexpress"]) {
    if (!n.includes(brand)) continue;
    const hit = channels.find((c) => norm(c).includes(brand));
    if (hit) return { channel: hit, how: "guess" };
  }
  // card / delivery names win over the generic "payment" word: try the groups in the order above but test the most specific groups first
  const order = [2, 3, 4, 5, 6, 7, 8, 0, 1];
  for (const gi of order) {
    const words = SYN[gi].map(norm);
    if (!words.some((w) => n.includes(w))) continue;
    const hit = channels.find((c) => words.some((w) => norm(c).includes(w)));
    if (hit) return { channel: hit, how: "guess" };
  }
  return { channel: null, how: "none" };
}

export type PayGroup = { key: string; label: string; posNames: string[]; pos: number | null; close: number | null; diff: number | null; state: "match" | "differ" | "pos_only" | "close_only" };
export type PayName = { posName: string; channel: string | null; how: PayGuess["how"] };
export type PaymentRecon = { byDay: Map<string, { groups: PayGroup[]; closeHasChannels: boolean }>; names: PayName[]; channels: string[] };

export function paymentReconcile(branchId: number, start: string, end: string): PaymentRecon {
  const db = getDb();
  const chanRows = (db.prepare("SELECT name FROM accounta_income_channels WHERE branch_id = ? AND active = 1 ORDER BY sort_order, name COLLATE NOCASE").all(branchId) as Array<{ name: string }>).map((r) => r.name);
  const closeRows = db.prepare(
    "SELECT income_date AS d, channel, COALESCE(SUM(amount),0) AS amt FROM accounta_income WHERE branch_id = ? AND income_date BETWEEN ? AND ? AND source = 'shift_close' AND NULLIF(TRIM(channel),'') IS NOT NULL AND COALESCE(is_revenue,1) = 1 GROUP BY income_date, channel"
  ).all(branchId, start, end) as Array<{ d: string; channel: string; amt: number }>;
  const channels = Array.from(new Set([...chanRows, ...closeRows.map((r) => r.channel)]));
  const saved = new Map((db.prepare("SELECT pos_name, channel_name FROM pos_payment_map WHERE branch_id = ?").all(branchId) as Array<{ pos_name: string; channel_name: string }>).map((r) => [r.pos_name, r.channel_name]));
  const posDays = db.prepare("SELECT sale_date AS d, payments_json FROM salesa_daily WHERE branch_id = ? AND sale_date BETWEEN ? AND ? AND has_sales = 1").all(branchId, start, end) as Array<{ d: string; payments_json: string }>;
  const posByDay = new Map<string, Map<string, number>>();
  const allNames = new Set<string>();
  for (const r of posDays) {
    let arr: Array<{ name: string; total: number }> = []; try { arr = JSON.parse(r.payments_json); } catch { /* a damaged row compares as empty */ }
    const m = new Map<string, number>();
    for (const p of arr) { if (!p?.name) continue; m.set(p.name, r2((m.get(p.name) ?? 0) + (Number(p.total) || 0))); allNames.add(p.name); }
    posByDay.set(r.d, m);
  }
  const resolve = new Map<string, PayGuess>(Array.from(allNames).map((n) => [n, guessChannel(n, channels, saved.get(n))]));
  const closeByDay = new Map<string, Map<string, number>>();
  for (const r of closeRows) { const m = closeByDay.get(r.d) ?? new Map<string, number>(); m.set(r.channel, r2(r.amt)); closeByDay.set(r.d, m); }
  const byDay: PaymentRecon["byDay"] = new Map();
  for (const d of new Set([...posByDay.keys(), ...closeByDay.keys()])) {
    const g = new Map<string, PayGroup>();
    const grp = (key: string, label: string) => g.get(key) ?? (g.set(key, { key, label, posNames: [], pos: null, close: null, diff: null, state: "match" }), g.get(key)!);
    for (const [name, total] of posByDay.get(d) ?? []) {
      const res = resolve.get(name)!;
      if (res.how === "ignore") continue;
      const x = res.channel != null ? grp(`ch:${res.channel}`, res.channel) : grp(`pos:${name}`, `${name} (POS — ยังไม่จับคู่กับช่องทางของ ACCOUNTA)`);
      x.pos = r2((x.pos ?? 0) + total); x.posNames.push(name);
    }
    for (const [ch, amt] of closeByDay.get(d) ?? []) { const x = grp(`ch:${ch}`, ch); x.close = r2((x.close ?? 0) + amt); }
    const groups = Array.from(g.values());
    for (const x of groups) {
      x.diff = x.pos != null && x.close != null ? r2(x.close - x.pos) : null;
      x.state = x.pos != null && x.close != null ? (Math.abs(x.close - x.pos) <= TOL ? "match" : "differ") : x.pos != null ? "pos_only" : "close_only";
    }
    groups.sort((a, b) => (b.pos ?? b.close ?? 0) - (a.pos ?? a.close ?? 0));
    byDay.set(d, { groups, closeHasChannels: closeByDay.has(d) });
  }
  const names: PayName[] = Array.from(allNames).sort().map((n) => ({ posName: n, channel: resolve.get(n)!.channel, how: resolve.get(n)!.how }));
  return { byDay, names, channels };
}

/** Save the owner's pairing: channel "" = do not compare this POS payment; null = forget the pairing (back to the guess). */
export function setPaymentMap(branchId: number, posName: string, channel: string | null, userId: number): void {
  const db = getDb();
  if (channel == null) { db.prepare("DELETE FROM pos_payment_map WHERE branch_id = ? AND pos_name = ?").run(branchId, posName); return; }
  db.prepare(
    "INSERT INTO pos_payment_map (branch_id, pos_name, channel_name, updated_by, updated_at) VALUES (?,?,?,?, CURRENT_TIMESTAMP) ON CONFLICT(branch_id, pos_name) DO UPDATE SET channel_name = excluded.channel_name, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP"
  ).run(branchId, posName, channel, userId);
}
