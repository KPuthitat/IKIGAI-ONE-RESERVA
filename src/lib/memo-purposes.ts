// Why a memo is sent — pure (no database), shared by the server and the browser.
export type MemoPurpose = "approve" | "comment" | "info" | "other";
export const MEMO_PURPOSES: Array<{ key: MemoPurpose; th: string; en: string }> = [
  { key: "approve", th: "เพื่ออนุมัติ / ลงนาม", en: "For your approval / signature" },
  { key: "info", th: "เพื่อทราบ", en: "For your information" },
  { key: "comment", th: "เพื่อพิจารณาให้ความเห็น", en: "For your comments" },
  { key: "other", th: "อื่น ๆ เพื่อดำเนินการ", en: "Other" }
];
