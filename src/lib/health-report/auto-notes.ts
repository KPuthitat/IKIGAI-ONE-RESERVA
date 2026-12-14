// First drafts of the doctor's two boxes per section — "สรุปผล" and "คำแนะนำของแพทย์" — written by the system in the owner's style
// (owner 2026-12-14: "พวกนี้ผมให้กรอกแทนแพทย์ แล้วผมจะเข้าไปตรวจสอบ"). Plain Thai a lay reader understands, a numbered list when there is
// more than one point. Only boxes the doctor has left empty are drafted; he edits or replaces them before verifying.
import type { Report, RRow, RSection } from "./report";

export type DraftNote = { section: string; summary: string; recommendation: string };

const strip = (l: string) => l.replace(/^\s*\d+\.\s*/, "").replace(/^[-•]\s*/, "").trim();
const numbered = (xs: string[]) => (xs.length === 1 ? xs[0] : xs.map((x, i) => `${i + 1}. ${x}`).join("\n"));
const last = (r: RRow) => r.cells[r.cells.length - 1]?.text ?? "-";
const NORMAL_ADVICE = "ผลอยู่ในเกณฑ์ปกติ ดูแลสุขภาพต่อเนื่อง และตรวจสุขภาพประจำปีตามรอบ";
const NOT_DONE_RE = /ไม่ได้มารับการตรวจ|ไม่ได้ตรวจ|ไม่ได้รับการตรวจ/;

/** The problems of one section: the system's own lines, else the out-of-range rows, else the text results (with their names). */
function problemsOf(s: RSection): string[] {
  const lines = s.lines.flatMap((l) => l.split("\n")).map(strip).filter(Boolean);
  // the physical-exam sentence already states the BMI; drop the bare BMI line then
  if (s.key === "general" && lines.some((l) => /^ตรวจร่างกาย.*ดัชนีมวลกาย/.test(l))) return lines.filter((l) => !/^ดัชนีมวลกาย [\d.]+ กก\./.test(l));
  if (lines.length) return lines;
  const flagged = s.rows.filter((r) => r.flagWord).map((r) => `${r.th || r.en} ${last(r)}${r.unit ? ` ${r.unit}` : ""} ${r.flagWord === "ผิดปกติ" ? "ผิดปกติ" : `${r.flagWord}กว่าเกณฑ์`}`.replace(/\s+/g, " ").trim());
  if (flagged.length) return flagged;
  const texts = s.rows.filter((r) => last(r) !== "-" && /[ก-๙a-z]/i.test(last(r)));
  if (texts.length === 1 && last(texts[0]).length > 12) return [last(texts[0])];   // one sentence result (chest X-ray, ECG, culture)
  if (s.key === "other") return texts.map((r) => `${r.th || r.en}: ${last(r)}`);   // e.g. the hepatitis tests, named one by one
  return ["ผลอยู่ในเกณฑ์ปกติ"];
}

/** Is the section's own wording a plain "all normal"? */
const isNormalSentence = (probs: string[]) =>
  probs.length === 1 && /อยู่ในเกณฑ์ปกติ$|^ปกติ$|ไม่พบพยาธิสภาพ|ปกติ ไม่พบ/.test(probs[0]) && !/สูง|ต่ำ|เกิน|น้อยกว่า|อ้วน|ผิดปกติ/.test(probs[0]);

function adviceFor(s: RSection, probs: string[]): string[] {
  const out: string[] = [];
  const key = s.key;
  const text = probs.join(" ");
  if (NOT_DONE_RE.test(text)) return ["ไม่ได้รับการตรวจรายการนี้ ถ้าต้องการตรวจ ติดต่อคลินิกได้"];
  if (key === "general") {
    if (/น้ำหนักน้อยกว่าเกณฑ์/.test(text)) out.push("กินอาหารให้ครบ 3 มื้อ เพิ่มโปรตีน เช่น ไข่ นม เนื้อสัตว์ ตั้งเป้าให้ดัชนีมวลกายมากกว่า 18.5");
    if (/น้ำหนักเกินเกณฑ์|อ้วนระดับ/.test(text)) out.push("ลดน้ำหนักร้อยละ 5 ถึง 10 ใน 6 เดือน ลดแป้ง น้ำหวาน ของทอด ออกกำลังกายอย่างน้อยสัปดาห์ละ 150 นาที");
    if (/ความดันโลหิตสูง/.test(text)) out.push("วัดความดันซ้ำหลังนั่งพัก 5 ถึง 10 นาที ลดอาหารเค็ม ถ้าเกิน 140/90 ซ้ำ ให้พบแพทย์");
    else if (/ความดันโลหิตค่อนข้างสูง/.test(text)) out.push("ลดอาหารเค็ม ออกกำลังกาย และวัดความดันซ้ำเป็นระยะ");
    if (/ชีพจร(เร็ว|ช้า)กว่าปกติ/.test(text)) out.push("วัดชีพจรซ้ำหลังนั่งพัก ถ้าใจสั่น เหนื่อยง่าย หน้ามืด หรือเจ็บหน้าอก ให้พบแพทย์");
    if (/ผิดปกติบางระบบ/.test(text)) out.push("ปรึกษาแพทย์เรื่องความผิดปกติที่ตรวจพบ");
  } else if (key === "cbc") {
    if (/ธาลัสซีเมีย|ขนาดเล็ก|ตัวเล็ก|ซีด|โลหิตจาง|เลือดจาง|ธาตุเหล็ก/.test(text)) {
      out.push("กินอาหารที่มีธาตุเหล็ก เช่น เนื้อแดง ตับ ผักใบเขียว แล้วตรวจความสมบูรณ์ของเม็ดเลือดซ้ำใน 3 เดือน");
      out.push("ถ้าวางแผนมีบุตร ควรตรวจหาพาหะธาลัสซีเมีย");
    }
    if (/เม็ดเลือดขาว|เกล็ดเลือด|อีโอซิโนฟิล|สัดส่วน/.test(text)) out.push("ตรวจความสมบูรณ์ของเม็ดเลือดซ้ำใน 1 ถึง 3 เดือน ถ้ามีไข้ เลือดออกง่าย หรือมีจ้ำเลือด ให้พบแพทย์");
  } else if (key === "ua") {
    if (/เม็ดเลือดขาว|ไนไตรท์/.test(text)) out.push("ถ้ามีปัสสาวะแสบขัด ปัสสาวะบ่อย ปวดท้องน้อย ให้พบแพทย์ ถ้าไม่มีอาการ ตรวจปัสสาวะซ้ำใน 2 ถึง 4 สัปดาห์ เก็บปัสสาวะช่วงกลาง และไม่ตรงกับช่วงมีประจำเดือน");
    if (/เลือดในปัสสาวะ|เม็ดเลือดแดง/.test(text)) out.push("ตรวจปัสสาวะซ้ำ ถ้ายังพบเลือดอยู่ ให้พบแพทย์เพื่อหาสาเหตุ");
    if (/โปรตีนในปัสสาวะ/.test(text)) out.push("ตรวจปัสสาวะซ้ำ ถ้ายังพบโปรตีน ให้ตรวจการทำงานของไตเพิ่ม");
    if (/น้ำตาลในปัสสาวะ/.test(text)) out.push("ตรวจระดับน้ำตาลในเลือดเพิ่ม");
    if (/คีโตน/.test(text)) out.push("กินอาหารให้ตรงเวลา ไม่อดอาหารนาน และดื่มน้ำให้พอ");
    if (/บิลิรูบิน|ยูโรบิลิโนเจน/.test(text)) out.push("ผลบิลิรูบินในปัสสาวะอาจเป็นผลบวกปลอมจากแถบตรวจ ไม่จำเป็นต้องตรวจซ้ำเฉพาะเรื่องนี้ ถ้ามีตัวเหลือง ตาเหลือง ปัสสาวะสีเข้มเหมือนชา หรืออุจจาระสีซีด ให้พบแพทย์");
    if (/เข้มข้น/.test(text)) out.push("ดื่มน้ำวันละ 2 ถึง 3 ลิตร ไม่กลั้นปัสสาวะ");
  } else if (key === "chem") {
    const H = (re: RegExp, not?: RegExp) => probs.some((p) => re.test(p) && !(not && not.test(p)));
    const hdl = /ไขมันดี|เอชดีแอล|HDL/i;
    if (H(/ระดับเบาหวาน/)) out.push("พบแพทย์ภายใน 2 สัปดาห์ เพื่อตรวจยืนยันเบาหวาน");
    else if (H(/น้ำตาล.*สูง/)) out.push("ลดน้ำหวาน ขนม แป้งขัดขาว ออกกำลังกาย ตรวจน้ำตาลซ้ำในปีหน้า");
    if (H(/น้ำตาล.*ต่ำ/)) out.push("กินอาหารให้ตรงเวลา ไม่อดอาหารนาน ถ้าใจสั่น เหงื่อออก หรือหน้ามืดเวลาหิว ให้พบแพทย์");
    if (H(/คอเลสเตอรอล|ไขมันไม่ดี|แอลดีแอล|LDL|ไตรกลีเซอไรด์|ไขมันในเลือดสูง/i, hdl)) out.push("ลดของทอด ของมัน เบเกอรี เครื่องดื่มหวาน ออกกำลังกายสม่ำเสมอ ตรวจไขมันซ้ำใน 6 ถึง 12 เดือน");
    else if (H(hdl)) out.push("ออกกำลังกายสม่ำเสมออย่างน้อยสัปดาห์ละ 150 นาที งดสูบบุหรี่");
    if (H(/ยูริก/)) out.push("ลดเครื่องดื่มแอลกอฮอล์ เครื่องในสัตว์ อาหารทะเล ดื่มน้ำมาก ๆ ถ้าข้อปวด บวม แดง ร้อน ให้พบแพทย์");
    if (H(/ตับ|AST|ALT|เอนไซม์/i)) out.push(H(/1 เดือน|3 เท่า/) ? "พบแพทย์ภายใน 1 เดือน งดเครื่องดื่มแอลกอฮอล์ และไม่ซื้อยาหรือสมุนไพรกินเอง" : "งดเครื่องดื่มแอลกอฮอล์ ไม่ซื้อยาหรือสมุนไพรกินเอง ตรวจการทำงานของตับซ้ำใน 3 ถึง 6 เดือน");
    if (H(/การทำงานของไต|ครีเอตินิน|ยูเรีย/)) out.push("ดื่มน้ำให้พอ หลีกเลี่ยงยาแก้ปวดกลุ่มเอ็นเสด ตรวจการทำงานของไตซ้ำ");
    if (H(/โปรตีน.*ต่ำ|อัลบูมิน/)) out.push("กินอาหารให้ครบ 5 หมู่ เพิ่มโปรตีน");
  } else if (key === "audio") {
    if (/ลดลง/.test(text)) out.push("หลีกเลี่ยงเสียงดัง ใส่อุปกรณ์ป้องกันเสียงทุกครั้งในพื้นที่เสียงดัง ตรวจการได้ยินซ้ำปีละครั้ง");
  } else if (key === "vision") {
    if (s.rows.some((r) => r.flagWord)) out.push("วัดสายตาหรือพบจักษุแพทย์ ถ้างานต้องใช้สายตามาก ให้พักสายตาทุก 1 ชั่วโมง");
  } else if (key === "pft") {
    if (/ผิดปกติ|จำกัด|อุดกั้น|ลดลง/.test(text)) out.push("งดสูบบุหรี่ ใส่หน้ากากป้องกันฝุ่นหรือสารเคมีขณะทำงาน พบแพทย์เพื่อตรวจเพิ่มเติม");
  } else if (key === "other") {
    const val = (c: string) => s.rows.filter((r) => r.code === c).map(last).join(" ");
    const pos = (c: string) => /pos|reactive|บวก/i.test(val(c)) && !/non-?reactive|neg/i.test(val(c));
    const neg = (c: string) => /neg|non-?reactive|ลบ/i.test(val(c));
    if (pos("HBSAG")) out.push("พบเชื้อไวรัสตับอักเสบบี ควรพบแพทย์เพื่อตรวจการทำงานของตับและติดตามต่อเนื่อง");
    if (pos("HAV_IGM")) out.push("อาจมีการติดเชื้อไวรัสตับอักเสบเอระยะเฉียบพลัน ควรพบแพทย์");
    if (neg("ANTI_HBS") || neg("HBSAB")) out.push("ยังไม่มีภูมิคุ้มกันไวรัสตับอักเสบบี แนะนำฉีดวัคซีน");
    if ((neg("HAV_IGG") || neg("HAV_TOTAL")) && !pos("HAV_IGG") && !pos("HAV_TOTAL")) out.push("ยังไม่มีภูมิคุ้มกันไวรัสตับอักเสบเอ โดยเฉพาะผู้ที่ทำงานสัมผัสอาหาร แนะนำฉีดวัคซีน");
    if (pos("HAV_IGG") || pos("HAV_TOTAL")) out.push("มีภูมิคุ้มกันไวรัสตับอักเสบเอแล้ว ไม่ต้องฉีดวัคซีน");
    if (!out.length && s.rows.some((r) => r.flagWord)) out.push("ปรึกษาแพทย์เพื่อตรวจเพิ่มเติม");
  } else {
    if (!/ปกติ|ไม่พบ|negative/i.test(text)) out.push("พบแพทย์เพื่อตรวจเพิ่มเติม");
  }
  return out.length ? out : [NORMAL_ADVICE];
}

/** Drafts for every section of a report that has a result. */
export function draftSectionNotes(report: Report): DraftNote[] {
  const out: DraftNote[] = [];
  for (const s of report.sections) {
    if (!s.rows.some((r) => last(r) !== "-")) continue;   // nothing recorded in this section
    const probs = problemsOf(s);
    const summary = probs.length ? numbered(probs) : "ผลอยู่ในเกณฑ์ปกติ";
    const advice = isNormalSentence(probs) && s.key !== "general" ? [NORMAL_ADVICE] : adviceFor(s, probs);
    out.push({ section: s.key, summary, recommendation: numbered(advice) });
  }
  return out;
}
