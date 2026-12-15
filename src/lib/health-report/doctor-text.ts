// The doctor's words of a report — ONE place for what the booklet prints, so the web page can never say something else (owner 2026-12-15:
// "คำอธิบายผลโดยแพทย์อยากให้ตรงกับในเล่ม"). Mirrors the boxes of template-pdf.ts page by page.
import type { Report, RSection } from "./report";

/** The lab's long English culture sentence: the booklet keeps the Thai meaning only. */
export const plainCulture = (t: string | null | undefined): string | null => {
  if (!t) return null;
  const th = t.match(/\((ไม่พบเชื้อก่อโรค[^)]*)\)/);
  return th ? th[1] : t;
};
/** A section's advice is printed only when it says something — the stock "all normal" line would just repeat the result. */
export const adviceIfAny = (rec: string | null | undefined) => (rec && !/^ผลอยู่ในเกณฑ์ปกติ ดูแลสุขภาพต่อเนื่อง/.test(rec.trim()) ? rec : null);

const lines = (...xs: Array<string | null | undefined>) => xs.flatMap((t) => (t ?? "").split(/\r?\n/)).map((x) => x.trim()).filter(Boolean);
const lastText = (s: RSection, code: string) => { const t = s.rows.find((r) => r.code === code)?.cells.at(-1)?.text; return t && t !== "-" ? t : null; };

/** What the booklet prints in the summary / advice boxes of one section (lines, one bullet each). Sections the booklet has no advice box for return none. */
export function sectionDoctorText(s: RSection): { summary: string[]; recommendation: string[] } {
  const n = s.note;
  switch (s.key) {
    case "general": case "cbc": case "ua": case "chem":
      return { summary: lines(n?.summary ? n.summary : s.lines.join("\n")), recommendation: [] };
    case "audio": case "vision": case "pft":
      return { summary: lines(n?.summary ? n.summary : s.lines.join("\n")), recommendation: lines(n?.recommendation) };
    case "cxr": return { summary: lines(n?.summary || lastText(s, "CXR_RESULT")), recommendation: lines(adviceIfAny(n?.recommendation)) };
    case "ecg": return { summary: lines(n?.summary || lastText(s, "ECG_RESULT")), recommendation: lines(adviceIfAny(n?.recommendation)) };
    case "stool": return { summary: lines(plainCulture(n?.summary || lastText(s, "ST_CULTURE"))), recommendation: lines(n?.recommendation) };
    case "cervical": return { summary: lines(n?.summary), recommendation: lines(n?.recommendation) };
    case "other": return { summary: lines(n?.summary ? n.summary : s.lines.join("\n")), recommendation: lines(n?.recommendation) };
    default: return { summary: [], recommendation: [] };
  }
}

/** The last page of the booklet: the doctor's interpretation and the occupational-medicine advice (the advice is "-" when empty). */
export function overallDoctorText(report: Report): { verdict: string | null; summary: string[]; recommendation: string[] } {
  const ov = report.summary.overall;
  return { verdict: ov.verdict, summary: lines(ov.summary), recommendation: lines(ov.recommendation) };
}
