// Draws the DOA sheet as a PNG in the browser (no server, no extra library) — for keeping on a device or sending in a chat (owner 2027-01-02).
import type { DoaSheet } from "./doa-sheet";

const W = 1600, PAD = 56, INK = "#0f172a", MUTE = "#64748b", LINE = "#e2e8f0", BRAND = "#4c3a9e";

function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const out: string[] = []; let cur = "";
  for (const word of text.split(" ")) {
    const t = cur ? `${cur} ${word}` : word;
    if (ctx.measureText(t).width <= maxW || !cur) cur = t; else { out.push(cur); cur = word; }
  }
  if (cur) out.push(cur);
  return out;
}

export async function drawDoaPng(sheet: DoaSheet): Promise<Blob> {
  if (typeof document !== "undefined" && document.fonts?.ready) await document.fonts.ready;
  const family = typeof document !== "undefined" ? getComputedStyle(document.body).fontFamily || "sans-serif" : "sans-serif";
  const font = (px: number, bold = false) => `${bold ? "700 " : "400 "}${px}px ${family}`;
  // two passes: measure the height, then draw
  const measure = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
  const run = (ctx: CanvasRenderingContext2D, draw: boolean): number => {
    let y = PAD;
    const text = (s: string, x: number, size: number, color: string, bold = false) => { if (draw) { ctx.font = font(size, bold); ctx.fillStyle = color; ctx.textBaseline = "top"; ctx.fillText(s, x, y); } };
    const hline = (yy: number) => { if (draw) { ctx.strokeStyle = LINE; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(PAD, yy); ctx.lineTo(W - PAD, yy); ctx.stroke(); } };
    text(sheet.title, PAD, 52, INK, true); y += 70;
    text(`ข้อมูล ณ วันที่ ${sheet.updatedAt}${sheet.saved ? "" : " · ยังไม่ได้บันทึกเกณฑ์ (แสดงค่าตั้งต้น)"}`, PAD, 24, MUTE); y += 44;
    ctx.font = font(26, true);
    for (const ln of [`ผู้ดำรงตำแหน่งผู้บริหารสูงสุด (CEO): ${sheet.ceo.join(", ") || "ยังไม่ได้ตั้ง"}`, `ผู้บริหารระดับ C (C-level): ${sheet.clevel.join(", ") || "ยังไม่ได้ตั้ง"}`]) {
      ctx.font = font(26, true);
      for (const w of wrap(ctx, ln, W - PAD * 2)) { text(w, PAD, 26, INK, true); y += 38; }
    }
    y += 14;

    // band table
    const c0 = 380, cw = (W - PAD * 2 - c0) / 3, lh = 34;
    text("ช่วงยอดเงิน", PAD, 22, MUTE, true);
    sheet.bands[0]?.cells.forEach((c, i) => text(c.tag, PAD + c0 + i * cw, 22, i === 0 ? MUTE : i === 1 ? "#b45309" : "#be123c", true));
    y += 40; hline(y); y += 14;
    for (const row of sheet.bands) {
      const top = y; let h = lh;
      row.cells.forEach((c, i) => {
        const lines: string[] = [];
        ctx.font = font(24);
        if (c.solo.length) { lines.push("คนเดียว:"); for (const s of c.solo) lines.push(...wrap(ctx, s, cw - 24)); }
        for (const combo of c.combos) lines.push(...wrap(ctx, combo, cw - 24));
        if (!lines.length) lines.push("—");
        lines.forEach((ln, k) => { const sy = y; y = top + k * 32; text(ln, PAD + c0 + i * cw, 24, INK); y = sy; });
        h = Math.max(h, lines.length * 32);
      });
      y = top; text(row.label, PAD, 26, INK, true); y = top + h + 16; hline(y); y += 14;
    }
    y += 24;
    text("ตำแหน่งผู้อนุมัติรายสาขา", PAD, 34, INK, true); y += 56;
    const colW = (W - PAD * 2 - 240) / 4;
    for (const b of sheet.branches) {
      hline(y); y += 14;
      const top = y; let h = 34;
      const cols: Array<[string, string[]]> = [["AM", b.am], ["BM", b.bm], ["HOD", b.hod], ["Supervisor", b.sup]];
      cols.forEach(([label, people], i) => {
        const x = PAD + 240 + i * colW; let yy = top;
        const sy = y; y = yy; text(label, x, 20, MUTE, true); y = sy; yy += 28;
        ctx.font = font(22);
        const lines = people.length ? people.flatMap((p) => wrap(ctx, p, colW - 20)) : ["—"];
        lines.forEach((ln) => { const s2 = y; y = yy; text(ln, x, 22, people.length ? INK : MUTE); y = s2; yy += 30; });
        h = Math.max(h, yy - top);
      });
      y = top;
      ctx.font = font(26, true);
      const nameLines = wrap(ctx, b.name, 220);
      nameLines.forEach((ln, k) => { const s3 = y; y = top + k * 32; text(ln, PAD, 26, INK, true); y = s3; });
      y = top + Math.max(h, nameLines.length * 32) + 16;
    }
    hline(y); y += 20;
    ctx.font = font(20);
    for (const ln of wrap(ctx, sheet.legend, W - PAD * 2)) { text(ln, PAD, 20, MUTE); y += 28; }
    return y + PAD;
  };
  const H = Math.ceil(run(measure, false));
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = BRAND; ctx.fillRect(0, 0, W, 10);
  run(ctx, true);
  return await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("png_failed"))), "image/png"));
}
