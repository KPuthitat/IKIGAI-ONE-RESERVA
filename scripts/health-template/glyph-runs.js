// Dev-time helper (never run in production): lists the text runs of a Canva SVG page — Canva outlines every glyph into its own <path>, so the
// placeholders ("xxxxx", "xx", "x") and the sample values can only be found by position. Output: pt coordinates (viewBox units), reading order.
// Usage: NODE_PATH=$(npm root -g) node scripts/health-template/glyph-runs.js <svg file> [--json]
const { chromium } = require("playwright");
const path = require("path");
(async () => {
  const file = process.argv[2], asJson = process.argv.includes("--json");
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 559, height: 794 } });
  await p.goto("file://" + path.resolve(file));
  const runs = await p.evaluate(() => {
    const svg = document.querySelector("svg"); const vb = svg.viewBox.baseVal; const k = svg.getBoundingClientRect().width / vb.width;
    const g = [];
    for (const el of document.querySelectorAll("path")) {
      if (el.closest("defs, clipPath")) continue;
      const r = el.getBoundingClientRect(); const w = r.width / k, h = r.height / k;
      if (w < 0.4 || h < 0.4 || w > 22 || h > 22) continue;
      const d = el.getAttribute("d") || ""; const fill = el.getAttribute("fill") || "";
      g.push({ x: r.x / k, y: r.y / k, w, h, fill, lOnly: !/[CcQqSs]/.test(d) && d.length < 700, n: (d.match(/[MLCZ]/g) || []).length });
    }
    g.sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2) || a.x - b.x);
    // rows by vertical centre, then words by horizontal gap
    const rows = [];
    for (const q of g) { const cy = q.y + q.h / 2; const row = rows.find((r) => Math.abs(r.cy - cy) < 4.2 && Math.abs(r.fill - 0) >= 0); if (row) { row.items.push(q); row.cy = (row.cy * (row.items.length - 1) + cy) / row.items.length; } else rows.push({ cy, fill: 0, items: [q] }); }
    const out = [];
    for (const row of rows) {
      row.items.sort((a, b) => a.x - b.x);
      let cur = null;
      for (const q of row.items) {
        if (cur && q.x - (cur.x + cur.w) <= Math.max(3.4, cur.h * 0.55)) { const x2 = Math.max(cur.x + cur.w, q.x + q.w); cur.x = Math.min(cur.x, q.x); cur.w = x2 - cur.x; cur.y = Math.min(cur.y, q.y); cur.h = Math.max(cur.y + cur.h, q.y + q.h) - cur.y; cur.n++; cur.l += q.lOnly ? 1 : 0; }
        else { if (cur) out.push(cur); cur = { x: q.x, y: q.y, w: q.w, h: q.h, n: 1, l: q.lOnly ? 1 : 0, fill: q.fill }; }
      }
      if (cur) out.push(cur);
    }
    return out.map((o) => ({ x: +o.x.toFixed(1), y: +o.y.toFixed(1), w: +o.w.toFixed(1), h: +o.h.toFixed(1), n: o.n, lOnly: o.l, fill: o.fill }));
  });
  await b.close();
  if (asJson) console.log(JSON.stringify(runs)); else runs.forEach((r, i) => console.log(String(i).padStart(3), `x=${r.x} y=${r.y} w=${r.w} h=${r.h} glyphs=${r.n} lineOnly=${r.lOnly} ${r.fill}`));
})();
