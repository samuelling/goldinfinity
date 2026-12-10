// Calibrate the physical emulsion against a datasheet's characteristic curves.
// Builds the latent-image LUT from the grain kinetics, then fits, for each colour record,
// the grains of the fast, medium and slow sub-layers (size, spread of sizes, how much light a
// grain absorbs, how much silver is coated), each sub-layer's coupler (the most dye it can make)
// and the dye a unit of developed silver makes while coupler lasts, so that a simulated step
// wedge developed in standard C-41 reproduces the published D–log H curves, and its grain
// reproduces a granularity target (tools/granularity.mjs). The curves alone cannot tell a few
// big grains from many small ones; the granularity can.
// Usage: node tools/calibrate.mjs [ultramax400|gold200|ultramax800]      (FRESH=1: ignore the last fit)
import fs from 'fs';
import * as S from '../js/spectra.js';
import * as K from '../js/kinetics.js';
import { wedge, targetSigma, APERTURE_UM2, V3_500T, V3_50D, V3_200T } from './granularity.mjs';

const stock = process.argv[2] || 'ultramax400';
const cfg = {
  // areas: starting grain sizes (µm² of projected area); pgi: Print Grain Index from the data sheet
  ultramax400: { file: 'film_ultramax400.json', iso: 400, areas: [1.15, 0.45, 0.17], label: 'GI-400', pgi: 46 },
  gold200: { file: 'film_gold200.json', iso: 200, areas: [0.8, 0.32, 0.13], label: 'GI-200', pgi: 44 },
  ultramax800: { file: 'film_ultramax800.json', iso: 800, areas: [1.7, 0.65, 0.24], label: 'GI-800', pgi: 48, sgMax: 1.8 }, // its long straight line needs emulsions of wider latitude
  // the MAX films of 2000–2001 (tools/build_sheet_film.py): MAX Zoom 800 (E-2452) and MAX 400 / MAX Versatility (E-2330)
  maxzoom800: { file: 'film_maxzoom800.json', iso: 800, areas: [1.7, 0.65, 0.24], label: 'MZ-800', pgi: 48, sgMax: 1.8 },
  maxv400: { file: 'film_maxv400.json', iso: 400, areas: [1.15, 0.45, 0.17], label: 'MX-400', pgi: 48 },
  // GOLD 100 (film code GA), its last emulsion, from E-7022 (February 2007)
  gold100: { file: 'film_gold100.json', iso: 100, areas: [0.58, 0.23, 0.1], label: 'GA-100', pgi: 42 },
  // motion-picture negatives for Super ∞: developed in ECN-2 (3 min at 41.1 °C), exposed at about 1/50 s,
  // the tungsten stocks rated and measured under 3200 K; granularity from each stock's own rms curves
  vision3_50d: { file: 'film_vision3_50d.json', iso: 50, areas: [0.55, 0.22, 0.1], label: 'V3-50D', grainTable: V3_50D, sgMax: 1.8, ...motion(5500) },
  vision3_200t: { file: 'film_vision3_200t.json', iso: 200, areas: [0.8, 0.32, 0.13], label: 'V3-200T', grainTable: V3_200T, sgMax: 1.8, ...motion(3200) },
  vision3_500t: { file: 'film_vision3_500t.json', iso: 500, areas: [1.15, 0.45, 0.17], label: 'V3-500T', grainTable: V3_500T, pgi: 40, sgMax: 1.8, ...motion(3200) },
}[stock];
function motion(illK) { return { illK, texp: 1 / 50, chem: { tempC: 41.1, timeS: 180 } }; }
const root = new URL('..', import.meta.url).pathname;
const prof = S.prepareProfile(JSON.parse(fs.readFileSync(root + 'data/' + cfg.file)));

let lut;
const lutPath = root + 'data/lut.json';
if (fs.existsSync(lutPath) && !process.env.REBUILD) {
  lut = Float32Array.from(JSON.parse(fs.readFileSync(lutPath)).data);
} else {
  console.log('building latent-image LUT…');
  lut = K.buildLUT(K.DEFAULT_KIN, 3000, 11);
  fs.writeFileSync(lutPath, JSON.stringify({ kinetics: K.DEFAULT_KIN, mu: K.LUT_MU, T: K.LUT_T, trials: 3000, data: Array.from(lut, (v) => +v.toFixed(4)) }));
}

const spd = Float64Array.from(S.LAMBDA, (l) => S.planck(l, cfg.illK || 5500));
const midA = S.layerFluence(S.photonFluenceForExposure(spd, S.midgrayH(cfg.iso)), prof);
console.log('mid-grey layer fluence (photons/µm², peak-equivalent):', midA.map((v) => v.toFixed(1)).join(' '));

const LOGE = []; for (let x = -2.6; x <= 3.6001; x += 0.2) LOGE.push(+x.toFixed(2));
const target = [0, 1, 2].map((k) => LOGE.map((x) => S.interpCurve(prof.logE, prof.curves[k], x)));
const Texp = cfg.texp || 1 / 100;

const W_GRAIN = +(process.env.W_GRAIN || 0.06); // weight of the granularity term against the curves
const ETA_MAX = +(process.env.ETA_MAX || 0.1), SG_MAX = cfg.sgMax || 1.3, SA_MAX = 0.5, Y_MAX = 3, COV_REF = 4.5, W_SILVER = 0.02;
const A_MIN = 0.1, A_MAX = 9;                   // grain area limits, µm² (about 0.36 to 3.4 µm across)

// par[k] = [ls, sg, cv, cp] × (fast, medium, slow), yield, lgA × 3
//   ls log10(eta · area): photons a grain absorbs per photon/µm²     sg spread of ln(eta · area): the first
//                                                                     SA_MAX of it is spread of size, the rest of eta
//   cv silver coverage, µm² of grain per µm² of film                  cp coupler: the layer's most dye
//   lgA log10(area / starting area)
function makeFilm(par) {
  return {
    pops: par.map((p) => [0, 1, 2].map((j) => { const area = cfg.areas[j] * Math.pow(10, p[13 + j]);
      const sg = Math.abs(p[4 * j + 1]), sa = Math.min(sg, SA_MAX);
      return { area, eta: Math.pow(10, p[4 * j]) / area, sigma: sa, etaSpread: sg - sa, coverage: Math.abs(p[4 * j + 2]) }; })),
    dyeYield: par.map((p) => { const y = Math.abs(p[12]); return [y, y, y]; }),
    dyeCap: par.map((p) => [0, 1, 2].map((j) => Math.abs(p[4 * j + 3]) + 0.02)),
  };
}
const Awedge = [0, 1, 2].map((k) => LOGE.map((x) => midA[k] * Math.pow(10, x)));
function simulateWedge(film) { // net densities and granularity (48 µm aperture) of every step
  const w = wedge(film, { lut, A: Awedge, Texp, chem: cfg.chem || {} });
  return { dens: w.dye.map((d) => { const m = d[0]; return d.map((v) => v - m); }), sigma: w.sigma };
}
const grainTarget = (k, netD) => targetSigma(k, netD, cfg.pgi, cfg.grainTable);
function loss(par, parts) {
  const film = makeFilm(par), sim = simulateWedge(film);
  let e = 0, eg = 0;
  for (let k = 0; k < 3; k++) for (let i = 0; i < LOGE.length; i++) {
    const w = LOGE[i] > -1.8 && LOGE[i] < 2.8 ? 1 : 0.4; e += w * (sim.dens[k][i] - target[k][i]) ** 2;
    // granularity, where the data sheet's kind of measurement exists (above the fog, below the shoulder)
    const d = sim.dens[k][i];
    if (d > 0.08 && d < 1.9) eg += Math.log10(Math.max(1e-5, sim.sigma[k][i]) / grainTarget(k, d)) ** 2;
  }
  if (parts) { parts.curves = e; parts.grain = eg; }
  e += W_GRAIN * eg;
  // gentle priors: keep the grains physical
  par.forEach((p, k) => {
    let cov = 0;
    for (let j = 0; j < 3; j++) {
      const sg = Math.abs(p[4 * j + 1]); if (sg > SG_MAX) e += (sg - SG_MAX) ** 2;
      // eta is the share of the light falling on a grain that it absorbs: a thin dyed crystal takes a
      // few percent, a tenth at most. (Speed then has to come from the grain's size, as in real film.)
      // (the most efficient grains of the emulsion, two spreads up, may reach three times the limit)
      const eta = film.pops[k][j].eta; if (eta > ETA_MAX) e += 2 * Math.log10(eta / ETA_MAX) ** 2;
      const etaTop = eta * Math.exp(2 * film.pops[k][j].etaSpread); if (etaTop > 3 * ETA_MAX) e += 2 * Math.log10(etaTop / (3 * ETA_MAX)) ** 2;
      const cv = Math.abs(p[4 * j + 2]); cov += cv; if (cv < 0.15) e += 0.02 * (0.15 - cv);
      const a = film.pops[k][j].area; if (a > A_MAX) e += Math.log10(a / A_MAX) ** 2; if (a < A_MIN) e += Math.log10(A_MIN / a) ** 2;
    }
    // fast > medium > slow in sensitivity (that is what the sub-layers are), and in grain size
    if (p[4] > p[0] - 0.3) e += (p[4] - p[0] + 0.3) ** 2; if (p[8] > p[4] - 0.3) e += (p[8] - p[4] + 0.3) ** 2;
    for (let j = 0; j < 2; j++) { const r = Math.log10(film.pops[k][j + 1].area / film.pops[k][j].area); if (r > -0.1) e += (r + 0.1) ** 2; }
    // silver: a record of a film like this carries about 2 g/m² (coverage 1 ≈ 0.45 g/m² for crystals 0.12 µm thick)
    e += W_SILVER * Math.log10(cov / COV_REF) ** 2;
    // dye per unit of silver with coupler to spare: stoichiometry allows about 5 at this thickness, practice a third of that
    const y = Math.abs(p[12]); if (y > Y_MAX) e += (y - Y_MAX) ** 2; if (y < 0.3) e += (0.3 - y) ** 2;
  });
  return e;
}
function nelderMead(f, x0, steps, iters) {
  const n = x0.length; let pts = [x0.slice()];
  for (let i = 0; i < n; i++) { const x = x0.slice(); x[i] += steps[i]; pts.push(x); }
  let vals = pts.map(f);
  for (let it = 0; it < iters; it++) {
    const idx = vals.map((v, i) => i).sort((a, b) => vals[a] - vals[b]); pts = idx.map((i) => pts[i]); vals = idx.map((i) => vals[i]);
    const c = new Array(n).fill(0); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c[j] += pts[i][j] / n;
    const w = pts[n], xr = c.map((v, j) => v + (v - w[j])), fr = f(xr);
    if (fr < vals[0]) { const xe = c.map((v, j) => v + 2 * (v - w[j])), fe = f(xe); if (fe < fr) { pts[n] = xe; vals[n] = fe; } else { pts[n] = xr; vals[n] = fr; } }
    else if (fr < vals[n - 1]) { pts[n] = xr; vals[n] = fr; }
    else { const xc = c.map((v, j) => v + 0.5 * (w[j] - v)), fc = f(xc);
      if (fc < vals[n]) { pts[n] = xc; vals[n] = fc; }
      else { for (let i = 1; i <= n; i++) { pts[i] = pts[i].map((v, j) => pts[0][j] + 0.5 * (v - pts[0][j])); vals[i] = f(pts[i]); } } }
  }
  const b = vals.indexOf(Math.min(...vals)); return { x: pts[b], f: vals[b] };
}

// initial guess: the last fit if there is one, else the datasheet's own sub-layer decomposition
const model = prof.model, lastPath = root + `data/calib_${stock}.json`;
let par;
// START=<another film's calib>,<log10 speed-up>: begin from that film's grains, made faster or slower
const [startFile, startShift] = (process.env.START || '').split(',');
const lastFit = startFile ? JSON.parse(fs.readFileSync(root + startFile)) : fs.existsSync(lastPath) && !process.env.FRESH ? JSON.parse(fs.readFileSync(lastPath)) : null;
if (lastFit && Array.isArray(lastFit.dyeCap[0])) {
  par = lastFit.pops.map((layer, k) => [...layer.flatMap((q, j) => [Math.log10(q.eta * q.area) + (+startShift || 0), q.sigma + (q.etaSpread || 0), q.coverage, lastFit.dyeCap[k][j] - 0.02]), lastFit.dyeYield[k][0], ...layer.map((q, j) => Math.log10(q.area / cfg.areas[j]))]);
} else {
  // each sub-layer of the decomposition: a density step of height a centred at log exposure c.
  // Start with silver for twice the dye the coupler allows, and grains a few times the starting size.
  const Y0 = 1.5, A0 = [0.5, 0.3, 0.1];
  par = [0, 1, 2].map((k) => {
    const p = [];
    for (let j = 0; j < 3; j++) {
      const c = model.centers[k][j], sg = model.sigmas[k][j], a = model.amplitudes[k][j];
      p.push(Math.log10(5.1 / (midA[k] * Math.pow(10, c + 0.3))), Math.min(0.6, Math.LN10 * Math.sqrt(Math.max(0.02, sg * sg - 0.06))), 2 * a / Y0, a * 1.1);
    }
    p.push(Y0, ...A0);
    return p;
  });
}
const report = (tag) => { const q = {}; const l = loss(par, q); console.log(tag, 'loss', l.toFixed(5), ' curves', q.curves.toFixed(4), `(rms ${Math.sqrt(q.curves / (3 * LOGE.length)).toFixed(3)} D)`, ' grain', q.grain.toFixed(3)); };
report('initial');
const init = par.map((p) => p.slice());
const ROUNDS = +(process.env.ROUNDS || 6);
for (let round = 0; round < ROUNDS; round++) {
  for (let k = 0; k < 3; k++) {
    const f = (x) => { const q = par.map((p) => p.slice()); q[k] = x; return loss(q); };
    const r = nelderMead(f, par[k], [0.15, 0.1, 0.3, 0.1, 0.15, 0.1, 0.3, 0.1, 0.15, 0.1, 0.3, 0.1, 0.2, 0.15, 0.15, 0.15], +(process.env.ITERS || 1200));
    par[k] = r.x;
    // restart sub-layers that collapsed
    for (let j = 0; j < 3; j++) if (Math.abs(par[k][4 * j + 2]) < 0.12) for (let q = 0; q < 4; q++) par[k][4 * j + q] = init[k][4 * j + q];
  }
  report('round ' + round);
}
const film = makeFilm(par);
const simAll = simulateWedge(film), sim = simAll.dens;
const grainT = sim.map((d, k) => d.map((v) => +grainTarget(k, v).toFixed(5)));
for (let i = 0; i < LOGE.length; i += 3) console.log(LOGE[i].toFixed(1).padStart(5), [0, 1, 2].map((k) => `${sim[k][i].toFixed(2)}/${target[k][i].toFixed(2)}`).join('  '), '  σ×1000', [0, 1, 2].map((k) => `${(1000 * simAll.sigma[k][i]).toFixed(1)}/${(1000 * grainT[k][i]).toFixed(1)}`).join('  '));
const names = ['fast', 'medium', 'slow'];
film.pops.forEach((layer, k) => layer.forEach((p, j) => console.log('RGB'[k], names[j], `area ${p.area.toFixed(3)} µm² (${(2 * Math.sqrt(p.area / Math.PI)).toFixed(2)} µm)  eta ${p.eta.toFixed(3)}  spread: size ${p.sigma.toFixed(2)} eta ${p.etaSpread.toFixed(2)}  coverage ${p.coverage.toFixed(2)}  coupler ${film.dyeCap[k][j].toFixed(2)} D  (silver could make ${(film.dyeYield[k][j] * p.coverage).toFixed(2)})`)));
console.log('dye per unit silver', film.dyeYield.map((v) => v[0].toFixed(3)));
const outFilm = { stock, label: cfg.label, iso: cfg.iso, midA, exposureTimeRef: Texp, profile: cfg.file, ...(cfg.chem ? { chem: cfg.chem, illK: cfg.illK } : {}), ...film, logE: LOGE, fitted: sim, target,
  grain: { apertureUm2: APERTURE_UM2, pgi: cfg.pgi, fitted: simAll.sigma.map((r) => r.map((v) => +v.toFixed(5))), target: grainT } };
fs.writeFileSync(root + `data/calib_${stock}.json`, JSON.stringify(outFilm));
console.log('wrote', `data/calib_${stock}.json`);
