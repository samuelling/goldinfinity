// Film stocks built from Hans G. Ling's Kodak patents.
//
// HL-145 — the multilayer colour negative of Example 1 in US 5,763,145 (Ling, 1998):
//   each sub-layer's tabular grains (equivalent circular diameter × thickness) and silver
//   laydown, and each layer's coupler-to-silver ratio, go straight into the grain model.
//   Spectral sensitisation per grain and the spread of sensitivity within an emulsion are not in
//   the patent, so each fast / mid / slow sub-layer takes the absorption efficiency and spread
//   that GI-400's green record was calibrated to for that rank. Grain sizes, silver and
//   coupler levels are the patent's.
//   The characteristic curves are then a prediction from the patent's structure.
// HL-IIE — GI-400 with the interlayer interimage effect raised the way Begley & Ling's
//   wash-out DIR couplers do (US 5,272,043; US 5,286,613): in US 5,286,613 Table VI the
//   green "gamma of green ÷ gamma of neutral" rises from 1.96 to 2.84 (×1.45) as the
//   wash-out DIR replaces the conventional one, with neutral contrast held. Here the DIR
//   inhibitor is made to act across layers rather than within its own layer until the
//   model's ratio rises by the same factor, and dye yield is rescaled to hold neutral gamma.
// Usage: node tools/build_homages.mjs
import fs from 'fs';
import * as S from '../js/spectra.js';
import { populations, expectedCoverage, NCAT } from '../js/emulsion.js';
import { createDevelop, DEFAULT_CHEM } from '../js/develop.js';

const root = new URL('..', import.meta.url).pathname;
const read = (f) => JSON.parse(fs.readFileSync(root + f));
const lut = Float32Array.from(read('data/lut.json').data);
const gi400 = read('data/calib_ultramax400.json');

function wedge(film, LE, mask = [1, 1, 1], chem = film.chem || {}) {
  const pops = populations(film), N = LE.length, Sa = new Float32Array(N * 3 * NCAT), t = new Float64Array(NCAT);
  LE.forEach((le, i) => { for (let k = 0; k < 3; k++) { expectedCoverage(pops[k], film.midA[k] * Math.pow(10, mask[k] ? le : -3), 1 / 125, lut, t); for (let q = 0; q < NCAT; q++) Sa[(i * 3 + k) * NCAT + q] = t[q]; } });
  const dv = createDevelop({ W: N, H: 1, S: Sa, pxUm: 1000, film, cell: 1, diffusion: false, chem });
  while (dv.t < dv.P.timeS - 1e-9) dv.step(1);
  const r = dv.render({});
  return [0, 1, 2].map((k) => LE.map((_, i) => r.dye[i * 3 + k]));
}
const LEgrid = []; for (let x = -2.6; x <= 3.6001; x += 0.2) LEgrid.push(+x.toFixed(2));
const at = (curve, LE, x) => S.interpCurve(LE, curve, x);
const gamma = (c, LE) => (at(c, LE, 0.6) - at(c, LE, -0.6)) / 1.2;

// ---------------- HL-145 ----------------
// [ECD µm, thickness µm, Ag g/m²] per emulsion, grouped by sub-layer rank (0 fast, 1 mid, 2 slow)
const P145 = {
  R: { couplerPerAg: [0.226 / 0.926, 0.392 / 0.833, 0.403 / 1.098], em: [[[1.87, 0.13, 0.926]], [[1.144, 0.12, 0.101], [0.997, 0.114, 0.732]], [[0.532, 0.122, 0.560], [0.53, 0.08, 0.538]]] },
  G: { couplerPerAg: [0.140 / 0.969, 0.140 / 1.625, 0.301 / 0.334], em: [[[2.67, 0.137, 0.969]], [[1.144, 0.12, 1.033], [0.779, 0.144, 0.592]], [[0.671, 0.12, 0.334]]] },
  // yellow record has fast + slow only; the 3-D fast grain (1.02 µm) is given an effective thickness of V/A for a sphere
  B: { couplerPerAg: [0.355 / 0.614, 0.922, 1.012 / 1.098], em: [[[1.02, 0.68, 0.614]], [[1.67, 0.135, 0.452]], [[0.77, 0.14, 0.409], [0.54, 0.08, 0.237]]] },
};
const AG_PER_UM3 = 6.473 * 0.574; // g/cm³ of silver in AgBr = 1e-12 g/µm³ per unit
function build145() {
  const pops = ['R', 'G', 'B'].map((rec, k) => {
    const d = P145[rec], maxC = Math.max(...d.couplerPerAg), base = gi400.pops[k];
    const out = [];
    d.em.forEach((group, rank) => group.forEach(([ecd, t, ag]) => {
      out.push({ area: +(Math.PI / 4 * ecd * ecd).toFixed(4), eta: gi400.pops[1][rank].eta, sigma: gi400.pops[1][rank].sigma, coverage: +(ag / (AG_PER_UM3 * t)).toFixed(4), yf: +(d.couplerPerAg[rank] / maxC).toFixed(3), ecd, t, agGm2: ag });
    }));
    return out;
  });
  const film = { stock: 'hl145', label: 'HL-145', iso: 400, midA: gi400.midA.slice(), dyeYield: gi400.dyeYield.slice(), dyeCap: gi400.dyeCap.slice(), pops, exposureTimeRef: 1 / 125 };
  // where does mid-grey sit? find the exposure that gives GI-400's green density at its mid-grey -> effective speed
  const ref = wedge(gi400, LEgrid), refMid = [0, 1, 2].map((k) => at(ref[k], LEgrid, 0) - ref[k][0]);
  for (let it = 0; it < 8; it++) { // match each record's contrast and mid-grey density to GI-400 by dye yield
    const c = wedge(film, LEgrid);
    for (let k = 0; k < 3; k++) {
      const g = gamma(c[k], LEgrid), gr = gamma(ref[k], LEgrid);
      const f = Math.max(0.2, Math.min(5, gr / Math.max(1e-3, g))); film.dyeYield[k] *= f; film.dyeCap[k] = Math.max(film.dyeCap[k], gi400.dyeCap[k] * film.dyeYield[k] / gi400.dyeYield[k]);
    }
  }
  const c = wedge(film, LEgrid), cg = c[1].map((v) => v - c[1][0]);
  // effective speed: exposure (relative to ISO 400 mid-grey) giving the same green mid density
  let lo = -2, hi = 2; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (at(cg, LEgrid, m) < refMid[1]) lo = m; else hi = m; }
  const shift = (lo + hi) / 2; // log units: >0 means the film needs more light than GI-400
  film.iso = Math.round(400 * Math.pow(10, -shift) / 10) * 10;
  film.midA = gi400.midA.map((m) => m * Math.pow(10, shift)); // box-speed mid-grey for this film
  const fin = wedge(film, LEgrid);
  film.logE = LEgrid; film.fitted = fin.map((r) => r.map((v) => +(v - r[0]).toFixed(4))); film.target = ref.map((r) => r.map((v) => +(v - r[0]).toFixed(4)));
  film.profile = 'film_ultramax400.json';
  film.source = 'Grain structure, silver laydowns and coupler-to-silver ratios from Example 1 of US 5,763,145 (H. G. Ling, Eastman Kodak, 1998). Spectral data and per-grain absorption efficiency borrowed from GI-400.';
  fs.writeFileSync(root + 'data/calib_hl145.json', JSON.stringify(film));
  console.log('HL-145: effective ISO', film.iso, 'gammas', [0, 1, 2].map((k) => gamma(fin[k], LEgrid).toFixed(2)).join(' '), 'vs GI-400', [0, 1, 2].map((k) => gamma(ref[k], LEgrid).toFixed(2)).join(' '));
  console.log('  green density over base at logE -1,0,1,2,3:', [-1, 0, 1, 2, 3].map((x) => (at(fin[1], LEgrid, x) - fin[1][0]).toFixed(2)).join(' '), ' GI-400:', [-1, 0, 1, 2, 3].map((x) => (at(ref[1], LEgrid, x) - ref[1][0]).toFixed(2)).join(' '));
  console.log('  pops per record', pops.map((p) => p.length).join('/'), 'silver total g/m²', pops.flat().reduce((s, p) => s + p.agGm2, 0).toFixed(2));
}

// ---------------- HL-IIE ----------------
function iie(film, chem) {
  const LE = [-1, -0.5, 0, 0.5, 1];
  const N = wedge(film, LE, [1, 1, 1], chem), G = wedge(film, LE, [0, 1, 0], chem);
  const sl = (c) => (c[4] - c[0]) / 2;
  return { ratio: sl(G[1]) / sl(N[1]), gN: [0, 1, 2].map((k) => sl(N[k])) };
}
function buildIIE() {
  const base = iie(gi400, {}), target = base.ratio * (2.84 / 1.96);
  const make = (s) => {
    const film = JSON.parse(JSON.stringify(gi400));
    film.chem = { dirRelease: DEFAULT_CHEM.dirRelease * (1 + 6 * s), wSelf: DEFAULT_CHEM.wSelf * Math.max(0, 1 - s), wCross: DEFAULT_CHEM.wCross * (1 + 4 * s) };
    for (let it = 0; it < 4; it++) { const r = iie(film, film.chem); for (let k = 0; k < 3; k++) film.dyeYield[k] *= base.gN[k] / r.gN[k]; }
    return { film, r: iie(film, film.chem) };
  };
  let lo = 0, hi = 4, best = null;
  for (let i = 0; i < 18; i++) { const s = (lo + hi) / 2; best = make(s); if (best.r.ratio < target) lo = s; else hi = s; }
  const { film, r: fin } = best;
  film.stock = 'hliie'; film.label = 'HL-IIE';
  film.source = 'GI-400 with the interlayer interimage effect raised by the factor in Table VI of US 5,286,613 (W. J. Begley & H. G. Ling, Eastman Kodak, 1994): wash-out DIR coupler chemistry of US 5,272,043.';
  film.iieRatio = { base: +base.ratio.toFixed(3), now: +fin.ratio.toFixed(3), patent: [1.96, 2.84] };
  fs.writeFileSync(root + 'data/calib_hliie.json', JSON.stringify(film));
  console.log('HL-IIE: green gamma ratio', base.ratio.toFixed(2), '->', fin.ratio.toFixed(2), '(target', target.toFixed(2) + ')', 'neutral gammas', fin.gN.map((v) => v.toFixed(3)).join(' '), 'vs', base.gN.map((v) => v.toFixed(3)).join(' '), 'chem', JSON.stringify(film.chem));
}
build145();
buildIIE();
