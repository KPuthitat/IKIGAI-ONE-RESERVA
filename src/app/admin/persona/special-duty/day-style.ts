// Look of one day in the special-duty month grid (owner 2026-12-20). One place, so the grid and its legend never drift apart.
// A day whose performer was changed is ALWAYS violet — whatever its stage — and says "ทำแทน" with the stage beside it.
export type DayKind = "open" | "booked" | "assigned" | "submitted" | "approved" | "absent" | "substitute";

export type DayLike = { source: "booked" | "assigned"; status: string; performerName: string | null; name: string };

export function dayKind(row: DayLike | undefined, isOpen: boolean): DayKind | null {
  if (!row) return isOpen ? "open" : null;
  if (row.status === "absent") return "absent";
  if (row.performerName) return "substitute";
  if (row.status === "approved") return "approved";
  if (row.status === "submitted") return "submitted";
  return row.source === "booked" ? "booked" : "assigned";
}

export const KIND_BOX: Record<DayKind, string> = {
  open: "border-dashed border-rose-300 bg-white text-rose-700",
  booked: "border-emerald-200 bg-emerald-50 text-emerald-900",
  assigned: "border-sky-200 bg-sky-50 text-sky-900",
  submitted: "border-amber-300 bg-amber-50 text-amber-900",
  approved: "border-emerald-500 bg-emerald-100 text-emerald-900",
  absent: "border-rose-400 bg-rose-100 text-rose-900",
  substitute: "border-violet-400 bg-violet-100 text-violet-900"
};

const STAGE: Record<string, string> = { booked: "รอปฏิบัติงาน", assigned: "รอปฏิบัติงาน", covered: "รอปฏิบัติงาน", submitted: "รอตรวจ", approved: "ตรวจรับแล้ว", absent: "ขาด" };

/** The small second line of a cell. */
export function dayCaption(kind: DayKind, row: DayLike | undefined): string {
  switch (kind) {
    case "open": return "ว่าง";
    case "booked": return "เลือกเอง";
    case "assigned": return "ผู้จัดการมอบหมาย";
    case "submitted": return "รอตรวจ";
    case "approved": return "ตรวจรับแล้ว";
    case "absent": return "ขาด";
    case "substitute": return `ทำแทน · ${STAGE[row?.status ?? ""] ?? ""}`;
  }
}

export const LEGEND: Array<{ kind: DayKind; label: string }> = [
  { kind: "booked", label: "พนักงานเลือกเอง" },
  { kind: "assigned", label: "ผู้จัดการมอบหมาย" },
  { kind: "open", label: "วันที่ว่าง" },
  { kind: "submitted", label: "รอตรวจหลักฐาน" },
  { kind: "approved", label: "ตรวจรับแล้ว" },
  { kind: "substitute", label: "เปลี่ยนผู้ปฏิบัติงานแล้ว (ทำแทน)" },
  { kind: "absent", label: "ขาดปฏิบัติงาน" }
];

/** First name without the title, for narrow screens. */
export const shortName = (full: string): string => full.replace(/^(นาย|นางสาว|นาง|ดร\.|Mr\.|Mrs\.|Ms\.|Dr\.)\s*/, "").trim().split(/\s+/)[0] ?? full;
