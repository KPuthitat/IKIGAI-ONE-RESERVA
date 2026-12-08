// Dev-time tool (never run in production): writes the field map (src/lib/health-report/template-fields.json) of the table pages of the Canva master.
// Rows are found by the sample "–" glyph of the first value column (every sample row has one); each cell gets a removal rect (the sample value) and
// the baseline / centre the real value is written at. Input: the glyph-run JSON of glora glyph-runs.js (--json), one file per page.
// Usage: node scripts/health-template/gen-fields.js <runs folder> <page> [<page> …]    (pages: 6 8 10 11 12 15 …; config below)
const fs = require("fs"), path = require("path");
const OUT = path.join(__dirname, "../../src/lib/health-report/template-fields.json");
const FOOT = [
  { id: "pageNo", rect: [193.3, 551.6, 30.9, 6.0], x: 208.75, base: 557.1, size: 5, align: "center", maxW: 36 },
  { id: "footRight", rect: [376.3, 554.5, 16.7, 2.5], x: 393.0, base: 557.0, size: 5, align: "right", maxW: 120 }
];
const r2 = (n) => Math.round(n * 100) / 100;
// per page: columns (centres) of the value cells, the x of the first column's sample dash, row ids, year header centres, value size
const UA = ["UA_COLOR", "UA_APPEAR", "UA_SG", "UA_PH", "UA_URO", "UA_BIL", "UA_NIT", "UA_LE", "UA_ERY", "UA_PRO", "UA_GLU", "UA_KET", "UA_RBC", "UA_WBC", "UA_EPI", "UA_CAST", "UA_CRYSTAL", "UA_MUCOUS", "UA_BACT"];
const CHEM = ["FBS", "HBA1C", "CHOL", "TG", "HDL", "LDL", "BUN", "CREAT", "EGFR", "URIC", "AST", "ALT", "ALP", "TP", "ALB", "GLOB", "TBIL", "DBIL", "IBIL"];
const VIS = ["BINOC", "FAR_BOTH", "FAR_R", "FAR_L", "STEREO", "COLOR", "FAR_VPH", "FAR_LPH", "NEAR_BOTH", "NEAR_R", "NEAR_L", "NEAR_LPH", "VFIELD"].map((k) => `EYE_${k}`);
const PFT = ["FVC", "FEV1", "FEV1FVC", "FEF"].flatMap((k) => ["MEAS", "PRED", "PCT"].map((m) => `${k}_${m}`));
const OTHER = ["HAV_IGM", "HAV_IGG", "HAV_TOTAL", "HBSAG", "ANTI_HBS", "ANTI_HBC", "ANTI_HCV", "ANTI_HIV", "VDRL", "TSH", "FT3", "FT4", "CORTISOL", "AFP", "CEA", "PSA", "CA125", "CA153", "CA199"];
// per page: rows (ids, top to bottom), anchor = x of the first value column's sample dash, years = centres of the year headers (none for single-column pages),
// cols = explicit centres (else read from the dashes), pitch = row pitch when a sample row has no dash (filled by position), ymax = ignore dashes below
const T = {
  6: { rows: UA, anchor: 170, years: [171.15, 215.35, 259.55], ncols: 3 },
  8: { rows: CHEM, anchor: 170, years: [171.15, 215.35, 259.55], ncols: 3 },
  10: { rows: [500, 1000, 2000, 3000, 4000, 6000, 8000].map((f) => `AUD_${f}`), anchor: 159, years: [175.4, 240.8, 306.7], cols: [160.1, 191.2, 225.6, 256.7, 291.4, 322.5], ymax: 280, hdrY: 80.3 },
  11: { rows: VIS, anchor: 209, years: [210.0, 254.1, 298.3], ncols: 3 },
  12: { rows: PFT, anchor: 182, years: [183.7, 233.2, 282.7], ncols: 3, hdrY: 83.1 },
  15: { rows: OTHER, anchor: 227.8, years: [], ncols: 1, pitch: 24 },
  16: { rows: ["ST_COLOR", "ST_APPEAR", "ST_WBC", "ST_RBC", "ST_PARASITE", "ST_FUNGUS", "ST_FOB"], anchor: 243.2, years: [], ncols: 1, ymax: 280 },
  17: { rows: ["DRUG_AMPH"], anchor: 227.8, years: [], ncols: 1, ymax: 120 }
};
// Paragraph boxes (the doctor's summary / recommendation lines): the sample bullet "–" (+ placeholder text) is removed and the generator draws its own
// bullet at bx, text from tx. ys = y of the sample dashes (first line first), baseMax = last baseline that still fits in the cream box.
const para = (id, bx, tx, ys, o = {}) => {
  const maxW = o.maxW ?? 322, size = o.size ?? 8, lead = o.lead ?? (ys.length > 1 ? r2(ys[1] - ys[0]) : 12);
  return { id, rect: [r2(bx - 1), r2(ys[0] - 5.5), r2(tx + maxW - bx + 1), r2(ys[ys.length - 1] - ys[0] + 11)], x: tx, bx, base: r2(o.base0 ?? ys[0] + 2.8), size, align: "left", maxW, lines: o.lines ?? 12, leading: lead, baseMax: o.baseMax, bullet: true };
};
const free = (id, x, bx, base, o) => ({ id, rect: [0, 0, 0, 0], x, bx, base, size: o.size ?? 8, align: "left", maxW: o.maxW ?? 322, lines: o.lines, leading: o.lead, baseMax: o.baseMax, bullet: true });
const image = (id, x, y, w, h) => ({ id, rect: [x, y, w, h], image: true, x, base: y, size: 0, align: "left", maxW: w });
const FOOTPAGES = [5, 13, 18];
const PARAS = {
  7: [para("summary", 52.2, 59.7, [115.9], { baseMax: 124.5, lines: 2 })],
  9: [para("summary", 52.2, 59.7, [115.9, 132.0], { baseMax: 146.5 })],
  10: [para("summary", 53.1, 60.5, [302.8, 318.2, 333.7], { baseMax: 342 }), para("recommend", 52.2, 60.5, [373, 387.7], { baseMax: 401 })],
  11: [para("summary", 53.1, 60.7, [439.3, 454.8, 470.2], { baseMax: 479 }), para("recommend", 52.2, 59.8, [508.8, 523.5], { baseMax: 538.5 })],
  12: [para("summary", 53.1, 60.7, [461.4], { baseMax: 470.5, lines: 2 }), para("recommend", 52.2, 59.8, [500.7, 516.2], { baseMax: 538.5 })],
  14: [para("cxrSummary", 215.8, 224.9, [150.2], { maxW: 160, lead: 10, baseMax: 183, lines: 4 }), para("ecgSummary", 260.5, 268.5, [378.6, 388.6], { maxW: 118, lead: 10, baseMax: 456, lines: 9 }),
    image("cxrImage", 17.7, 86, 158.6, 193), image("ecgImage", 17.7, 316.5, 220.7, 156.4)],
  16: [para("culture", 53.1, 60.7, [347.2], { baseMax: 356 }), para("stoolRecommend", 52.2, 59.8, [386.5], { baseMax: 397.5 }),
    para("lbc", 53.9, 61.5, [467.9], { baseMax: 475.5 }), para("hpv", 53.1, 60.7, [504.3], { baseMax: 516 }),
    free("cervRecommend", 59.8, 52.2, 544.2, { size: 6.5, lines: 1, lead: 8, baseMax: 545.5 })],
  17: [free("otherSummary", 59.8, 52.2, 156, { lines: 40, lead: 12, baseMax: 541 })]
};
function tableFields(dir, n, c) {
  const runs = JSON.parse(fs.readFileSync(path.join(dir, `${n}.json`), "utf8"));
  const ymax = c.ymax ?? 600;
  let dashes = runs.filter((q) => q.w < 4 && q.h < 1.2 && q.n === 1 && q.y > 95 && q.y < ymax && Math.abs(q.x - c.anchor) < 4).sort((a, b) => a.y - b.y);
  const cx0 = dashes.length ? dashes.reduce((s, q) => s + q.x + q.w / 2, 0) / dashes.length : 0;
  const cols = c.cols ?? (c.years && c.years.length ? c.years : [r2(cx0)]);   // value columns sit under the year headers; single-column pages use the dash
  if (c.pitch && dashes.length < c.rows.length) {   // a sample row without a dash (e.g. the restricted Anti-HIV row): place by position
    const y0 = dashes[0].y, byIdx = new Array(c.rows.length).fill(null);
    for (const d of dashes) byIdx[Math.round((d.y - y0) / c.pitch)] = d;
    dashes = byIdx.map((d, i) => d ?? { y: y0 + i * c.pitch });
  }
  if (dashes.length !== c.rows.length) throw new Error(`page ${n}: ${dashes.length} sample rows, expected ${c.rows.length}`);
  const fields = [];
  const hy = c.hdrY ?? 82;
  (c.years ?? []).forEach((cx, i) => fields.push({ id: `year${i}`, rect: [r2(cx - 9), r2(hy), 18, 6.1], x: cx, base: r2(hy + 6.1), size: 8.5, align: "center", maxW: 30 }));
  dashes.forEach((d, ri) => {
    const base = r2(d.y + 2.8), cw = c.cw ?? 21;
    cols.forEach((cx, ci) => fields.push({ id: `${c.rows[ri]}_${ci}`, rect: [r2(cx - cw), r2(base - 9), cw * 2, 14.5], x: cx, base, size: c.size ?? 8, align: "center", maxW: cw * 2 - 2 }));
  });
  return fields;
}
module.exports = { T, FOOT, r2, para };
if (require.main === module) {
  const dir = process.argv[2]; const pages = process.argv.slice(3).map(Number);
  const all = JSON.parse(fs.readFileSync(OUT, "utf8"));
  for (const n of pages) {
    const key = `p${String(n).padStart(2, "0")}`;
    const fields = [];
    if (T[n]) fields.push(...tableFields(dir, n, T[n]));
    fields.push(...(PARAS[n] ?? []));
    if (T[n] || PARAS[n] || FOOTPAGES.includes(n)) fields.push(...FOOT);
    all[key] = { fields };
    console.log(key, fields.length, "fields");
  }
  fs.writeFileSync(OUT, JSON.stringify(all, null, 1));
}
