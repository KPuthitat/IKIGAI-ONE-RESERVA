// Dev-time tool (never run in production): turns the Canva master SVG pages into the blank template PDFs the booklet is built on.
// Canva outlines every glyph into its own <path>; the placeholders and sample values ("xxxxx", "-", "ปกติ" …) listed in
// src/lib/health-report/template-fields.json are REMOVED from the page, so the PDF holds only the fixed art, and the booklet generator writes the real
// values at the same places. Usage:
//   NODE_PATH=$(npm root -g) node scripts/health-template/build.js "<folder with 1.svg … 20.svg>" 1 3 4      (page numbers)
// Output: public/health-report/template/pNN.pdf (vector, one A5 page each).
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path");
const fields = JSON.parse(fs.readFileSync(path.join(__dirname, "../../src/lib/health-report/template-fields.json"), "utf8"));
(async () => {
  const dir = process.argv[2]; const pages = process.argv.slice(3).map(Number);
  const out = path.join(__dirname, "../../public/health-report/template"); fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 559, height: 794 } });
  for (const n of pages) {
    const key = `p${String(n).padStart(2, "0")}`; const rects = (fields[key]?.fields ?? []).filter((f) => f.rect[2] > 0).map((f) => f.rect); const imgRects = (fields[key]?.fields ?? []).filter((f) => f.image).map((f) => f.rect);
    await p.goto("file://" + path.resolve(dir, `${n}.svg`));
    const removed = await p.evaluate(([rects, imgRects]) => {
      const svg = document.querySelector("svg"); const k = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width; let n = 0;
      for (const el of [...document.querySelectorAll("path")]) {
        if (el.closest("defs, clipPath")) continue;
        const r = el.getBoundingClientRect(); const w = r.width / k, h = r.height / k; if (w > 24 || h > 24) continue;   // a glyph, never a shape of the art
        const cx = (r.x + r.width / 2) / k, cy = (r.y + r.height / 2) / k;
        if (rects.some(([x, y, rw, rh]) => cx >= x - 0.2 && cx <= x + rw + 0.2 && cy >= y - 0.2 && cy <= y + rh + 0.2)) { el.remove(); n++; }
      }
      // the sample picture (x-ray / ECG) of the master is replaced by the person's own file
      for (const el of [...document.querySelectorAll("image")]) {
        const r = el.getBoundingClientRect(); const x = r.x / k, y = r.y / k, w = r.width / k, h = r.height / k;
        if (imgRects.some(([ix, iy, iw, ih]) => Math.abs(x - ix) < 1 && Math.abs(y - iy) < 1 && Math.abs(w - iw) < 1.5 && Math.abs(h - ih) < 1.5)) { el.remove(); n++; }
      }
      return n;
    }, [rects, imgRects]);
    await p.pdf({ path: path.join(out, `${key}.pdf`), width: "559px", height: "794px", printBackground: true, pageRanges: "1" });
    console.log(key, "removed glyphs:", removed, "size:", fs.statSync(path.join(out, `${key}.pdf`)).size);
  }
  await b.close();
})();
