// ASCENDA learning — LINE card (one per person, via pushIndividually). Only the title and the way to read it.
import type { LineFlexMessage } from "./line";

export function learningFlex(args: { title: string; minutes: number; note: string; dueDate: string | null; reminder: boolean; url: string }): LineFlexMessage {
  const lines = [`เวลาอ่านประมาณ ${args.minutes} นาที`, ...(args.note ? [args.note] : []), ...(args.dueDate ? [`กรุณาอ่านให้จบภายใน ${args.dueDate.split("-").reverse().join("/")}`] : [])];
  return {
    type: "flex", altText: `${args.reminder ? "เตือน: " : ""}บทความฝึกอบรม: ${args.title}`,
    contents: {
      type: "bubble", size: "giga",
      header: { type: "box", layout: "vertical", backgroundColor: "#4C2FBF", paddingAll: "20px", contents: [
        { type: "text", text: "NOKHOOK OS · ASCENDA", color: "#C9BEF5", size: "xxs", weight: "bold" },
        { type: "text", text: args.reminder ? "เตือน · ยังอ่านไม่จบ" : "บทความฝึกอบรมภายในบริษัท", color: "#ffffff", size: "xs", margin: "sm" },
        { type: "text", text: args.title, color: "#ffffff", size: "lg", weight: "bold", wrap: true, margin: "md" }
      ] },
      body: { type: "box", layout: "vertical", spacing: "sm", paddingAll: "20px", contents: lines.map((t) => ({ type: "text", text: t, size: "sm", color: "#475569", wrap: true })) },
      footer: { type: "box", layout: "vertical", paddingAll: "12px", contents: [
        { type: "button", style: "primary", color: "#6B4FD8", action: { type: "uri", label: "เปิดอ่านและรับเครดิต", uri: args.url } }
      ] }
    }
  };
}
