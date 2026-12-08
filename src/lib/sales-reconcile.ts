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
