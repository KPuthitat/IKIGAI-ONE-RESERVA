// What a Thai (Kedmanee) keyboard types on the number keys, turned into its numeric meaning (owner 2026-12-12): ๐-๙ → 0-9, full-width digits → 0-9, ใ → ".", ม → ",".
export const NEEDS_FIX = /[๐-๙ใม０-９]/;
export const toAsciiNumber = (t: string): string => t
  .replace(/[๐-๙]/g, (c) => String("๐๑๒๓๔๕๖๗๘๙".indexOf(c)))
  .replace(/[０-９]/g, (c) => String(c.charCodeAt(0) - 0xff10))
  .replace(/ใ/g, ".").replace(/ม/g, ",");

/** The number a key stands for, decided by the PHYSICAL key (KeyboardEvent.code), so it is right whatever keyboard language is active (owner 2026-12-14):
 *  the digit row and numpad give 0-9; "." and "," keys give . and , only in a decimal field; "-" only in type=number. null = leave the key alone. */
export function numericKeyFor(code: string, key: string, shift: boolean, mode: { decimal: boolean; signed: boolean }): string | null {
  if (shift) return null;
  const d = /^Digit([0-9])$/.exec(code);
  let ch: string | null = d ? d[1] : null;
  if (ch == null && mode.decimal && code === "Period") ch = ".";
  if (ch == null && mode.decimal && code === "Comma") ch = ",";
  if (ch == null && mode.signed && code === "Minus") ch = "-";
  return ch != null && key !== ch ? ch : null;
}
