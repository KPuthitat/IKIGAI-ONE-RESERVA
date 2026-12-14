// First drafts of the doctor's two boxes per section — "สรุปผล" and "คำแนะนำของแพทย์" — written by the system in the owner's style
// (owner 2026-12-14: "พวกนี้ผมให้กรอกแทนแพทย์ แล้วผมจะเข้าไปตรวจสอบ"). Plain Thai a lay reader understands, a numbered list when there is
// more than one point. Only boxes the doctor has left empty are drafted; he edits or replaces them before verifying.
import type { Report, RSection } from "./report";

export type DraftNote = { section: string; summary: string; recommendation: string };

const strip = (l: string) => l.replace(/^\s*\d+\.\s*/, "").replace(/^[-•]\s*/, "").trim();
const numbered = (xs: string[]) => (xs.length === 1 ? xs[0] : xs.map((x, i) => `${i + 1}. ${x}`).join("\n"));
const NORMAL_RE = /อยู่ในเกณฑ์ปกติ|ปกติ$|^ปกติ|ไม่พบพยาธิสภาพ|ไม่พบ|negative|normal/i;

/** The problems of one section: the system's own lines, else the out-of-range rows, else the text results. */
function problemsOf(s: RSection): string[] {
  const lines = s.lines.flatMap((l) => l.split("\n")).map(strip).filter(Boolean);
  // the physical-exam sentence already states the BMI; drop the bare BMI line then
  if (s.key === "general" && lines.some((l) => /^ตรวจร่างกาย.*ดัชนีมวลกาย/.test(l))) return lines.filter((l) => !/^ดัชนีมวลกาย [\d.]+ กก\./.test(l));
  if (lines.length) return lines;
  const flagged = s.rows.filter((r) => r.flagWord).map((r) => {
    const c = r.cells[r.cells.length - 1];
    return `${r.th || r.en} ${c?.text ?? ""}${r.unit ? ` ${r.unit}` : ""} ${r.flagWord}กว่าเกณฑ์`.replace(/\s+/g, " ").trim();
  });
  if (flagged.length) return flagged;
  const texts = s.rows.map((r) => r.cells[r.cells.length - 1]?.text ?? "").filter((t) => t && t !== "-" && /[ก-๙a-z]/i.test(t) && t.length > 6);
  return texts;
}

const has = (xs: string[], re: RegExp) => xs.some((x) => re.test(x));

/** Advice for one section, keyed off the wording of its problems. */
function adviceFor(key: string, probs: string[], allNormal: boolean): string[] {
  const out: string[] = [];
  const NORMAL_ADVICE = ["ผลอยู่ในเกณฑ์ปกติ ดูแลสุขภาพต่อเนื่อง และตรวจสุขภาพประจำปีตามรอบ"];
  if (key === "general") {
    if (has(probs, /น้ำหนักน้อย|ผอม/)) out.push("กินอาหารให้ครบ 3 มื้อ เพิ่มโปรตีน เช่น ไข่ นม เนื้อสัตว์ ตั้งเป้าให้ดัชนีมวลกายมากกว่า 18.5");
    if (has(probs, /น้ำหนักเกิน|อ้วน/)) out.push("ลดน้ำหนักร้อยละ 5 ถึง 10 ใน 6 เดือน ลดแป้ง น้ำหวาน ของทอด ออกกำลังกายอย่างน้อยสัปดาห์ละ 150 นาที");
    if (has(probs, /ความดัน/)) out.push("วัดความดันซ้ำหลังนั่งพัก 5 ถึง 10 นาที ลดอาหารเค็ม ถ้าเกิน 140/90 ซ้ำ ให้พบแพทย์");
    if (has(probs, /ชีพจร/)) out.push("ถ้าใจสั่น เหนื่อยง่าย หรือเจ็บหน้าอก ให้พบแพทย์");
  } else if (key === "cbc") {
    if (has(probs, /ธาลัสซีเมีย|ตัวเล็ก|ซีด|โลหิตจาง|เลือดจาง|ฮีโมโกลบิน|ธาตุเหล็ก/)) {
      out.push("กินอาหารที่มีธาตุเหล็ก เช่น เนื้อแดง ตับ ผักใบเขียว แล้วตรวจความสมบูรณ์ของเม็ดเลือดซ้ำใน 3 เดือน");
      out.push("ถ้าวางแผนมีบุตร ควรตรวจหาพาหะธาลัสซีเมีย");
    }
    if (has(probs, /เม็ดเลือดขาว|เกล็ดเลือด|อีโอซิโนฟิล|สัดส่วน/)) out.push("ตรวจความสมบูรณ์ของเม็ดเลือดซ้ำใน 1 ถึง 3 เดือน ถ้ามีไข้ เลือดออกง่าย หรือจ้ำเลือด ให้พบแพทย์");
  } else if (key === "ua") {
    if (has(probs, /เม็ดเลือดขาว|ไนไตรท์|ติดเชื้อ|อักเสบ/)) out.push("ถ้ามีปัสสาวะแสบขัด ปัสสาวะบ่อย ปวดท้องน้อย ให้พบแพทย์ ถ้าไม่มีอาการ ตรวจปัสสาวะซ้ำใน 2 ถึง 4 สัปดาห์ เก็บปัสสาวะช่วงกลาง และไม่ตรงกับช่วงมีประจำเดือน");
    if (has(probs, /เม็ดเลือดแดง|เลือดปน/)) out.push("ตรวจปัสสาวะซ้ำ ถ้ายังพบเม็ดเลือดแดงอยู่ ให้พบแพทย์เพื่อหาสาเหตุ");
    if (has(probs, /น้ำตาล|โปรตีน|คีโตน/)) out.push("ตรวจน้ำตาลในเลือดและการทำงานของไตร่วมด้วย");
    if (has(probs, /เข้มข้น|ดื่มน้ำ/)) out.push("ดื่มน้ำวันละ 2 ถึง 3 ลิตร ไม่กลั้นปัสสาวะ");
  } else if (key === "chem") {
    if (has(probs, /เบาหวาน/)) out.push("พบแพทย์ภายใน 2 สัปดาห์ เพื่อตรวจยืนยันเบาหวาน");
    else if (has(probs, /น้ำตาล/)) out.push("ลดน้ำหวาน ขนม แป้งขัดขาว ตรวจน้ำตาลซ้ำในปีหน้า");
    if (has(probs, /คอเลสเตอรอล|ไขมัน|ไตรกลีเซอไรด์/)) out.push("ลดของทอด ของมัน เบเกอรี เครื่องดื่มหวาน ออกกำลังกายสม่ำเสมอ ตรวจไขมันซ้ำใน 6 ถึง 12 เดือน");
    if (has(probs, /ยูริก/)) out.push("ลดเครื่องดื่มแอลกอฮอล์ เครื่องในสัตว์ อาหารทะเล ดื่มน้ำมาก ๆ ถ้าข้อปวด บวม แดง ร้อน ให้พบแพทย์");
    if (has(probs, /ตับ/)) out.push(has(probs, /1 เดือน|มาก/) ? "พบแพทย์ภายใน 1 เดือน งดเครื่องดื่มแอลกอฮอล์ และไม่ซื้อยาหรือสมุนไพรกินเอง" : "งดเครื่องดื่มแอลกอฮอล์ ไม่ซื้อยาหรือสมุนไพรกินเอง ตรวจการทำงานของตับซ้ำใน 3 ถึง 6 เดือน");
    if (has(probs, /ไต/)) out.push("ดื่มน้ำให้พอ หลีกเลี่ยงยาแก้ปวดกลุ่มเอ็นเสด ตรวจการทำงานของไตซ้ำ");
  } else if (key === "audio") {
    if (!allNormal) out.push("หลีกเลี่ยงเสียงดัง ใส่อุปกรณ์ป้องกันเสียงทุกครั้งในพื้นที่เสียงดัง ตรวจการได้ยินซ้ำปีละครั้ง");
  } else if (key === "vision") {
    if (!allNormal) out.push("พบจักษุแพทย์หรือวัดสายตาเพื่อตัดแว่น ถ้างานต้องใช้สายตามาก ให้พักสายตาทุก 1 ชั่วโมง");
  } else if (key === "pft") {
    if (!allNormal) out.push("งดสูบบุหรี่ ใส่หน้ากากป้องกันฝุ่นหรือสารเคมีขณะทำงาน พบแพทย์เพื่อตรวจเพิ่มเติม");
  } else if (!allNormal) {
    out.push("ปรึกษาแพทย์เพื่อตรวจเพิ่มเติม");
  }
  if (out.length) return out;
  return allNormal ? NORMAL_ADVICE : ["ติดตามผลในการตรวจสุขภาพครั้งถัดไป"];
}

/** Drafts for every section of a report that has a result. */
export function draftSectionNotes(report: Report): DraftNote[] {
  const out: DraftNote[] = [];
  for (const s of report.sections) {
    if (!s.rows.some((r) => (r.cells[r.cells.length - 1]?.text ?? "-") !== "-")) continue;   // nothing recorded in this section
    const probs = problemsOf(s);
    const abnormalRows = s.rows.some((r) => r.flagWord);
    const allNormal = !abnormalRows && (probs.length === 0 || probs.every((p) => NORMAL_RE.test(p) && !/ควร|สูง|ต่ำ|เกิน|น้อย|ลดลง|ผิดปกติ|อ้วน|ผอม|จาง|พบ.*ปัสสาวะ/.test(p)));
    const summary = probs.length ? numbered(probs) : "ผลอยู่ในเกณฑ์ปกติ";
    out.push({ section: s.key, summary, recommendation: numbered(adviceFor(s.key, probs, allNormal)) });
  }
  return out;
}
