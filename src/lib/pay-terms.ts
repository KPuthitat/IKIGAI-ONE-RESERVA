// How a purchase is paid (owner 2026-12-12): chosen on the PR (defaulted from the vendor's terms), shown on the PO, and used to pre-fill the payment part of
// the goods receipt so the ACCOUNTA expense lands as paid / on credit / on the pay cycle without retyping.
export type PayTerms = "advance" | "cod" | "credit" | "cycle";
export const PAY_TERMS: Array<{ key: PayTerms; label: string; hint: string }> = [
  { key: "advance", label: "จ่ายล่วงหน้า (จ่ายแล้ว)", hint: "โอน/จ่ายก่อนของมาถึง" },
  { key: "cod", label: "จ่ายเมื่อรับของ (COD)", hint: "จ่ายวันที่รับของ" },
  { key: "credit", label: "เครดิต (กี่วัน)", hint: "ครบกำหนดนับจากวันที่ในบิล" },
  { key: "cycle", label: "จ่ายตามรอบของผู้ขาย", hint: "รวมจ่ายในรอบจ่ายถัดไป" }
];
export const isPayTerms = (v: unknown): v is PayTerms => v === "advance" || v === "cod" || v === "credit" || v === "cycle";
export const payTermsLabel = (t: PayTerms | null | undefined, days?: number | null): string =>
  t == null ? "" : t === "credit" ? `เครดิต ${days ?? 0} วัน` : (PAY_TERMS.find((p) => p.key === t)?.label ?? "");
/** The invoice date + N days, as YYYY-MM-DD. */
export function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10);
}
/** The default for a vendor from its master record: credit days > 0 → credit, otherwise none (the person chooses). */
export const defaultTermsFor = (creditDays: number | null | undefined): { terms: PayTerms | null; days: number } =>
  creditDays && creditDays > 0 ? { terms: "credit", days: creditDays } : { terms: null, days: 0 };
