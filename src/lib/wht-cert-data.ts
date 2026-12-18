// Figures for the 50 ทวิ withholding certificate (owner 2026-12-01, rules from the accountant 2026-12-02):
//   • a certificate is issued ONLY to someone from whom tax was actually withheld (withheld tax > 0);
//   • the company chooses ONE of two ways — "monthly": one certificate per person per month, dated the LAST day of that month, or
//     "each": one certificate for every payment (every paid payroll round / every SVC payout).
// Built ONLY from money that was actually paid:
//   • salary  — payroll rounds with status 'paid', same components as the payslip (wageComp + special payment, + the weekly round's service
//               charge); withheld tax = payroll tax_amount
//   • service charge (+ meeting fee / duty fee paid with it) — SVC payout batches 'paid' | 'posted'; paid = net + WHT + group-insurance deducted,
//               withheld = WHT
//   • social security — payroll sso_amount of the same rounds
// Everything is read-only. The SVC part reuses computeBranchSvcPayout (the figure that is really paid / posted).

import { getDb } from "./db";
import { decryptSecret } from "./secret-vault";
import { nameWithPrefix } from "./name";
import { computeBranchSvcPayout, svcBatchPayDates } from "./service-charge";
import type { WhtCertData, WhtIncomeRow } from "./wht-cert-pdf";

export type WhtMode = "monthly" | "each";
export type WhtPart = { source: "salary" | "svc"; ref: string; payDate: string; paid: number; tax: number; sso: number };
export type WhtCert = {
  key: string;                      // stable id inside (company, month): "m" for the monthly certificate, "salary:<ref>" / "svc:<ref>" for a payment
  userId: number; companyId: number; yearMonth: string; mode: WhtMode;
  employeeCode: string | null; payeeName: string;
  certDate: string;                 // YYYY-MM-DD — last day of the month (monthly) or the payment date (each)
  parts: WhtPart[];
  salary: { paid: number; tax: number }; svc: { paid: number; tax: number }; sso: number;
  warnings: string[];
  data: WhtCertData;
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const TH_SHORT = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const TH_LONG = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const be = (y: number) => y + 543;
const lastDayOf = (ym: string) => { const [y, m] = ym.split("-").map(Number); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`; };
/** "31 ธ.ค. 2569" */
export const thaiShortDate = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return `${d} ${TH_SHORT[m - 1]} ${be(y)}`; };

type AddressCols = { house_address: string | null; house_subdistrict: string | null; house_district: string | null; house_province: string | null; house_postcode: string | null;
  contact_address: string | null; contact_subdistrict: string | null; contact_district: string | null; contact_province: string | null; contact_postcode: string | null };
/** One-line address from the profile — the registered (house) address first, the contact address when that is empty. */
export function composeAddress(u: AddressCols): string {
  const join = (a: string | null, sub: string | null, dist: string | null, prov: string | null, zip: string | null) =>
    [a, sub, dist, prov, zip].map((x) => (x ?? "").trim()).filter(Boolean).join(" ");
  return join(u.house_address, u.house_subdistrict, u.house_district, u.house_province, u.house_postcode)
    || join(u.contact_address, u.contact_subdistrict, u.contact_district, u.contact_province, u.contact_postcode);
}

function companyOfBranch(branchId: number | null, userId: number): number | null {
  const db = getDb();
  if (branchId != null) return (db.prepare("SELECT company_id AS c FROM branches WHERE id = ?").get(branchId) as { c: number | null } | undefined)?.c ?? null;
  const ub = db.prepare("SELECT b.company_id AS c FROM user_branches ub JOIN branches b ON b.id = ub.branch_id WHERE ub.user_id = ? ORDER BY ub.branch_id LIMIT 1").get(userId) as { c: number | null } | undefined;
  return ub?.c ?? null;
}

/** Everything one person was paid by one company in a month (payment date inside the month). */
export function collectParts(userId: number, companyId: number, yearMonth: string): { parts: WhtPart[]; notes: string[] } {
  const db = getDb();
  const parts: WhtPart[] = [];
  const notes: string[] = [];

  const lines = db.prepare(`
    SELECT p.id AS pid, p.cycle, p.pay_date, p.period_start, p.branch_id,
           l.base_pay, l.ot_pay, l.other_additions, l.meeting_fee, l.special_payment, l.service_charge, l.tax_amount, l.sso_amount
      FROM payroll_lines l JOIN payroll_periods p ON p.id = l.period_id
     WHERE l.user_id = ? AND p.status = 'paid' AND substr(p.pay_date, 1, 7) = ?
     ORDER BY p.pay_date, p.id`).all(userId, yearMonth) as Array<{
    pid: number; cycle: "weekly" | "monthly"; pay_date: string; period_start: string; branch_id: number | null;
    base_pay: number; ot_pay: number; other_additions: number; meeting_fee: number; special_payment: number; service_charge: number; tax_amount: number; sso_amount: number }>;
  for (const l of lines) {
    if (companyOfBranch(l.branch_id, userId) !== companyId) continue;
    // same components as payslipFigures(): a monthly round pays its service charge through the SVC payout, a weekly round pays it in the round
    const paid = round2(l.base_pay + l.ot_pay + l.other_additions + l.meeting_fee + l.special_payment + (l.cycle === "weekly" ? l.service_charge : 0));
    parts.push({ source: "salary", ref: `${l.period_start}#${l.pid}`, payDate: l.pay_date, paid, tax: round2(l.tax_amount), sso: round2(l.sso_amount) });
  }

  const batches = db.prepare(`
    SELECT s.id, s.branch_id, s.year_month, s.status FROM svc_payout_batches s JOIN branches b ON b.id = s.branch_id
     WHERE b.company_id = ? ORDER BY s.year_month, s.branch_id`).all(companyId) as Array<{ id: number; branch_id: number; year_month: string; status: string }>;
  for (const b of batches) {
    const payDate = svcBatchPayDates(b.id).svcPayDate;
    if (payDate.slice(0, 7) !== yearMonth) continue;
    if (b.status !== "paid" && b.status !== "posted") { if (b.status === "finalized") notes.push(`เซอร์วิสชาร์จ เดือน ${b.year_month} ปิดยอดแล้วแต่ยังไม่ทำจ่าย — ยังไม่นับ`); continue; }
    const r = computeBranchSvcPayout(b.branch_id, b.year_month).find((x) => x.userId === userId);
    if (!r || (r.net <= 0 && r.wht <= 0)) continue;
    parts.push({ source: "svc", ref: `${b.year_month}@${b.branch_id}`, payDate, paid: round2(r.net + r.wht + r.groupInsurance), tax: round2(r.wht), sso: 0 });
  }
  return { parts, notes };
}

/** The certificates one person gets from one company for one month. Only payments with tax actually withheld produce one. */
export function buildWhtCerts(userId: number, companyId: number, yearMonth: string, mode: WhtMode): WhtCert[] {
  const db = getDb();
  const u = db.prepare("SELECT id, display_name, title_prefix, employee_code, national_id, tax_id, house_address, house_subdistrict, house_district, house_province, house_postcode, contact_address, contact_subdistrict, contact_district, contact_province, contact_postcode FROM users WHERE id = ?").get(userId) as
    (AddressCols & { id: number; display_name: string; title_prefix: string | null; employee_code: string | null; national_id: string | null; tax_id: string | null }) | undefined;
  const c = db.prepare("SELECT name_th, tax_id, address FROM companies WHERE id = ?").get(companyId) as { name_th: string; tax_id: string | null; address: string | null } | undefined;
  if (!u || !c) return [];

  const { parts, notes } = collectParts(userId, companyId, yearMonth);
  const taxed = parts.filter((p) => p.tax > 0);          // no tax withheld → no certificate
  if (taxed.length === 0) return [];

  const payeeName = nameWithPrefix(u.title_prefix, u.display_name);
  const nid = decryptSecret(u.national_id)?.replace(/\D/g, "") ?? "";
  const tid = (decryptSecret(u.tax_id) ?? u.tax_id ?? "").replace(/\D/g, "");
  const payeeId = nid.length === 13 ? nid : tid.length === 13 ? tid : "";
  const address = composeAddress(u);
  const warnings = [...notes];
  if (!payeeId) warnings.push("ยังไม่มีเลขบัตรประชาชน 13 หลักของพนักงาน");
  if (!address) warnings.push("ยังไม่มีที่อยู่ของพนักงาน (พนักงานกรอกที่หน้าโปรไฟล์ส่วนตัว)");
  if (!(c.tax_id ?? "").replace(/\D/g, "")) warnings.push("บริษัทผู้จ่ายยังไม่มีเลขประจำตัวผู้เสียภาษี");
  if (!c.address?.trim()) warnings.push("บริษัทผู้จ่ายยังไม่มีที่อยู่");

  const groups: Array<{ key: string; parts: WhtPart[]; date: string }> = mode === "monthly"
    ? [{ key: "m", parts: taxed, date: lastDayOf(yearMonth) }]
    : taxed.map((p) => ({ key: `${p.source}:${p.ref}`, parts: [p], date: p.payDate }));

  return groups.map((g): WhtCert => {
    const sum = (src: WhtPart["source"], k: "paid" | "tax") => round2(g.parts.filter((p) => p.source === src).reduce((t, p) => t + p[k], 0));
    const salary = { paid: sum("salary", "paid"), tax: sum("salary", "tax") }, svc = { paid: sum("svc", "paid"), tax: sum("svc", "tax") };
    const sso = round2(g.parts.reduce((t, p) => t + p.sso, 0));
    const rows: WhtIncomeRow[] = [];
    if (salary.tax > 0) rows.push({ code: "1", paidDates: thaiShortDate(g.date), paid: salary.paid, tax: salary.tax });
    if (svc.tax > 0) rows.push({ code: "6", label: "เซอร์วิสชาร์จ", paidDates: thaiShortDate(g.date), paid: svc.paid, tax: svc.tax });
    const [gy, gm, gd] = g.date.split("-").map(Number);
    return {
      key: g.key, userId, companyId, yearMonth, mode, employeeCode: u.employee_code, payeeName, certDate: g.date, parts: g.parts, salary, svc, sso, warnings,
      data: {
        sequenceNo: "1", form: "pnd1a", rows, funds: { gpf: 0, sso, provident: 0 }, payerMode: "withhold",
        payer: { name: c.name_th, taxId: c.tax_id ?? "", address: c.address ?? "" },
        payee: { name: payeeName, taxId: payeeId, address },
        issued: { day: String(gd), month: TH_LONG[gm - 1], year: String(be(gy)) }
      }
    };
  });
}

/** Every certificate the company issues for the month, numbered (the admin check list). */
export function listWhtCerts(companyId: number, yearMonth: string, mode: WhtMode): WhtCert[] {
  const db = getDb();
  const ids = new Set<number>();
  for (const r of db.prepare(`SELECT DISTINCT l.user_id AS u FROM payroll_lines l JOIN payroll_periods p ON p.id = l.period_id WHERE p.status = 'paid' AND substr(p.pay_date, 1, 7) = ?`).all(yearMonth) as Array<{ u: number }>) ids.add(r.u);
  for (const r of db.prepare(`SELECT DISTINCT ub.user_id AS u FROM user_branches ub JOIN branches b ON b.id = ub.branch_id WHERE b.company_id = ?`).all(companyId) as Array<{ u: number }>) ids.add(r.u);
  const out: WhtCert[] = [];
  for (const id of ids) out.push(...buildWhtCerts(id, companyId, yearMonth, mode));
  out.sort((a, b) => a.certDate.localeCompare(b.certDate) || (a.employeeCode ?? "~").localeCompare(b.employeeCode ?? "~") || a.payeeName.localeCompare(b.payeeName, "th"));
  const [y, m] = yearMonth.split("-").map(Number);
  out.forEach((x, i) => { x.data.sequenceNo = String(i + 1); x.data.bookNo = `${String(m).padStart(2, "0")}/${String(be(y) % 100).padStart(2, "0")}`; x.data.runNo = String(i + 1).padStart(3, "0"); });
  return out;
}

/** One certificate by its key, numbered the same way as in the list. */
export function findWhtCert(companyId: number, yearMonth: string, mode: WhtMode, userId: number, key: string): WhtCert | null {
  return listWhtCerts(companyId, yearMonth, mode).find((c) => c.userId === userId && c.key === key) ?? null;
}

// ── release (per company and month; the mode is fixed at release time) ───────────────────────────────────────────────
export function whtMonthRelease(companyId: number, yearMonth: string): { mode: WhtMode } | null {
  const r = getDb().prepare("SELECT mode FROM wht_cert_month_release WHERE company_id = ? AND year_month = ?").get(companyId, yearMonth) as { mode: string } | undefined;
  return r ? { mode: r.mode === "each" ? "each" : "monthly" } : null;
}
export function setWhtMonthReleased(companyId: number, yearMonth: string, mode: WhtMode | null, byUserId: number): void {
  const db = getDb();
  if (mode) db.prepare("INSERT INTO wht_cert_month_release (company_id, year_month, mode, released_by) VALUES (?, ?, ?, ?) ON CONFLICT(company_id, year_month) DO UPDATE SET mode = excluded.mode, released_by = excluded.released_by, released_at = CURRENT_TIMESTAMP").run(companyId, yearMonth, mode, byUserId);
  else db.prepare("DELETE FROM wht_cert_month_release WHERE company_id = ? AND year_month = ?").run(companyId, yearMonth);
}
/** Certificates an employee may download themselves: released months of the companies that withheld tax from them. */
export function releasedCertsForUser(userId: number): Array<{ companyId: number; companyName: string; yearMonth: string; mode: WhtMode; certs: Array<{ key: string; certDate: string; tax: number; label: string }> }> {
  const rels = getDb().prepare("SELECT r.company_id AS c, r.year_month AS ym, r.mode AS mode, co.name_th AS n FROM wht_cert_month_release r JOIN companies co ON co.id = r.company_id ORDER BY r.year_month DESC, co.name_th").all() as Array<{ c: number; ym: string; mode: string; n: string }>;
  const out: ReturnType<typeof releasedCertsForUser> = [];
  for (const r of rels) {
    const mode: WhtMode = r.mode === "each" ? "each" : "monthly";
    const certs = buildWhtCerts(userId, r.c, r.ym, mode).map((c) => ({
      key: c.key, certDate: c.certDate, tax: round2(c.salary.tax + c.svc.tax),
      label: mode === "monthly" ? "รวมทั้งเดือน" : c.parts[0].source === "svc" ? "เซอร์วิสชาร์จ" : "เงินเดือน/ค่าตอบแทน"
    }));
    if (certs.length > 0) out.push({ companyId: r.c, companyName: r.n, yearMonth: r.ym, mode, certs });
  }
  return out;
}
