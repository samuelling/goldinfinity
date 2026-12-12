// Film stocks built from Hans G. Ling's Kodak patents.
//
// HL-145 — the multilayer colour negative of Example 1 in US 5,763,145 (Ling, 1998). The patent
//   lists, layer by layer, the emulsions (tabular grains: equivalent circular diameter × thickness),
//   their silver laydown, and the image coupler coated with them. Those go straight into the model:
//   grain sizes and thicknesses, silver, and each layer's coupler as the most dye it can make.
//   Not in the patent: how much light its grains absorb, and how much dye its couplers make.
//   The spread of sensitivity within each emulsion is taken from GI-400 (by speed class). Five
//   numbers per record are then set so that the film's tone curve comes as near GI-400's as its
//   layers allow (the patent's film is taken to be a 400-speed film developed to normal contrast):
//   the light absorbed by the grains of its fast, medium and slow emulsions, the density a gram of
//   its coupler gives, and the dye a unit of silver makes while coupler lasts.
//   Where grain shows and how coarse it is, and what is left of the difference in the curves, are
//   the patent structure's own.
// HL-IIE — GI-400 with the interlayer interimage effect raised the way Begley & Ling's
//   wash-out DIR couplers do (US 5,272,043; US 5,286,613): in US 5,286,613 Table VI the
//   green "gamma of green ÷ gamma of neutral" rises from 1.96 to 2.84 (×1.45) as the
//   wash-out DIR replaces the conventional one, with neutral contrast held. Here the DIR
//   inhibitor is made to act across layers rather than within its own layer until the
//   model's ratio rises by the same factor, and dye is rescaled to hold neutral gamma.
// Usage: node tools/build_homages.mjs
import fs from 'fs';
import * as S from '../js/spectra.js';
import { DEFAULT_CHEM } from '../js/develop.js';
import { wedge as grainWedge, targetSigma } from './granularity.mjs';

const root = new URL('..', import.meta.url).pathname;
const read = (f) => JSON.parse(fs.readFileSync(root + f));
const lut = Float32Array.from(read('data/lut.json').data);
const gi400 = read('data/calib_ultramax400.json');

// densities (and granularity) of a wedge; mask: which records are exposed (the others get none)
function wedgeFull(film, LE, mask = [1, 1, 1], chem = film.chem || {}) {
  return grainWedge(film, { lut, A: film.midA.map((m, k) => LE.map((le) => m * Math.pow(10, mask[k] ? le : -3))), Texp: 1 / 125, chem });
}
const wedge = (film, LE, mask, chem) => wedgeFull(film, LE, mask, chem).dye;
const LEgrid = []; for (let x = -2.6; x <= 3.6001; x += 0.2) LEgrid.push(+x.toFixed(2));
const at = (curve, LE, x) => S.interpCurve(LE, curve, x);
const gamma = (c, LE) => (at(c, LE, 0.6) - at(c, LE, -0.6)) / 1.2;

// ---------------- HL-145 ----------------
// Per record, the layers as coated (0 fast, 1 medium, 2 slow): the layer's image coupler (g/m²) and its
// emulsions as [ECD µm, thickness µm, Ag g/m², speed class]. The speed class (0 fast, 1 medium, 2 slow)
// only says whose light absorption and spread the emulsion borrows from GI-400.
const P145 = {
  R: [{ coupler: 0.226, em: [[1.87, 0.13, 0.926, 0]] }, { coupler: 0.392, em: [[1.144, 0.12, 0.101, 1], [0.997, 0.114, 0.732, 1]] }, { coupler: 0.403, em: [[0.532, 0.122, 0.560, 2], [0.53, 0.08, 0.538, 2]] }],
  G: [{ coupler: 0.140, em: [[2.67, 0.137, 0.969, 0]] }, { coupler: 0.140, em: [[1.144, 0.12, 1.033, 1], [0.779, 0.144, 0.592, 1]] }, { coupler: 0.301, em: [[0.671, 0.12, 0.334, 2]] }],
  // the yellow record has a fast and a slow layer only; the slow layer holds three emulsions. The fast
  // layer's 3-D grain (1.02 µm) is given the thickness of a sphere's volume over its projected area.
  B: [{ coupler: 0.355, em: [[1.02, 0.68, 0.614, 0]] }, { coupler: 1.012, em: [[1.67, 0.135, 0.452, 1], [0.77, 0.14, 0.409, 2], [0.54, 0.08, 0.237, 2]] }],
};
const AG_PER_UM3 = 6.473 * 0.574; // g/cm³ of silver in AgBr = 1e-12 g/µm³ per unit
const T_REF = 0.12;               // µm: the crystal thickness silver is counted in (js/emulsion.js)
function nm2(f, x0, steps, iters) { // Nelder–Mead for a couple of parameters
  const n = x0.length; let pts = [x0.slice()]; for (let i = 0; i < n; i++) { const x = x0.slice(); x[i] += steps[i]; pts.push(x); }
  let vals = pts.map(f);
  for (let it = 0; it < iters; it++) {
    const idx = vals.map((v, i) => i).sort((a, b) => vals[a] - vals[b]); pts = idx.map((i) => pts[i]); vals = idx.map((i) => vals[i]);
    const c = new Array(n).fill(0); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c[j] += pts[i][j] / n;
    const w = pts[n], xr = c.map((v, j) => 2 * v - w[j]), fr = f(xr);
    if (fr < vals[n - 1]) { pts[n] = xr; vals[n] = fr; } else { const xc = c.map((v, j) => (v + w[j]) / 2), fc = f(xc); if (fc < vals[n]) { pts[n] = xc; vals[n] = fc; } else for (let i = 1; i <= n; i++) { pts[i] = pts[i].map((v, j) => (v + pts[0][j]) / 2); vals[i] = f(pts[i]); } }
  }
  const b = vals.indexOf(Math.min(...vals)); return pts[b];
}
function build145() {
  const coupler = ['R', 'G', 'B'].map((rec) => [0, 1, 2].map((r) => (P145[rec][r] ? P145[rec][r].coupler : 0)));
  // per record: [density per g/m² of coupler, dye per unit of silver while coupler lasts,
  //              log10 of the photons absorbed per grain against GI-400's emulsion of the same class: fast, medium, slow]
  const par = [0, 1, 2].map((k) => [3, gi400.dyeYield[k][0], 0, 0, 0]);
  const film = { stock: 'hl145', label: 'HL-145', iso: 400, midA: gi400.midA.slice(), pops: null, exposureTimeRef: 1 / 125, dyeYield: null, dyeCap: null };
  const apply = () => {
    film.pops = ['R', 'G', 'B'].map((rec, k) => P145[rec].flatMap((layer, rank) => layer.em.map(([ecd, t, ag, cls]) => {
      const area = Math.PI / 4 * ecd * ecd, like = gi400.pops[k][cls];
      return { area: +area.toFixed(4), thick: +(t / T_REF).toFixed(3), rank,
        eta: like.eta * like.area / area * Math.pow(10, par[k][2 + cls]), sigma: like.sigma, etaSpread: like.etaSpread || 0,
        coverage: +(ag / (AG_PER_UM3 * t)).toFixed(4), ecd, t, agGm2: ag };
    })));
    film.dyeCap = coupler.map((c, k) => c.map((g) => Math.max(0.02, Math.abs(par[k][0]) * g)));
    film.dyeYield = par.map((p) => { const y = Math.abs(p[1]); return [y, y, y]; });
  };
  apply();
  const ref = wedge(gi400, LEgrid).map((r) => r.map((v) => v - r[0]));
  const span = LEgrid.map((x, i) => (x >= -1.8 && x <= 2.8 ? i : -1)).filter((i) => i >= 0);
  for (let round = 0; round < 5; round++) for (let k = 0; k < 3; k++) {
    const f = (x) => { const keep = par[k]; par[k] = x; apply(); const c = wedge(film, LEgrid)[k]; par[k] = keep; return span.reduce((e, i) => e + (c[i] - c[0] - ref[k][i]) ** 2, 0) + (Math.abs(x[1]) > 3 ? (Math.abs(x[1]) - 3) ** 2 : 0)
      + [2, 3, 4].reduce((q, j) => q + (Math.abs(x[j]) > 1 ? (Math.abs(x[j]) - 1) ** 2 : 0), 0); }; // within ten times GI-400's
    const x = nm2(f, par[k], [0.4, 0.3, 0.2, 0.2, 0.2], 260); par[k] = [Math.abs(x[0]), Math.abs(x[1]), x[2], x[3], x[4]];
  }
  apply();
  const pops = film.pops; pops.flat().forEach((p) => { p.eta = +p.eta.toFixed(5); });
  const w = wedgeFull(film, LEgrid), fin = w.dye.map((r) => r.map((v) => v - r[0]));
  film.logE = LEgrid; film.fitted = fin.map((r) => r.map((v) => +v.toFixed(4))); film.target = ref.map((r) => r.map((v) => +v.toFixed(4)));
  film.grain = { apertureUm2: Math.PI * 576, fitted: w.sigma.map((r) => r.map((v) => +v.toFixed(5))) };
  film.couplerGm2 = coupler; film.densityPerGramCoupler = par.map((p) => +p[0].toFixed(3)); film.absorbedVsGI400 = par.map((p) => [2, 3, 4].map((j) => +Math.pow(10, p[j]).toFixed(3)));
  film.profile = 'film_ultramax400.json';
  film.source = 'Grain sizes and thicknesses, silver laydowns and coupler laydowns, layer by layer, from Example 1 of US 5,763,145 (H. G. Ling, Eastman Kodak, 1998). Spectral data from GI-400; the light absorbed by the grains of each emulsion, and the dye the couplers and silver make, set so the tone curve comes as near that of GI-400 as the layers allow.';
  fs.writeFileSync(root + 'data/calib_hl145.json', JSON.stringify(film));
  const rms = Math.sqrt(span.reduce((e, i) => e + [0, 1, 2].reduce((q, k) => q + (fin[k][i] - ref[k][i]) ** 2, 0), 0) / (3 * span.length));
  console.log('HL-145: gammas', [0, 1, 2].map((k) => gamma(fin[k], LEgrid).toFixed(2)).join(' '), 'vs GI-400', [0, 1, 2].map((k) => gamma(ref[k], LEgrid).toFixed(2)).join(' '), ' curve differs from GI-400 by', rms.toFixed(3), 'D rms');
  console.log('  photons absorbed per grain against GI-400 emulsions of the same class (fast/medium/slow)', film.absorbedVsGI400.map((a) => a.join('/')).join('  '), ' eta of the fast grains', pops.map((l) => l[0].eta.toFixed(3)).join(' '));
  console.log('  density per g/m² coupler', film.densityPerGramCoupler.join(' '), ' dye per unit silver', film.dyeYield.map((y) => y[0].toFixed(2)).join(' '), ' coupler caps', film.dyeCap.map((c) => c.map((v) => v.toFixed(2)).join('/')).join('  '));
  for (const x of [-2, -1, 0, 1, 2, 3]) { const i = LEgrid.indexOf(x); console.log(String(x).padStart(4), ' D over base', fin.map((r) => r[i].toFixed(2)).join(' '), ' GI-400', ref.map((r) => r[i].toFixed(2)).join(' '), ' σ×1000', w.sigma.map((r) => (1000 * r[i]).toFixed(1)).join(' '), ' (GI-400\'s target:', [0, 1, 2].map((k) => (1000 * targetSigma(k, fin[k][i], 46)).toFixed(1)).join(' ') + ')'); }
  console.log('  emulsions per record', pops.map((p) => p.length).join('/'), 'silver total g/m²', pops.flat().reduce((s, p) => s + p.agGm2, 0).toFixed(2));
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
    // hold neutral contrast: scale each record's dye (what silver makes and what the coupler allows) together
    for (let it = 0; it < 4; it++) { const r = iie(film, film.chem); for (let k = 0; k < 3; k++) { const f = base.gN[k] / r.gN[k]; film.dyeYield[k] = film.dyeYield[k].map((v) => v * f); film.dyeCap[k] = film.dyeCap[k].map((v) => v * f); } }
    return { film, r: iie(film, film.chem) };
  };
  let lo = 0, hi = 4, best = null;
  for (let i = 0; i < 18; i++) { const s = (lo + hi) / 2; best = make(s); if (best.r.ratio < target) lo = s; else hi = s; }
  const { film, r: fin } = best;
  film.stock = 'hliie'; film.label = 'HL-IIE';
  { const w = wedgeFull(film, LEgrid); film.fitted = w.dye.map((r) => r.map((v) => +(v - r[0]).toFixed(4))); film.grain = { ...film.grain, fitted: w.sigma.map((r) => r.map((v) => +v.toFixed(5))) }; }
  film.source = 'GI-400 with the interlayer interimage effect raised by the factor in Table VI of US 5,286,613 (W. J. Begley & H. G. Ling, Eastman Kodak, 1994): wash-out DIR coupler chemistry of US 5,272,043.';
  film.iieRatio = { base: +base.ratio.toFixed(3), now: +fin.ratio.toFixed(3), patent: [1.96, 2.84] };
  fs.writeFileSync(root + 'data/calib_hliie.json', JSON.stringify(film));
  console.log('HL-IIE: green gamma ratio', base.ratio.toFixed(2), '->', fin.ratio.toFixed(2), '(target', target.toFixed(2) + ')', 'neutral gammas', fin.gN.map((v) => v.toFixed(3)).join(' '), 'vs', base.gN.map((v) => v.toFixed(3)).join(' '), 'chem', JSON.stringify(film.chem));
}
// HL-145 is now built by tools/patent/build_hl145.mjs (dye side from the patent's couplers, fitted to the data sheet's
// curves and grain); `node tools/build_homages.mjs 145` rebuilds the first version instead.
if (process.argv[2] === '145') build145();
buildIIE();
