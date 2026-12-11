// "What is new" popup (owner 2026-12-11). Every deploy that changes something a person can see gets an entry here (newest LAST); after login each
// person sees the entries newer than the one they last acknowledged, presses "รับทราบ", and only that one id is remembered (users.release_ack) —
// no history is kept. `id` sorts by time ('YYYY-MM-DD-NN'); `audience: "admin"` notes are shown to admin-capable accounts only.

export type ReleaseNote = { id: string; date: string; title: string; audience: "all" | "admin"; items: string[] };

export const RELEASE_NOTES: ReleaseNote[] = [
  {
    id: "2026-12-11-01", date: "2026-12-11", title: "อัปเดตสำหรับผู้ดูแลระบบ", audience: "admin",
    items: [
      "ใบขอซื้อ: ใส่ยอดรวมกับรายละเอียดเป็นข้อความได้เลย ไม่ต้องคีย์รายการ และเลือก “ยังไม่ได้รับบิล” ตอนรับของ — ยอดเข้า ACCOUNTA ป้าย “รอเอกสาร” แล้วค่อยติ๊กเมื่อได้บิล",
      "ACCOUNTA: กล่องงบประมาณรายหมวด + กล่องกำไร + ปิดเดือน, สมุดรายวันแจกแจงบิลที่ทำให้ยอดจ่ายจริงต่างจากยอดตามงวด, การ์ดกฎ 100% เลือกเทียบกับยอดขายปัจจุบันหรือคาดการณ์ได้",
      "ASCENDA: ส่งบทความให้พนักงานอ่านและดูเครดิตการฝึกอบรมรายเดือนที่ “การเรียนรู้ · เครดิตอบรม”"
    ]
  },
  {
    id: "2026-12-11-02", date: "2026-12-11", title: "อัปเดตสำหรับพนักงานทุกคน", audience: "all",
    items: [
      "ขอ OT ย้อนหลังได้ตราบที่ยังไม่เกินรอบจ่ายของวันนั้น — ถ้าเลือกวันที่เกินรอบจ่ายแล้ว ระบบจะแจ้งทันทีว่าขอไม่ได้ เพราะบริษัทไม่จ่ายย้อนหลัง",
      "ระบบเรียนรู้ใหม่ใน ASCENDA: เมื่อบริษัทส่งบทความมาให้ อ่านจนจบ ตอบคำถามสั้น ๆ แล้วนับเป็นชั่วโมงอบรมภายในของคุณ",
      "หน้าใบขอซื้อบนมือถือเลื่อนซ้าย–ขวาดูตารางได้สะดวกขึ้น และเลขที่เอกสารไม่ถูกตัดขึ้นบรรทัดใหม่"
    ]
  },
  {
    id: "2026-12-11-03", date: "2026-12-11", title: "กฎ 100% นับต้นทุนให้ครบ (ผู้ดูแลระบบ)", audience: "admin",
    items: [
      "การ์ดกฎ 100% รวม COG และ COL ที่ยังไม่ลงบัญชีให้ครบ: บิลรอตรวจ ใบขอซื้อที่ยังไม่ผูกบิล เงินเดือนที่คำนวณแล้วแต่ยังไม่ลงบัญชี และวันทำงานที่ยังไม่มีรอบเงินเดือน (ประมาณการ) พร้อมแจกแจงที่มาของแต่ละก้อน กดสลับดูเฉพาะที่ลงบัญชีแล้วได้"
    ]
  },
  {
    id: "2026-12-11-04", date: "2026-12-11", title: "งบค่าแรงและค่าน้ำค่าไฟ นับตรงเดือนมากขึ้น (ผู้ดูแลระบบ)", audience: "admin",
    items: [
      "ค่าแรงในงบประมาณนับแบบเรียลไทม์ ตามวันที่พนักงานลงเวลาเข้า–ออกจริง ไม่ต้องรอลงบัญชีเงินเดือน (พาร์ทไทม์ = ชั่วโมง × ค่าแรง, พนักงานประจำ = เงินเดือน ÷ 30 ต่อวัน) ใช้ในกล่องงบประมาณและงบคงเหลือของใบขอซื้อ",
      "ค่าน้ำ ค่าไฟ และสาธารณูปโภค ที่จ่ายเดือนนี้ นับเป็นต้นทุนของเดือนที่แล้ว ตามเดือนที่ใช้จริง"
    ]
  },
  {
    id: "2026-12-11-05", date: "2026-12-11", title: "จัดซื้อ: ออก PO อัตโนมัติ และจับคู่บิล (ผู้ดูแลระบบ)", audience: "admin",
    items: [
      "ใบขอซื้อวัตถุดิบที่อนุมัติแล้วและระบุผู้ขาย ระบบออกใบสั่งซื้อให้เองทันที ผู้ขอซื้อกดรับของเองได้",
      "เมื่อบิลจริงมาทีหลัง ระบบเสนอบิลที่น่าจะตรงกับรายการ “รอเอกสาร” (ผู้ขายเดียวกัน ยอดใกล้เคียง) กด “จับคู่” ครั้งเดียว ใช้บิลจริงแทนและไม่นับยอดซ้ำ"
    ]
  },
  {
    id: "2026-12-11-06", date: "2026-12-11", title: "จัดซื้อและ OT สำหรับพนักงาน", audience: "all",
    items: [
      "หน้าขอซื้อ: ตั้งยอดที่ขอวันนี้และพิมพ์รายละเอียดได้เลย ไม่ต้องคีย์เป็นรายการ และเมื่อได้ของแล้วกด “รับของ · ตัดเข้าบัญชี” ได้ทันที แม้ซัพพลายเออร์ยังไม่ส่งบิล",
      "OT เป็นไปตามงบค่าแรงของเดือน: ถ้างบค่าแรงเต็มแล้ว ระบบจะตัด OT ที่ขอเพิ่มโดยอัตโนมัติ (ผู้บริหารเปิดให้เป็นกรณีพิเศษได้)"
    ]
  },
  {
    id: "2026-12-11-07", date: "2026-12-11", title: "OT: ระบบปล่อยเป็นจำนวนคนต่อวัน", audience: "all",
    items: [
      "ฟอร์มขอ OT บอกก่อนส่งว่าวันนั้นระบบปล่อย OT กี่คน มีคนขอแล้วกี่คน และว่างอีกกี่ที่ ขอก่อนได้ก่อน",
      "ถ้าโควตาของวันเต็ม ยังขอได้แต่ต้องให้ผู้บริหารอนุมัติ ถ้างบค่าแรงของเดือนเต็ม ระบบตัด OT ขอไม่ได้"
    ]
  }
];

const RECENT_DAYS = 21;   // a first login after a long absence is not buried under old news
const MAX_SHOWN = 6;

/** The notes this person has not acknowledged yet, oldest first. `ack` = the id of the newest note they acknowledged (null = never). */
export function pendingNotes(ack: string | null, adminCapable: boolean, today: string, notes: ReleaseNote[] = RELEASE_NOTES): ReleaseNote[] {
  const cutoff = new Date(new Date(`${today}T00:00:00Z`).getTime() - RECENT_DAYS * 86400_000).toISOString().slice(0, 10);
  return notes
    .filter((n) => (adminCapable || n.audience === "all") && (ack == null || n.id > ack) && n.date >= cutoff)
    .slice(-MAX_SHOWN);
}

/** The id to remember once these notes are acknowledged. */
export const newestId = (notes: ReleaseNote[]): string | null => (notes.length ? notes[notes.length - 1].id : null);
