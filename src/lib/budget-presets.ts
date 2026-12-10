// Starting budget plans per kind of business (owner 2026-12-10). Each set is a PERCENT of the month's sales; the cost lines add up to 80% and the profit
// target is the remaining 20% (the 100% rule). They are rough starting points to be tuned from each branch's own actuals — not market data.
export type BusinessType = "restaurant_italian" | "restaurant_thai_isan" | "cafe" | "clinic" | "lab";
export type Slot = "COG" | "COL" | "rent" | "utilities" | "equipmentRental" | "supplies" | "marketing" | "repair" | "fees" | "misc";

export const BUSINESS_TYPES: Array<{ type: BusinessType; label: string; hint: string; pcts: Record<Slot, number> }> = [
  { type: "restaurant_italian", label: "ร้านอาหารอิตาเลียน", hint: "เช่น นามะ", pcts: { COG: 32, COL: 22, rent: 10, utilities: 4, equipmentRental: 1, supplies: 2, marketing: 3, repair: 1, fees: 4, misc: 1 } },
  { type: "restaurant_thai_isan", label: "ร้านอาหารไทย/อีสานร่วมสมัย", hint: "เช่น ไฮโป", pcts: { COG: 33, COL: 20, rent: 10, utilities: 5, equipmentRental: 1, supplies: 2, marketing: 3, repair: 1, fees: 4, misc: 1 } },
  { type: "cafe", label: "คาเฟ่", hint: "เช่น กรอกี้", pcts: { COG: 28, COL: 22, rent: 12, utilities: 4, equipmentRental: 1, supplies: 3, marketing: 3, repair: 1, fees: 5, misc: 1 } },
  { type: "clinic", label: "คลินิกเวชกรรม", hint: "เช่น แอทโฮม · ต้นทุนสินค้า = ยา/เวชภัณฑ์ · ค่าแรงรวมค่าแพทย์", pcts: { COG: 22, COL: 30, rent: 8, utilities: 3, equipmentRental: 2, supplies: 2, marketing: 7, repair: 1, fees: 3, misc: 2 } },
  { type: "lab", label: "แล็บ", hint: "เช่น ออมเนียร์ · ต้นทุนสินค้า = น้ำยา/วัสดุ · ค่าเช่าอุปกรณ์ = เช่าเครื่องวิเคราะห์", pcts: { COG: 25, COL: 28, rent: 6, utilities: 3, equipmentRental: 8, supplies: 2, marketing: 3, repair: 2, fees: 1, misc: 2 } }
];
export const PRESET_PROFIT_PCT = 20;

export const presetOf = (t: string | null | undefined) => BUSINESS_TYPES.find((b) => b.type === t) ?? null;
export const presetTotal = (p: Record<Slot, number>): number => Math.round(Object.values(p).reduce((a, n) => a + n, 0) * 100) / 100;

/** Which preset slot a plan line belongs to, by its label (null = the preset gives it 0%). Order matters: "ค่าเช่าอุปกรณ์" before "ค่าเช่า". */
export function slotOfLine(l: { key: string; label: string }): Slot | null {
  if (l.key === "COG") return "COG";
  if (l.key === "COL") return "COL";
  const t = l.label.trim();
  if (t.includes("ค่าเช่าอุปกรณ์")) return "equipmentRental";
  if (t === "ค่าเช่า" || t.startsWith("ค่าเช่าสถานที่") || t.startsWith("ค่าเช่าที่")) return "rent";
  if (t.includes("สาธารณูปโภค")) return "utilities";
  if (t.includes("อุปกรณ์/ของใช้") || t.includes("ของใช้สำนักงาน")) return "supplies";
  if (t.includes("การตลาด") || t.includes("โฆษณา")) return "marketing";
  if (t.includes("ซ่อมบำรุง")) return "repair";
  if (t.includes("ธรรมเนียม") || t.includes("แพลตฟอร์ม")) return "fees";
  if (t.includes("เบ็ดเตล็ด")) return "misc";
  return null;
}
