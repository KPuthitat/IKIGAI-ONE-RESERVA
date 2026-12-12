// What a Thai (Kedmanee) keyboard types on the number keys, turned into its numeric meaning (owner 2026-12-12): ๐-๙ → 0-9, full-width digits → 0-9, ใ → ".", ม → ",".
export const NEEDS_FIX = /[๐-๙ใม０-９]/;
export const toAsciiNumber = (t: string): string => t
  .replace(/[๐-๙]/g, (c) => String("๐๑๒๓๔๕๖๗๘๙".indexOf(c)))
  .replace(/[０-９]/g, (c) => String(c.charCodeAt(0) - 0xff10))
  .replace(/ใ/g, ".").replace(/ม/g, ",");
