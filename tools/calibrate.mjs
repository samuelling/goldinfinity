// Calibrate the physical emulsion against a datasheet's characteristic curves.
// Builds the latent-image LUT from the grain kinetics, then fits, for each colour record,
// the sensitivity (photon absorption x size), size spread and silver coverage of the fast,
// medium and slow sub-layers, and the dye yield/coupler capacity, so that a simulated
// step wedge developed in standard C-41 reproduces the published D–log H curves.
// Usage: node tools/calibrate.mjs [ultramax400|gold200|ultramax800]
import fs from 'fs';
import * as S from '../js/spectra.js';
import * as K from '../js/kinetics.js';
import { expectedCoverage, populations, NCAT } from '../js/emulsion.js';
import { createDevelop } from '../js/develop.js';

const stock = process.argv[2] || 'ultramax400';
const cfg = {
  ultramax400: { file: 'film_ultramax400.json', iso: 400, areas: [1.15, 0.45, 0.17], label: 'GI-400' },
  gold200: { file: 'film_gold200.json', iso: 200, areas: [0.8, 0.32, 0.13], label: 'GI-200' },
  ultramax800: { file: 'film_ultramax800.json', iso: 800, areas: [1.7, 0.65, 0.24], label: 'GI-800' },
}[stock];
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

const spd = Float64Array.from(S.LAMBDA, (l) => S.planck(l, 5500));
const midA = S.layerFluence(S.photonFluenceForExposure(spd, S.midgrayH(cfg.iso)), prof);
console.log('mid-grey layer fluence (photons/µm², peak-equivalent):', midA.map((v) => v.toFixed(1)).join(' '));

const LOGE = []; for (let x = -2.6; x <= 3.6001; x += 0.2) LOGE.push(+x.toFixed(2));
const target = [0, 1, 2].map((k) => LOGE.map((x) => S.interpCurve(prof.logE, prof.curves[k], x)));
const Texp = 1 / 100;
const YF = [0.35, 0.65, 1.0]; // relative coupler level of fast / medium / slow sub-layers

function makeFilm(par) { // par[k] = [ls0, sg0, cv0, ls1, sg1, cv1, ls2, sg2, cv2, yield, cap]
  return {
    pops: par.map((p) => [0, 1, 2].map((j) => ({ area: cfg.areas[j], yf: YF[j], eta: Math.pow(10, p[3 * j]) / cfg.areas[j], sigma: Math.abs(p[3 * j + 1]), coverage: Math.abs(p[3 * j + 2]) }))),
    dyeYield: par.map((p) => Math.abs(p[9])), dyeCap: par.map((p) => Math.abs(p[10]) + 0.5),
  };
}
function simulateWedge(film) {
  const pops = populations(film);
  const N = LOGE.length, Sarr = new Float32Array(N * 3 * NCAT), tmp = new Float64Array(NCAT);
  for (let i = 0; i < N; i++) for (let k = 0; k < 3; k++) {
    expectedCoverage(pops[k], midA[k] * Math.pow(10, LOGE[i]), Texp, lut, tmp);
    for (let q = 0; q < NCAT; q++) Sarr[(i * 3 + k) * NCAT + q] = tmp[q];
  }
  const dv = createDevelop({ W: N, H: 1, S: Sarr, pxUm: 1000, film, cell: 1, diffusion: false });
  while (dv.t < dv.P.timeS - 1e-6) dv.step(1);
  const out = dv.render({});
  return [0, 1, 2].map((k) => { const d = LOGE.map((_, i) => out.dye[i * 3 + k]); const m = d[0]; return d.map((v) => v - m); });
}
function loss(par) {
  const sim = simulateWedge(makeFilm(par));
  let e = 0;
  for (let k = 0; k < 3; k++) for (let i = 0; i < LOGE.length; i++) { const w = LOGE[i] > -1.8 && LOGE[i] < 2.8 ? 1 : 0.4; e += w * (sim[k][i] - target[k][i]) ** 2; }
  // gentle priors: keep sigma and sensitivity physical
  for (const p of par) {
    for (let j = 0; j < 3; j++) {
      const sg = Math.abs(p[3 * j + 1]); if (sg > 1.6) e += (sg - 1.6) ** 2;
      // a grain cannot absorb more photons than land on it: eta <= 1
      const eta = Math.pow(10, p[3 * j]) / cfg.areas[j]; if (eta > 0.9) e += 0.05 * Math.log10(eta / 0.9) ** 2 + 0.01;
      if (Math.abs(p[3 * j + 2]) < 0.15) e += 0.02 * (0.15 - Math.abs(p[3 * j + 2]));
    }
    // fast > medium > slow in sensitivity (that is what the sub-layers are)
    if (p[3] > p[0] - 0.3) e += (p[3] - p[0] + 0.3) ** 2; if (p[6] > p[3] - 0.3) e += (p[6] - p[3] + 0.3) ** 2;
    // keep total silver plausible (coverage 1 ≈ 0.45 g/m² Ag for 0.12 µm thick tabular grains)
    const cov = Math.abs(p[2]) + Math.abs(p[5]) + Math.abs(p[8]); if (cov > 6) e += 0.01 * (cov - 6) ** 2;
  }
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

// initial guess from the datasheet's own sub-layer decomposition
const model = prof.model;
let par = [0, 1, 2].map((k) => {
  const p = [];
  for (let j = 0; j < 3; j++) {
    const c = model.centers[k][j], s = model.sigmas[k][j], a = model.amplitudes[k][j];
    p.push(Math.log10(5.1 / (midA[k] * Math.pow(10, c))), Math.LN10 * Math.sqrt(Math.max(0.05, s * s - 0.06)), a / (0.5 * 0.85 * YF[j]));
  }
  p.push(0.5, 2.6);
  return p;
});
console.log('initial loss', loss(par).toFixed(4));
const init = par.map((p) => p.slice());
for (let round = 0; round < 5; round++) {
  for (let k = 0; k < 3; k++) {
    const f = (x) => { const q = par.map((p) => p.slice()); q[k] = x; return loss(q); };
    const r = nelderMead(f, par[k], [0.15, 0.15, 0.2, 0.15, 0.15, 0.2, 0.15, 0.15, 0.2, 0.08, 0.3], 700);
    par[k] = r.x;
    // restart sub-layers that collapsed
    for (let j = 0; j < 3; j++) if (Math.abs(par[k][3 * j + 2]) < 0.12) { par[k][3 * j] = init[k][3 * j]; par[k][3 * j + 1] = init[k][3 * j + 1]; par[k][3 * j + 2] = init[k][3 * j + 2]; }
  }
  console.log('round', round, 'loss', loss(par).toFixed(5));
}
const film = makeFilm(par);
const sim = simulateWedge(film);
for (let i = 0; i < LOGE.length; i += 3) console.log(LOGE[i].toFixed(1).padStart(5), [0, 1, 2].map((k) => `${sim[k][i].toFixed(2)}/${target[k][i].toFixed(2)}`).join('  '));
const names = ['fast', 'medium', 'slow'];
film.pops.forEach((layer, k) => layer.forEach((p, j) => console.log('RGB'[k], names[j], `yf ${p.yf} area ${p.area} µm²  eta ${p.eta.toFixed(3)}  sigma ${p.sigma.toFixed(2)}  coverage ${p.coverage.toFixed(2)}`)));
console.log('dye yield', film.dyeYield.map((v) => v.toFixed(3)), 'cap', film.dyeCap.map((v) => v.toFixed(2)));
const outFilm = { stock, label: cfg.label, iso: cfg.iso, midA, exposureTimeRef: Texp, profile: cfg.file, ...film, logE: LOGE, fitted: sim, target };
fs.writeFileSync(root + `data/calib_${stock}.json`, JSON.stringify(outFilm));
console.log('wrote', `data/calib_${stock}.json`);
