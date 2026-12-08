// Dev-time helper (never run in production): finds the placeholder glyphs of a Canva SVG page by the SHAPE of the letter. Canva outlines every glyph
// into its own <path> whose 'd' is the font outline at that size — all lowercase "x" of one size share the same 'd'; across sizes the outline scales
// with the glyph height. The reference is the x of "xxxxx" (check-up date) on the general-information page.
// Usage: NODE_PATH=$(npm root -g) node scripts/health-template/find-x.js <svg> [--json]
const { chromium } = require("playwright");
const path = require("path");
(async () => {
  const file = process.argv[2], asJson = process.argv.includes("--json");
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 559, height: 794 } });
  await p.goto("file://" + path.resolve(file));
  const glyphs = await p.evaluate(() => {
    const svg = document.querySelector("svg"); const k = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
    const out = [];
    for (const el of document.querySelectorAll("path")) {
      if (el.closest("defs, clipPath")) continue;
      const q = el.getBoundingClientRect(); const w = q.width / k, h = q.height / k; if (w < 0.8 || h < 0.8 || w > 16 || h > 16) continue;
      const d = el.getAttribute("d") || ""; if (!d.startsWith("M 0.359375 0 C 0.316406") && !(d.match(/^M [-\d.]+ 0 C/) && d.length < 900)) continue;
      out.push({ x: q.x / k, y: q.y / k, w, h, d });
    }
    return out;
  });
  await b.close();
  // x glyph: its outline scaled by height; reference = d of the 5pt x
  const norm = (g) => (g.d.match(/-?\d+(?:\.\d+)?/g) || []).slice(0, 10).map((n) => (Number(n) / g.h).toFixed(1)).join(",");
  const ref = glyphs.find((g) => g.d.startsWith("M 0.359375 0 C 0.316406"));
  if (!ref) { console.log("no reference x on this page"); return; }
  const refSig = norm(ref);
  const xs = glyphs.filter((g) => norm(g) === refSig).sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2) || a.x - b.x);
  const runs = [];
  for (const q of xs) {
    const run = runs.find((r) => Math.abs(r.cy - (q.y + q.h / 2)) < 1.4 && q.x - (r.x + r.w) < 1.4 && q.x - (r.x + r.w) > -1);
    if (run) { run.w = q.x + q.w - run.x; run.n++; } else runs.push({ x: q.x, y: q.y, w: q.w, h: q.h, n: 1, cy: q.y + q.h / 2, gw: q.w });
  }
  const o = runs.map((r) => ({ x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.w.toFixed(2), h: +r.h.toFixed(2), n: r.n, glyphW: +r.gw.toFixed(2) }));
  if (asJson) console.log(JSON.stringify(o)); else o.forEach((r, i) => console.log(String(i).padStart(3), `x=${r.x} y=${r.y} w=${r.w} h=${r.h} n=${r.n} glyphW=${r.glyphW}`));
})();
