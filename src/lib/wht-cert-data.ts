// Figures for the 50 ทวิ withholding certificate (owner 2026-12-01).
// One certificate = one employee × one paying company × one calendar tax year, built ONLY from money that was actually paid:
//   • salary  — payroll rounds with status 'paid' and pay_date in the year, same components as the payslip (wageComp + special payment,
//               + the weekly round's service charge); withheld tax = payroll tax_amount
//   • service charge (+ meeting fee / duty fee paid with it) — SVC payout batches 'paid' | 'posted' whose transfer date falls in the year;
//               paid = net + WHT + group-insurance deducted, withheld = WHT
//   • social security — payroll sso_amount of the same rounds
// Everything is read-only. The SVC part reuses computeBranchSvcPayout (the figure that is really paid / posted).

import { getDb } from "./db";
import { decryptSecret } from "./secret-vault";
import { nameWithPrefix } from "./name";
import { computeBranchSvcPayout, svcBatchPayDates } from "./service-charge";
import type { WhtCertData, WhtIncomeRow } from "./wht-cert-pdf";

export type WhtMonthPart = { source: "salary" | "svc"; ref: string; payDate: string; paid: number; tax: number };
export type WhtCertBuild = {
  userId: number; companyId: number; taxYear: number;
  employeeCode: string | null; payeeName: string;
  salary: { paid: number; tax: number }; svc: { paid: number; tax: number }; sso: number;
  parts: WhtMonthPart[];
  warnings: string[];
  data: WhtCertData | null;      // null when the person was paid nothing by this company in the year
};

type AddressCols = { house_address: string | null; house_subdistrict: string | null; house_district: string | null; house_province: string | null; house_postcode: string | null;
  contact_address: string | null; contact_subdistrict: string | null; contact_district: string | null; contact_province: string | null; contact_postcode: string | null };
/** One-line address from the profile — the registered (house) address first, the contact address when that is empty. */
export function composeAddress(u: AddressCols): string {
  const join = (a: string | null, sub: string | null, dist: string | null, prov: string | null, zip: string | null) =>
    [a, sub, dist, prov, zip].map((x) => (x ?? "").trim()).filter(Boolean).join(" ");
  return join(u.house_address, u.house_subdistrict, u.house_district, u.house_province, u.house_postcode)
    || join(u.contact_address, u.contact_subdistrict, u.contact_district, u.contact_province, u.contact_postcode);
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const TH_SHORT = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const TH_LONG = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const be = (y: number) => y + 543;

/** "ม.ค. – ธ.ค. 2569" from the first and last transfer date of a row. */
export function paidRangeText(dates: string[]): string {
  if (dates.length === 0) return "";
  const sorted = [...dates].sort(), a = sorted[0], z = sorted[sorted.length - 1];
  const [ya, ma] = a.split("-").map(Number), [yz, mz] = z.split("-").map(Number);
  if (ya === yz && ma === mz) return `${TH_SHORT[ma - 1]} ${be(ya)}`;
  return ya === yz ? `${TH_SHORT[ma - 1]} – ${TH_SHORT[mz - 1]} ${be(ya)}` : `${TH_SHORT[ma - 1]} ${be(ya)} – ${TH_SHORT[mz - 1]} ${be(yz)}`;
}

function companyOfBranch(branchId: number | null, userId: number): number | null {
  const db = getDb();
  if (branchId != null) return (db.prepare("SELECT company_id AS c FROM branches WHERE id = ?").get(branchId) as { c: number | null } | undefined)?.c ?? null;
  const ub = db.prepare("SELECT b.company_id AS c FROM user_branches ub JOIN branches b ON b.id = ub.branch_id WHERE ub.user_id = ? ORDER BY ub.branch_id LIMIT 1").get(userId) as { c: number | null } | undefined;
  return ub?.c ?? null;
}

/** Everything one person was paid by one company in a tax year (no PDF data yet). */
export function collectParts(userId: number, companyId: number, taxYear: number): { parts: WhtMonthPart[]; sso: number; warnings: string[] } {
  const db = getDb();
  const parts: WhtMonthPart[] = [];
  const warnings: string[] = [];
  let sso = 0;

  const lines = db.prepare(`
    SELECT p.id AS pid, p.cycle, p.pay_date, p.period_start, p.branch_id,
           l.base_pay, l.ot_pay, l.other_additions, l.meeting_fee, l.special_payment, l.service_charge, l.tax_amount, l.sso_amount
      FROM payroll_lines l JOIN payroll_periods p ON p.id = l.period_id
     WHERE l.user_id = ? AND p.status = 'paid' AND substr(p.pay_date, 1, 4) = ?
     ORDER BY p.pay_date, p.id`).all(userId, String(taxYear)) as Array<{
    pid: number; cycle: "weekly" | "monthly"; pay_date: string; period_start: string; branch_id: number | null;
    base_pay: number; ot_pay: number; other_additions: number; meeting_fee: number; special_payment: number; service_charge: number; tax_amount: number; sso_amount: number }>;
  for (const l of lines) {
    if (companyOfBranch(l.branch_id, userId) !== companyId) continue;
    // same components as payslipFigures(): a monthly round pays its service charge through the SVC payout, a weekly round pays it in the round
    const paid = round2(l.base_pay + l.ot_pay + l.other_additions + l.meeting_fee + l.special_payment + (l.cycle === "weekly" ? l.service_charge : 0));
    parts.push({ source: "salary", ref: `${l.period_start} (${l.cycle === "weekly" ? "รายสัปดาห์" : "รายเดือน"})`, payDate: l.pay_date, paid, tax: round2(l.tax_amount) });
    sso += l.sso_amount;
  }

  const batches = db.prepare(`
    SELECT s.id, s.branch_id, s.year_month, s.status FROM svc_payout_batches s JOIN branches b ON b.id = s.branch_id
     WHERE b.company_id = ? ORDER BY s.year_month, s.branch_id`).all(companyId) as Array<{ id: number; branch_id: number; year_month: string; status: string }>;
  for (const b of batches) {
    const payDate = svcBatchPayDates(b.id).svcPayDate;
    if (payDate.slice(0, 4) !== String(taxYear)) continue;
    if (b.status !== "paid" && b.status !== "posted") { if (b.status === "finalized") warnings.push(`SVC เดือน ${b.year_month} ปิดยอดแล้วแต่ยังไม่ทำจ่าย — ยังไม่นับในปีนี้`); continue; }
    const r = computeBranchSvcPayout(b.branch_id, b.year_month).find((x) => x.userId === userId);
    if (!r || (r.net <= 0 && r.wht <= 0)) continue;
    parts.push({ source: "svc", ref: b.year_month, payDate, paid: round2(r.net + r.wht + r.groupInsurance), tax: round2(r.wht) });
  }
  return { parts, sso: round2(sso), warnings };
}

export function buildWhtCert(userId: number, companyId: number, taxYear: number, opts: { sequenceNo?: string; today?: string } = {}): WhtCertBuild | null {
  const db = getDb();
  const u = db.prepare("SELECT id, display_name, title_prefix, employee_code, national_id, tax_id, house_address, house_subdistrict, house_district, house_province, house_postcode, contact_address, contact_subdistrict, contact_district, contact_province, contact_postcode FROM users WHERE id = ?").get(userId) as
    (AddressCols & { id: number; display_name: string; title_prefix: string | null; employee_code: string | null; national_id: string | null; tax_id: string | null }) | undefined;
  const c = db.prepare("SELECT name_th, tax_id, address FROM companies WHERE id = ?").get(companyId) as { name_th: string; tax_id: string | null; address: string | null } | undefined;
  if (!u || !c) return null;

  const { parts, sso, warnings } = collectParts(userId, companyId, taxYear);
  const sum = (src: WhtMonthPart["source"], k: "paid" | "tax") => round2(parts.filter((p) => p.source === src).reduce((s, p) => s + p[k], 0));
  const salary = { paid: sum("salary", "paid"), tax: sum("salary", "tax") }, svc = { paid: sum("svc", "paid"), tax: sum("svc", "tax") };
  const payeeName = nameWithPrefix(u.title_prefix, u.display_name);
  const nid = decryptSecret(u.national_id)?.replace(/\D/g, "") ?? "";
  const tid = (decryptSecret(u.tax_id) ?? u.tax_id ?? "").replace(/\D/g, "");
  const payeeId = nid.length === 13 ? nid : tid.length === 13 ? tid : "";
  if (!payeeId) warnings.push("ยังไม่มีเลขบัตรประชาชน 13 หลักของพนักงาน");
  const address = composeAddress(u);
  if (!address) warnings.push("ยังไม่มีที่อยู่ของพนักงาน (พนักงานกรอกที่หน้าโปรไฟล์ส่วนตัว)");
  if (!(c.tax_id ?? "").replace(/\D/g, "")) warnings.push("บริษัทผู้จ่ายยังไม่มีเลขประจำตัวผู้เสียภาษี");
  if (!c.address?.trim()) warnings.push("บริษัทผู้จ่ายยังไม่มีที่อยู่");
  if (svc.paid > 0 && svc.tax === 0) warnings.push("เซอร์วิสชาร์จของปีนี้ไม่มีภาษีหัก ณ ที่จ่าย (บัญชีควรตรวจว่าต้องรายงานรวมกับเงินเดือนหรือไม่)");

  if (parts.length === 0) return { userId, companyId, taxYear, employeeCode: u.employee_code, payeeName, salary, svc, sso, parts, warnings, data: null };

  const rows: WhtIncomeRow[] = [];
  if (salary.paid > 0 || salary.tax > 0) rows.push({ code: "1", paidDates: paidRangeText(parts.filter((p) => p.source === "salary").map((p) => p.payDate)), paid: salary.paid, tax: salary.tax });
  if (svc.paid > 0 || svc.tax > 0) rows.push({ code: "6", label: "เซอร์วิสชาร์จ", paidDates: paidRangeText(parts.filter((p) => p.source === "svc").map((p) => p.payDate)), paid: svc.paid, tax: svc.tax });
  const today = opts.today ?? new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const [ty, tm, td] = today.split("-").map(Number);
  return {
    userId, companyId, taxYear, employeeCode: u.employee_code, payeeName, salary, svc, sso, parts, warnings,
    data: {
      sequenceNo: opts.sequenceNo ?? "1", form: "pnd1a", rows, funds: { gpf: 0, sso, provident: 0 }, payerMode: "withhold",
      payer: { name: c.name_th, taxId: c.tax_id ?? "", address: c.address ?? "" },
      payee: { name: payeeName, taxId: payeeId, address },
      issued: { day: String(td), month: TH_LONG[tm - 1], year: String(be(ty)) }
    }
  };
}

/** Everyone paid by the company in the year, with their totals and warnings (the admin check list). */
export function listWhtCerts(companyId: number, taxYear: number): WhtCertBuild[] {
  const db = getDb();
  const ids = new Set<number>();
  for (const r of db.prepare(`SELECT DISTINCT l.user_id AS u FROM payroll_lines l JOIN payroll_periods p ON p.id = l.period_id WHERE p.status = 'paid' AND substr(p.pay_date, 1, 4) = ?`).all(String(taxYear)) as Array<{ u: number }>) ids.add(r.u);
  for (const r of db.prepare(`SELECT DISTINCT ub.user_id AS u FROM user_branches ub JOIN branches b ON b.id = ub.branch_id WHERE b.company_id = ?`).all(companyId) as Array<{ u: number }>) ids.add(r.u);
  const out: WhtCertBuild[] = [];
  for (const id of ids) { const b = buildWhtCert(id, companyId, taxYear); if (b && b.data) out.push(b); }
  out.sort((a, b) => (a.employeeCode ?? "~").localeCompare(b.employeeCode ?? "~") || a.payeeName.localeCompare(b.payeeName, "th"));
  out.forEach((b, i) => { if (b.data) b.data.sequenceNo = String(i + 1); });
  return out;
}

export function isWhtYearReleased(companyId: number, taxYear: number): boolean {
  return !!getDb().prepare("SELECT 1 FROM wht_cert_release WHERE company_id = ? AND tax_year = ?").get(companyId, taxYear);
}
export function setWhtYearReleased(companyId: number, taxYear: number, released: boolean, byUserId: number): void {
  const db = getDb();
  if (released) db.prepare("INSERT INTO wht_cert_release (company_id, tax_year, released_by) VALUES (?, ?, ?) ON CONFLICT(company_id, tax_year) DO UPDATE SET released_by = excluded.released_by, released_at = CURRENT_TIMESTAMP").run(companyId, taxYear, byUserId);
  else db.prepare("DELETE FROM wht_cert_release WHERE company_id = ? AND tax_year = ?").run(companyId, taxYear);
}
/** Certificates an employee may download themselves: (company, year) pairs that were released AND in which they were paid. */
export function releasedCertsForUser(userId: number): Array<{ companyId: number; companyName: string; taxYear: number }> {
  const db = getDb();
  const rels = db.prepare("SELECT r.company_id AS c, r.tax_year AS y, co.name_th AS n FROM wht_cert_release r JOIN companies co ON co.id = r.company_id ORDER BY r.tax_year DESC, co.name_th").all() as Array<{ c: number; y: number; n: string }>;
  return rels.filter((r) => collectParts(userId, r.c, r.y).parts.length > 0).map((r) => ({ companyId: r.c, companyName: r.n, taxYear: r.y }));
}
