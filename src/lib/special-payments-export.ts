// สรุปรอบจ่ายกรณีพิเศษรายเดือน สำหรับส่งบัญชี (owner 2026-12-02): the special payments (aid / advance / other) are transferred outside the payroll run,
// so they do not show in the payroll overview — the accountant needs this list to match them against the bank statement.
// Money is written as real numbers; cancelled rows are listed (flagged) but left out of every total.

import * as XLSX from "xlsx";
import { getDb } from "./db";
import { listPayments, type SpecialPayment } from "./special-payments";

export type SpecialExportRow = {
  no: number; paidOn: string; employeeCode: string; name: string; bank: string; account: string;
  typeLabel: string; reason: string; amount: number; taxRate: number; tax: number; round: string;
  recordedBy: string; recordedAt: string; status: string;
};
export type SpecialExport = {
  yearMonth: string; rows: SpecialExportRow[];
  totals: { count: number; amount: number; tax: number; byType: Array<{ label: string; count: number; amount: number }> };
  people: Array<{ name: string; employeeCode: string; bank: string; account: string; count: number; amount: number; tax: number }>;
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const typeLabel = (p: SpecialPayment) => (p.other ? "กรณีอื่นๆ" : p.kind === "aid" ? "การช่วยเหลือ" : "เบิกล่วงหน้า");

export function buildSpecialPaymentsExport(yearMonth: string, canSee: (userId: number) => boolean): SpecialExport {
  const db = getDb();
  const whtRate = (db.prepare("SELECT wht_rate FROM payroll_settings LIMIT 1").get() as { wht_rate: number } | undefined)?.wht_rate ?? 0.03;
  const payments = listPayments({ yearMonth }).filter((p) => canSee(p.userId)).sort((a, b) => a.paidOn.localeCompare(b.paidOn) || a.id - b.id);
  const who = (id: number) => (db.prepare("SELECT TRIM(COALESCE(title_prefix,'') || ' ' || display_name) AS n FROM users WHERE id = ?").get(id) as { n: string } | undefined)?.n ?? String(id);
  const rows: SpecialExportRow[] = payments.map((p, i) => {
    const u = db.prepare("SELECT employee_code, bank_name, bank_account, salary_tax_mode FROM users WHERE id = ?").get(p.userId) as
      { employee_code: string | null; bank_name: string | null; bank_account: string | null; salary_tax_mode: string | null } | undefined;
    const rate = p.kind === "aid" && u?.salary_tax_mode === "wht" ? whtRate : 0;
    const round = db.prepare(`SELECT pp.period_start AS s, pp.period_end AS e, pp.status FROM payroll_periods pp JOIN payroll_lines l ON l.period_id = pp.id
        WHERE l.user_id = ? AND pp.status <> 'cancelled' AND pp.period_start <= ? AND pp.period_end >= ? ORDER BY pp.id LIMIT 1`).get(p.userId, p.paidOn, p.paidOn) as { s: string; e: string; status: string } | undefined;
    return {
      no: i + 1, paidOn: p.paidOn, employeeCode: u?.employee_code ?? "", name: p.userName, bank: u?.bank_name ?? "", account: u?.bank_account ?? "",
      typeLabel: typeLabel(p), reason: p.reason, amount: p.amount, taxRate: rate, tax: p.voidedAt ? 0 : r2(p.amount * rate),
      round: round ? `${round.s} ถึง ${round.e}` : "ยังไม่มีรอบที่ครอบคลุม", recordedBy: who(p.createdBy), recordedAt: p.createdAt,
      status: p.voidedAt ? `ยกเลิกแล้ว: ${p.voidReason ?? ""}` : "ปกติ"
    };
  });
  const live = rows.filter((r) => r.status === "ปกติ");
  const byType = new Map<string, { count: number; amount: number }>();
  for (const r of live) { const t = byType.get(r.typeLabel) ?? { count: 0, amount: 0 }; t.count++; t.amount = r2(t.amount + r.amount); byType.set(r.typeLabel, t); }
  const byPerson = new Map<string, SpecialExport["people"][number]>();
  for (const r of live) {
    const k = `${r.employeeCode}|${r.name}`;
    const t = byPerson.get(k) ?? { name: r.name, employeeCode: r.employeeCode, bank: r.bank, account: r.account, count: 0, amount: 0, tax: 0 };
    t.count++; t.amount = r2(t.amount + r.amount); t.tax = r2(t.tax + r.tax); byPerson.set(k, t);
  }
  return {
    yearMonth, rows,
    totals: { count: live.length, amount: r2(live.reduce((s, r) => s + r.amount, 0)), tax: r2(live.reduce((s, r) => s + r.tax, 0)), byType: [...byType].map(([label, v]) => ({ label, ...v })) },
    people: [...byPerson.values()].sort((a, b) => a.employeeCode.localeCompare(b.employeeCode) || a.name.localeCompare(b.name, "th"))
  };
}

const HEADER = ["ลำดับ", "วันที่จ่าย", "รหัสพนักงาน", "ชื่อ-นามสกุล", "ธนาคาร", "เลขที่บัญชี", "ประเภท", "เหตุผล", "จำนวนเงินที่จ่าย (บาท)", "อัตราหัก ณ ที่จ่าย", "ภาษีที่หัก (บาท)", "รอบเงินเดือนที่นำไปรวม", "ผู้บันทึก", "บันทึกเมื่อ", "สถานะ"];
const rowCells = (r: SpecialExportRow): Array<string | number> => [r.no, r.paidOn, r.employeeCode, r.name, r.bank, r.account, r.typeLabel, r.reason, r.amount, r.taxRate, r.tax, r.round, r.recordedBy, r.recordedAt, r.status];

export function renderSpecialPaymentsXlsx(d: SpecialExport, generatedLabel: string): Buffer {
  const wb = XLSX.utils.book_new();
  const a1: Array<Array<string | number>> = [
    ["สรุปรอบจ่ายกรณีพิเศษ (จ่ายนอกรอบเงินเดือน) — ใช้ตรวจกับ statement ธนาคาร"], ["เดือน", d.yearMonth], ["ออกเอกสารเมื่อ", generatedLabel],
    ["รายการที่ยกเลิกแสดงไว้เพื่อตรวจสอบ แต่ไม่รวมในยอดรวม · ภาษีที่หักคิดตามที่ระบบนำเข้ารอบเงินเดือน (พนักงานกลุ่มหัก ณ ที่จ่าย)"], [], HEADER, ...d.rows.map(rowCells), [],
    ["", "", "", "", "", "", "", "รวมทั้งหมด (ไม่รวมที่ยกเลิก)", d.totals.amount, "", d.totals.tax],
    ...d.totals.byType.map((t) => ["", "", "", "", "", "", "", `${t.label} (${t.count} รายการ)`, t.amount] as Array<string | number>)
  ];
  const ws1 = XLSX.utils.aoa_to_sheet(a1);
  ws1["!cols"] = [6, 12, 12, 26, 14, 18, 14, 40, 18, 12, 14, 26, 18, 20, 24].map((wch) => ({ wch }));
  XLSX.utils.book_append_sheet(wb, ws1, "รายการ");
  const a2: Array<Array<string | number>> = [["สรุปรายคน"], [], ["รหัสพนักงาน", "ชื่อ-นามสกุล", "ธนาคาร", "เลขที่บัญชี", "จำนวนรายการ", "ยอดจ่ายรวม (บาท)", "ภาษีที่หักรวม (บาท)"],
    ...d.people.map((p) => [p.employeeCode, p.name, p.bank, p.account, p.count, p.amount, p.tax] as Array<string | number>), [], ["รวม", "", "", "", d.totals.count, d.totals.amount, d.totals.tax]];
  const ws2 = XLSX.utils.aoa_to_sheet(a2);
  ws2["!cols"] = [14, 28, 16, 18, 12, 18, 18].map((wch) => ({ wch }));
  XLSX.utils.book_append_sheet(wb, ws2, "สรุปรายคน");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

export function renderSpecialPaymentsCsv(d: SpecialExport): string {
  const esc = (v: string | number) => { const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [HEADER, ...d.rows.map(rowCells), [], ["", "", "", "", "", "", "", "รวม (ไม่รวมที่ยกเลิก)", d.totals.amount, "", d.totals.tax]];
  return "﻿" + lines.map((l) => l.map(esc).join(",")).join("\r\n") + "\r\n";
}
