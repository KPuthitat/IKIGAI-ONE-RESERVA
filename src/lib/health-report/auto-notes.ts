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
  if (s.key === "other") return otherFindings(s);
  const flagged = s.rows.filter((r) => r.flagWord).map((r) => `${r.th || r.en} ${last(r)}${r.unit ? ` ${r.unit}` : ""} ${r.flagWord === "ผิดปกติ" ? "ผิดปกติ" : `${r.flagWord}กว่าเกณฑ์`}`.replace(/\s+/g, " ").trim());
  if (flagged.length) return flagged;
  const texts = s.rows.filter((r) => last(r) !== "-" && /[ก-๙a-z]/i.test(last(r)));
  if (texts.length === 1 && last(texts[0]).length > 12) return [last(texts[0])];   // one sentence result (chest X-ray, ECG, culture)
  if (s.key === "other") return otherFindings(s);
  return ["ผลอยู่ในเกณฑ์ปกติ"];
}

/** The other-lab section in words, not the values again (owner 2026-12-14: "มีในช่องอยู่แล้ว ลงมาทำไม"). */
function otherFindings(s: RSection): string[] {
  const v = (c: string) => s.rows.filter((r) => r.code === c).map(last).join(" ");
  const has = (c: string) => s.rows.some((r) => r.code === c && last(r) !== "-");
  const pos = (c: string) => /pos|reactive|บวก/i.test(v(c)) && !/non-?reactive|neg/i.test(v(c));
  const out: string[] = [];
  if (has("HAV_IGM") && pos("HAV_IGM")) out.push("อาจมีการติดเชื้อไวรัสตับอักเสบเอระยะเฉียบพลัน");
  if (has("HAV_IGG") || has("HAV_TOTAL")) out.push(pos("HAV_IGG") || pos("HAV_TOTAL") ? "มีภูมิคุ้มกันไวรัสตับอักเสบเอแล้ว" : "ยังไม่มีภูมิคุ้มกันไวรัสตับอักเสบเอ");
  if (has("HBSAG")) out.push(pos("HBSAG") ? "พบเชื้อไวรัสตับอักเสบบี" : "ไม่พบเชื้อไวรัสตับอักเสบบี");
  if (has("ANTI_HBS")) out.push(pos("ANTI_HBS") ? "มีภูมิคุ้มกันไวรัสตับอักเสบบีแล้ว" : "ยังไม่มีภูมิคุ้มกันไวรัสตับอักเสบบี");
  const named = new Set(["HAV_IGM", "HAV_IGG", "HAV_TOTAL", "HBSAG", "ANTI_HBS"]);
  for (const r of s.rows) if (!named.has(r.code) && r.flagWord) out.push(`${r.th || r.en} ${r.flagWord === "ผิดปกติ" ? "ผิดปกติ" : `${r.flagWord}กว่าเกณฑ์`}`);
  return out.length ? out : ["ผลอยู่ในเกณฑ์ปกติ"];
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
    if (/น้ำหนักน้อยกว่าเกณฑ์/.test(text)) out.push("รับประทานอาหารให้เพียงพอ เพิ่มโปรตีน เช่น ไข่ นม เนื้อสัตว์ ตั้งเป้าให้ดัชนีมวลกายตั้งแต่ 18.5 kg/m² ขึ้นไป");
    if (/น้ำหนักเกินเกณฑ์|อ้วนระดับ/.test(text)) out.push("ลดน้ำหนักร้อยละ 5 ถึง 10 ใน 6 เดือน ลดแป้ง น้ำหวาน ของทอด ออกกำลังกายอย่างน้อยสัปดาห์ละ 150 นาที");
    if (/ความดันโลหิตสูง/.test(text)) out.push("วัดความดันซ้ำหลังนั่งพัก 5 ถึง 10 นาที ลดอาหารเค็ม ถ้าเกิน 140/90 ซ้ำ ให้พบแพทย์");
    else if (/ความดันโลหิตค่อนข้างสูง/.test(text)) out.push("ลดอาหารเค็ม ออกกำลังกาย และวัดความดันซ้ำเป็นระยะ");
    if (/ชีพจร(เร็ว|ช้า)กว่าปกติ/.test(text)) out.push("วัดชีพจรซ้ำหลังนั่งพัก ถ้าใจสั่น เหนื่อยง่าย หน้ามืด หรือเจ็บหน้าอก ให้พบแพทย์");
    if (/ผิดปกติบางระบบ/.test(text)) out.push("ปรึกษาแพทย์เรื่องความผิดปกติที่ตรวจพบ");
  } else if (key === "cbc") {
    const t = probs.filter((p) => !/:\s*ปกติ$/.test(p)).join(" ");   // the three-line summary: only the lines that are not "ปกติ"
    if (/ธาลัสซีเมีย|ขนาดเล็ก|ตัวเล็ก|ซีด|โลหิตจาง|เลือดจาง|ธาตุเหล็ก/.test(t)) {
      out.push("รับประทานอาหารที่มีธาตุเหล็ก เช่น เนื้อแดง ตับ ผักใบเขียว แล้วตรวจความสมบูรณ์ของเม็ดเลือดซ้ำใน 3 เดือน");
      out.push("ถ้าวางแผนมีบุตร ควรตรวจหาพาหะธาลัสซีเมีย");
    }
    if (/^(เม็ดเลือดขาว|เกล็ดเลือด):\s*(สูง|ต่ำ)/m.test(probs.join("\n"))) out.push("ตรวจความสมบูรณ์ของเม็ดเลือดซ้ำใน 1 ถึง 3 เดือน ถ้ามีไข้ เลือดออกง่าย หรือมีจ้ำเลือด ให้พบแพทย์");
    else if (/ภูมิแพ้/.test(t)) out.push("ถ้ามีอาการภูมิแพ้ เช่น จาม คัน ผื่น ปรึกษาแพทย์ ล้างมือก่อนรับประทานอาหาร และรับประทานอาหารที่ปรุงสุก");
  } else if (key === "ua") {
    if (/เม็ดเลือดขาว|ไนไตรท์/.test(text)) out.push("ถ้ามีปัสสาวะแสบขัด ปัสสาวะบ่อย ปวดท้องน้อย ให้พบแพทย์ ถ้าไม่มีอาการ ตรวจปัสสาวะซ้ำใน 2 ถึง 4 สัปดาห์ เก็บปัสสาวะช่วงกลาง และไม่ตรงกับช่วงมีประจำเดือน");
    if (/เลือดในปัสสาวะ|เม็ดเลือดแดง/.test(text)) out.push("ตรวจปัสสาวะซ้ำ ถ้ายังพบเลือดอยู่ ให้พบแพทย์เพื่อหาสาเหตุ");
    if (/โปรตีนในปัสสาวะ/.test(text)) out.push("ตรวจปัสสาวะซ้ำ ถ้ายังพบโปรตีน ให้ตรวจการทำงานของไตเพิ่ม");
    if (/น้ำตาลในปัสสาวะ/.test(text)) out.push("ตรวจระดับน้ำตาลในเลือดเพิ่ม");
    if (/คีโตน/.test(text)) out.push("รับประทานอาหารให้ตรงเวลา ไม่อดอาหารนาน และดื่มน้ำให้พอ");
    if (/บิลิรูบิน|ยูโรบิลิโนเจน/.test(text)) out.push("ผลบิลิรูบินในปัสสาวะไม่จำเป็นต้องตรวจซ้ำเฉพาะเรื่องนี้ ถ้ามีอาการตัวเหลือง ตาเหลือง ปัสสาวะสีเข้มเหมือนชา หรืออุจจาระสีซีด ให้พบแพทย์");
    if (/เข้มข้น/.test(text)) out.push("ดื่มน้ำวันละ 2 ถึง 3 ลิตร ไม่กลั้นปัสสาวะ");
  } else if (key === "chem") {
    const H = (re: RegExp, not?: RegExp) => probs.some((p) => re.test(p) && !(not && not.test(p)));
    const hdl = /ไขมัน(ชนิด)?ดี|เอชดีแอล|HDL/i;
    if (H(/ระดับเบาหวาน|เกณฑ์เบาหวาน/)) out.push("พบแพทย์ภายใน 2 สัปดาห์ เพื่อตรวจยืนยันเบาหวาน");
    else if (H(/น้ำตาล.*สูง/)) out.push("ลดน้ำหวาน ขนม แป้งขัดขาว ออกกำลังกาย ตรวจน้ำตาลซ้ำในปีหน้า");
    if (H(/น้ำตาล.*ต่ำ/)) out.push("รับประทานอาหารให้ตรงเวลา ไม่อดอาหารนาน ถ้าใจสั่น เหงื่อออก หรือหน้ามืดเวลาหิว ให้พบแพทย์");
    if (H(/คอเลสเตอรอล|ไขมัน(ชนิด)?ไม่ดี|แอลดีแอล|LDL|ไตรกลีเซอไรด์|ไขมันในเลือดสูง/i, hdl)) out.push("ลดของทอด ของมัน เบเกอรี เครื่องดื่มหวาน ออกกำลังกายสม่ำเสมอ ตรวจระดับไขมันซ้ำใน 6 ถึง 12 เดือน");
    else if (H(hdl)) out.push("ออกกำลังกายสม่ำเสมออย่างน้อยสัปดาห์ละ 150 นาที งดสูบบุหรี่");
    if (H(/ยูริก/)) out.push("ลดเครื่องดื่มแอลกอฮอล์ เครื่องในสัตว์ อาหารทะเล ดื่มน้ำมาก ๆ ถ้าข้อปวด บวม แดง ร้อน ให้พบแพทย์");
    if (H(/ตับ|AST|ALT|เอนไซม์/i)) out.push(H(/1 เดือน|3 เท่า/) ? "พบแพทย์ภายใน 1 เดือน งดเครื่องดื่มแอลกอฮอล์ และงดซื้อยา สมุนไพร หรืออาหารเสริมรับประทานเอง" : "งดเครื่องดื่มแอลกอฮอล์ งดซื้อยา สมุนไพร หรืออาหารเสริมรับประทานเอง ตรวจการทำงานของตับซ้ำใน 3 ถึง 6 เดือน");
    if (H(/การทำงานของไต|ครีเอตินิน|ยูเรีย/)) out.push("ดื่มน้ำให้พอ หลีกเลี่ยงยาแก้ปวดกลุ่มเอ็นเสด ตรวจการทำงานของไตซ้ำ");
    if (H(/โปรตีน.*ต่ำ|อัลบูมิน/)) out.push("รับประทานอาหารให้ครบ 5 หมู่ เพิ่มโปรตีน");
  } else if (key === "audio") {
    if (/ลดลง/.test(text)) out.push("หลีกเลี่ยงเสียงดัง ใส่อุปกรณ์ป้องกันเสียงทุกครั้งในพื้นที่เสียงดัง ตรวจการได้ยินซ้ำปีละครั้ง");
  } else if (key === "vision") {
    if (s.rows.some((r) => r.flagWord)) out.push("วัดสายตาหรือพบจักษุแพทย์ ถ้างานต้องใช้สายตามาก ให้พักสายตาทุก 1 ชั่วโมง");
  } else if (key === "pft") {
    if (/ผิดปกติ|จำกัด|อุดกั้น|ลดลง/.test(text)) out.push("งดสูบบุหรี่ ใส่หน้ากากป้องกันฝุ่นหรือสารเคมีขณะทำงาน พบแพทย์เพื่อตรวจเพิ่มเติม");
  } else if (key === "other") {
    if (/ระยะเฉียบพลัน/.test(text)) out.push("ควรพบแพทย์เพื่อตรวจการทำงานของตับ");
    if (/พบเชื้อไวรัสตับอักเสบบี/.test(text) && !/ไม่พบเชื้อไวรัสตับอักเสบบี/.test(text)) out.push("ควรพบแพทย์เพื่อตรวจการทำงานของตับและติดตามต่อเนื่อง");
    if (/ยังไม่มีภูมิคุ้มกันไวรัสตับอักเสบเอ/.test(text)) out.push("แนะนำฉีดวัคซีนไวรัสตับอักเสบเอ โดยเฉพาะผู้ที่ทำงานสัมผัสอาหาร");
    if (/ยังไม่มีภูมิคุ้มกันไวรัสตับอักเสบบี/.test(text)) out.push("แนะนำฉีดวัคซีนไวรัสตับอักเสบบี");
    if (!out.length && /ผิดปกติ|กว่าเกณฑ์/.test(text)) out.push("ปรึกษาแพทย์เพื่อตรวจเพิ่มเติม");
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

/** The doctor's overall page (หน้า 18) from the section drafts: every finding that is not normal, the advice once each,
 *  and the verdict (owner 2026-12-14: "หน้าว่างนี้เอาไว้ลง ความเห็นแพทย์ภาพรวม สรุปทุกรายการตรวจ"). */
export function draftOverall(notes: DraftNote[]): { summary: string; recommendation: string; verdict: "normal" | "follow_up" | "abnormal" } {
  const finds: string[] = [];
  const recs: string[] = [];
  const isNormal = (l: string) => /:\s*ปกติ$|^ผลอยู่ในเกณฑ์ปกติ|อยู่ในเกณฑ์ปกติ$|^ผลตรวจ.*ปกติ$|ไม่พบพยาธิสภาพ|^ไม่พบเชื้อ|^มีภูมิคุ้มกัน|ไม่ได้มารับการตรวจ|ไม่ได้ตรวจ|ไม่พบเชื้อก่อโรค|no enteropathogenic|ไม่น่ากังวล/i.test(l);
  for (const n of notes) {
    for (const raw of n.summary.split("\n").map(strip).filter(Boolean)) {
      let l = raw;
      if (n.section === "general") {
        const bmiM = l.match(/ดัชนีมวลกาย ([\d.]+) กิโลกรัมต่อตารางเมตร (น้ำหนักน้อยกว่าเกณฑ์|น้ำหนักเกินเกณฑ์|อยู่ในเกณฑ์(?:ภาวะ)?อ้วนระดับ \d)/);
        if (bmiM) finds.push(`${bmiM[2].replace("อยู่ในเกณฑ์", "")} (ดัชนีมวลกาย ${bmiM[1]} kg/m²)`);
        const bp = l.match(/ความดันโลหิต(ค่อนข้างสูง|สูงระดับ \d|สูงมาก)/); if (bp) finds.push(bp[0]);
        const pr = l.match(/ชีพจร(เร็ว|ช้า)กว่าปกติ/); if (pr) finds.push(pr[0]);
        if (/ผิดปกติบางระบบ/.test(l)) finds.push("ตรวจร่างกายพบความผิดปกติบางระบบ");
        continue;
      }
      if (isNormal(l)) continue;
      l = l.replace(/^(เม็ดเลือดแดง|เม็ดเลือดขาว|เกล็ดเลือด):\s*/, "$1 ").split(/ ควร| เสี่ยงต่อ/)[0].trim();
      if (l && !finds.includes(l)) finds.push(l);
    }
    for (const r of n.recommendation.split("\n").map(strip).filter(Boolean)) if (!/^ผลอยู่ในเกณฑ์ปกติ|^ไม่ได้รับการตรวจ/.test(r) && !recs.includes(r)) recs.push(r);
  }
  const all = finds.join(" ") + " " + recs.join(" ");
  const verdict = !finds.length ? "normal" : /พบแพทย์ภายใน|ระดับเบาหวาน|เกณฑ์เบาหวาน|สูงมาก|สูงระดับ 2|พบเชื้อไวรัสตับอักเสบบี(?!.*ไม่)/.test(all) ? "abnormal" : "follow_up";
  const summary = finds.length ? numbered(finds) : "ผลการตรวจสุขภาพโดยรวมอยู่ในเกณฑ์ปกติ";
  recs.push(recs.length ? "ทำงานได้ตามปกติ" : "ดูแลสุขภาพต่อเนื่อง และตรวจสุขภาพประจำปีตามรอบ ทำงานได้ตามปกติ");
  return { summary, recommendation: numbered(recs), verdict };
}
