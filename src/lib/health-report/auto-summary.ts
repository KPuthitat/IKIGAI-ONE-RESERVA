/**
 * A first draft of the doctor's summary for the blood count, urine and blood chemistry boxes (owner 2026-12-11: "ระบบช่วยเขียนเลย
 * สวมบทบาทเป็นผม ผมจะเชคให้"). Written the way the owner writes: a numbered problem list ("1. … 2. …"), plain Thai a layperson
 * understands, the value in brackets where it helps, never prose. It is only a draft: the moment the doctor writes his own summary
 * for a section, his text replaces this one (see report.ts).
 *
 * Reads only the current year's cell of each row: its flag (high / low / abnormal) and its printed text. Nothing is guessed — a row
 * without a result says nothing.
 */
import type { RRow } from "./report";

type Cur = { text: string; flag: string | null; num: number | null; ref: string };

const curOf = (rows: RRow[]) => {
  const m = new Map<string, Cur>();
  for (const r of rows) {
    const c = r.cells[r.cells.length - 1];
    if (!c || c.text === "-" || c.text === "") continue;
    const n = Number(String(c.text).replace(/,/g, ""));
    m.set(r.code, { text: c.text, flag: c.flag, num: Number.isFinite(n) ? n : null, ref: r.ref });
  }
  return m;
};
const off = (c: Cur | undefined) => !!c && (c.flag === "high" || c.flag === "low" || c.flag === "abnormal");
const hi = (c: Cur | undefined) => c?.flag === "high";
const lo = (c: Cur | undefined) => c?.flag === "low";
/** The upper limit printed in the reference ("7 – 56" → 56, "< 200" → 200). */
const upper = (ref: string): number | null => { const n = (ref.match(/[\d.]+/g) ?? []).map(Number).filter(Number.isFinite); return n.length ? n[n.length - 1] : null; };
const numbered = (xs: string[]) => xs.map((x, i) => `${i + 1}. ${x}`);

export function autoProblems(key: string, rows: RRow[], sex: "M" | "F" | null): string[] {
  const v = curOf(rows);
  if (v.size === 0) return [];
  const out: string[] = [];
  const val = (code: string) => v.get(code)?.text ?? "";

  if (key === "cbc") {
    // owner 2026-12-14: the CBC summary is three lines only — red cells, white cells, platelets
    const smallCells = lo(v.get("MCV"));
    const morph = v.get("RBC_MORPH");
    const morphOff = off(morph) && !/normal|normocytic\s*normochromic|normochromic\s*normocytic/i.test(morph!.text);
    let red = "ปกติ";
    if (lo(v.get("HB")) || lo(v.get("HCT"))) red = smallCells
      ? `เลือดจางเล็กน้อย (ฮีโมโกลบิน ${val("HB")}) ขนาดเล็กกว่าปกติ อาจเป็นพาหะธาลัสซีเมียหรือขาดธาตุเหล็ก`
      : `เลือดจางเล็กน้อย (ฮีโมโกลบิน ${val("HB")})`;
    else if (smallCells) red = hi(v.get("RBC")) ? "ขนาดเล็กกว่าปกติแต่จำนวนมาก อาจเป็นพาหะธาลัสซีเมีย" : "ขนาดเล็กกว่าปกติ อาจเป็นพาหะธาลัสซีเมียหรือขาดธาตุเหล็ก";
    else if (hi(v.get("HB")) || hi(v.get("HCT"))) red = `ความเข้มข้นสูงกว่าปกติ (ฮีโมโกลบิน ${val("HB")}) ควรดื่มน้ำให้พอ`;
    else if (morphOff) red = "ขนาดและจำนวนปกติ รูปร่างหรือสีผิดปกติเล็กน้อย";
    let white = "ปกติ";
    if (hi(v.get("WBC"))) white = `สูงกว่าปกติ (${val("WBC")}) อาจมีการติดเชื้อหรือการอักเสบ`;
    else if (lo(v.get("WBC"))) white = `ต่ำกว่าปกติ (${val("WBC")})`;
    else if (hi(v.get("EOS"))) white = `จำนวนปกติ ชนิดที่เกี่ยวกับภูมิแพ้สูง (ร้อยละ ${val("EOS")}) พบในคนที่เป็นภูมิแพ้หรือมีพยาธิ`;
    else if (["NEUT", "LYMPH", "MONO", "BASO"].some((c) => off(v.get(c)))) white = "จำนวนปกติ สัดส่วนบางชนิดผิดไปเล็กน้อย ไม่น่ากังวล";
    let plt = "ปกติ";
    if (lo(v.get("PLT"))) plt = `ต่ำกว่าปกติ (${val("PLT")})`;
    else if (hi(v.get("PLT"))) plt = `สูงกว่าปกติ (${val("PLT")})`;
    return [`1. เม็ดเลือดแดง: ${red}\n2. เม็ดเลือดขาว: ${white}\n3. เกล็ดเลือด: ${plt}`];
  }

  if (key === "ua") {
    const grade = (c: string) => (off(v.get(c)) ? v.get(c)!.text : null);
    // a microscopic row counts only when it holds one of the list's ranges ("3-5", ">100") — an old bare number is not read
    const micro = (c: string) => (off(v.get(c)) && /^(\d+-\d+|>\d+)$/.test(v.get(c)!.text) ? `${v.get(c)!.text} ต่อ HPF` : null);
    const wbc = grade("UA_LE") ?? micro("UA_WBC");
    if (off(v.get("UA_NIT"))) out.push("พบไนไตรท์ในปัสสาวะ บ่งบอกว่าอาจมีการติดเชื้อทางเดินปัสสาวะ ควรพบแพทย์");
    if (wbc) out.push(`พบเม็ดเลือดขาวในปัสสาวะ (${wbc}) อาจมีการอักเสบของทางเดินปัสสาวะ ควรดื่มน้ำให้พอ ไม่กลั้นปัสสาวะ และตรวจซ้ำ`);
    const rbc = grade("UA_ERY") ?? micro("UA_RBC");
    if (rbc) out.push(`พบเลือดในปัสสาวะ (${rbc}) ควรตรวจซ้ำ${sex === "F" ? " โดยเลี่ยงช่วงมีประจำเดือน" : ""}`);
    if (grade("UA_PRO")) out.push(`พบโปรตีนในปัสสาวะ (${grade("UA_PRO")}) ควรตรวจซ้ำ`);
    if (grade("UA_GLU")) out.push(`พบน้ำตาลในปัสสาวะ (${grade("UA_GLU")}) ควรตรวจระดับน้ำตาลในเลือดเพิ่ม`);
    if (grade("UA_KET")) out.push(`พบสารคีโตนในปัสสาวะ (${grade("UA_KET")}) พบได้เมื่ออดอาหารนานหรือดื่มน้ำน้อย`);
    if (grade("UA_BIL")) out.push(`พบสารบิลิรูบินในปัสสาวะเล็กน้อย (${grade("UA_BIL")}) อาจเป็นผลบวกปลอมจากแถบตรวจ`);   // owner 2026-12-14: often a false positive of the strip; advice, no repeat test
    // urobilinogen up to 17 µmol/L (1 mg/dL) is normal — a "+1 (8.6 umol/L)" from the strip reader is not a finding (owner 2026-12-14)
    const uro = v.get("UA_URO"); const uroUmol = uro ? Number((uro.text.match(/([\d.]+)\s*umo\s*l/i) ?? [])[1]) : NaN;
    if (off(uro) && !(Number.isFinite(uroUmol) && uroUmol <= 17)) out.push(`สารยูโรบิลิโนเจนในปัสสาวะสูงกว่าปกติเล็กน้อย (${uro!.text})`);
    if (hi(v.get("UA_SG"))) out.push("ปัสสาวะเข้มข้นกว่าปกติ ควรดื่มน้ำมากขึ้น");
    return out.length ? numbered(out) : ["ผลตรวจปัสสาวะอยู่ในเกณฑ์ปกติ"];
  }

  if (key === "chem") {
    const fbs = v.get("FBS");
    if (hi(fbs) && fbs!.num != null && fbs!.num >= 126) out.push(`น้ำตาลในเลือดสูง (${fbs!.text}) อยู่ในระดับเบาหวาน ควรพบแพทย์เพื่อตรวจยืนยัน`);
    else if (hi(fbs)) out.push(`น้ำตาลในเลือดสูงเล็กน้อย (${fbs!.text}) เริ่มเสี่ยงต่อเบาหวาน ควรลดของหวานและแป้ง`);
    else if (lo(fbs)) out.push(`น้ำตาลในเลือดต่ำกว่าปกติเล็กน้อย (${fbs!.text}) อาจเกิดจากอดอาหารนาน`);
    if (hi(v.get("CHOL"))) out.push(`ไขมันในเลือดสูง (คอเลสเตอรอล ${val("CHOL")})`);
    const ldl = v.get("LDL");
    if (hi(ldl)) out.push(ldl!.num != null && ldl!.num >= 160 ? `ไขมันชนิดไม่ดีในเลือดสูง (${ldl!.text})` : `ไขมันชนิดไม่ดีในเลือดสูงเล็กน้อย (${ldl!.text})`);
    if (hi(v.get("TG"))) out.push(`ไตรกลีเซอไรด์ในเลือดสูง (${val("TG")}) ควรลดของหวาน ของทอด และเครื่องดื่มแอลกอฮอล์`);
    if (lo(v.get("HDL"))) out.push(`ไขมันดีในเลือดต่ำ (${val("HDL")}) ควรออกกำลังกายสม่ำเสมอ`);
    if (hi(v.get("URIC"))) out.push(`กรดยูริกในเลือดสูง (${val("URIC")}) เสี่ยงต่อโรคเกาต์ ควรลดเครื่องในสัตว์ ยอดผัก และดื่มน้ำมากขึ้น`);
    const liver = ["AST", "ALT"].filter((c) => hi(v.get(c)));
    if (liver.length) {
      const severe = liver.some((c) => { const x = v.get(c)!, u = upper(x.ref); return x.num != null && u != null && x.num > 3 * u; });
      const shown = liver.map((c) => `${c === "AST" ? "AST" : "ALT"} ${val(c)}`).join(" ");
      out.push(severe ? `ค่าตับสูงกว่าปกติมาก (${shown}) ตับอาจมีการอักเสบ ควรพบแพทย์ภายใน 1 เดือน` : `ค่าตับสูงกว่าปกติเล็กน้อย (${shown}) ควรงดเครื่องดื่มแอลกอฮอล์ และตรวจซ้ำ`);
    }
    if (hi(v.get("ALP"))) out.push(`ค่าเอนไซม์ ALP สูงกว่าปกติ (${val("ALP")}) ควรตรวจซ้ำ`);
    if (["TBIL", "DBIL", "IBIL"].some((c) => hi(v.get(c)))) out.push("สารบิลิรูบินในเลือดสูงกว่าปกติ ควรตรวจการทำงานของตับเพิ่ม");
    if (hi(v.get("CREAT")) || lo(v.get("EGFR")) || hi(v.get("BUN"))) out.push("การทำงานของไตลดลงเล็กน้อย ควรดื่มน้ำให้พอ และตรวจซ้ำ");
    if (lo(v.get("ALB")) || lo(v.get("TP"))) out.push("โปรตีนในเลือดต่ำกว่าปกติ ควรทานอาหารให้ครบหมู่");
    return out.length ? numbered(out) : ["ผลตรวจเคมีในเลือดอยู่ในเกณฑ์ปกติ"];
  }
  return [];
}
