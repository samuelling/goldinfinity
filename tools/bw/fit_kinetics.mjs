// Latent-image kinetics for a black-and-white film, fitted to the reciprocity table in its Kodak data sheet.
// The engine's grain model (js/kinetics.js: Gurney–Mott nucleation and growth, event by event) has two
// clocks that make reciprocity failure: tau1, how long a lone silver atom lasts before it re-ionises (too
// little light: atoms decay before a partner arrives), and tauIon, the ionic step (too much light at once:
// electrons arrive faster than silver ions can follow, and scatter onto new sites). Kodak's table gives the
// extra exposure each film needs at each shutter time; here those two clocks (and how strongly concurrent
// electrons scatter) are chosen so that a grain's 50 % latent-image threshold moves by the same amounts.
// Usage: node tools/bw/fit_kinetics.mjs trix400|plusx125|tmax400|techpan|p3200   → data/kin_<film>.json (+ its LUT)
import fs from 'fs';
import * as K from '../../js/kinetics.js';

// extra exposure in stops at each time (seconds), relative to 1/100 s (Kodak F-4017, F-4018, F-4043)
export const RECIPROCITY = {
  trix400: [[1e-5, 1], [1e-4, 0.5], [1e-3, 0], [1e-2, 0], [1e-1, 0], [1, 1], [10, 2], [100, 3]],
  plusx125: [[1e-5, 1], [1e-4, 0.5], [1e-3, 0], [1e-2, 0], [1e-1, 0], [1, 1], [10, 2], [100, 3]],
  tmax400: [[1e-4, 0], [1e-3, 0], [1e-2, 0], [1e-1, 0], [1, 0], [10, 1 / 3], [100, 1.5]],
  // P-255: none from 1/10,000 s to 1 s (the sheet changes development instead), +½ stop at 10 s, +1½ at 100 s
  techpan: [[1e-4, 0], [1e-3, 0], [1e-2, 0], [1e-1, 0], [1, 0], [10, 0.5], [100, 1.5]],
  // F-4001 lists none from 1/10,000 s to 1 s and stops there: past it, T-MAX 400's (the same T-GRAIN family)
  p3200: [[1e-4, 0], [1e-3, 0], [1e-2, 0], [1e-1, 0], [1, 0], [10, 1 / 3], [100, 1.5]],
};
const film = process.argv[2] || 'trix400';
// GRAIN_TARGET: the same table re-aimed for a single grain. A film's speed point sits on its slowest-to-respond grains,
// so it loses more speed in a long exposure than a typical grain does; tools/bw/calibrate_bw.mjs reports the film-level
// figures, and the grain-level aim is scaled until they match Kodak's.
const target = process.env.GRAIN_TARGET ? JSON.parse(process.env.GRAIN_TARGET) : RECIPROCITY[film];
const root = new URL('../..', import.meta.url).pathname;

// photons a grain must absorb for an even chance of a latent image, at exposure time T
function threshold(P, T, trials = 1500) {
  let lo = 0.5, hi = 4000;
  for (let it = 0; it < 16; it++) {
    const m = Math.sqrt(lo * hi), rand = K.rng(1234 + Math.round(Math.log10(T) * 10));   // common random numbers
    let c = 0; for (let k = 0; k < trials; k++) if (K.simulateGrain(K.poisson(m, rand), T, P, rand) >= P.nc) c++;
    if (c / trials < 0.5) lo = m; else hi = m;
  }
  return Math.sqrt(lo * hi);
}
const params = (x) => ({ ...K.DEFAULT_KIN, tau1: Math.pow(10, x[0]), tauIon: Math.pow(10, x[1]), dispersity: Math.min(0.98, Math.max(0.05, x[2])) });
function curve(P) { const ref = threshold(P, 1e-2); return target.map(([T]) => Math.log2(threshold(P, T) / ref)); }
function loss(x) { const c = curve(params(x)); return c.reduce((s, v, i) => s + (v - target[i][1]) ** 2, 0) + (x[2] < 0.05 || x[2] > 0.98 ? 1 : 0); }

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

if (process.argv[1].endsWith('fit_kinetics.mjs')) {
  const x0 = [Math.log10(K.DEFAULT_KIN.tau1), Math.log10(K.DEFAULT_KIN.tauIon), K.DEFAULT_KIN.dispersity];
  console.log('engine default', curve(params(x0)).map((v) => v.toFixed(2)).join(' '), ' target', target.map((t) => t[1].toFixed(2)).join(' '));
  let best = { x: x0, f: loss(x0) };
  for (const start of [x0, [x0[0] - 1, x0[1] + 0.5, 0.85], [x0[0] + 0.7, x0[1] - 0.5, 0.5]]) {
    const r = nelderMead(loss, start, [0.4, 0.4, 0.15], +(process.env.ITERS || 60));
    console.log('start', start.map((v) => v.toFixed(2)).join(' '), '→ loss', r.f.toFixed(3)); if (r.f < best.f) best = r;
  }
  const P = params(best.x), c = curve(P);
  target.forEach(([T, s], i) => console.log(String(T).padStart(7), 's  Kodak', ('+' + s.toFixed(2)).padStart(6), ' model', ('+' + c[i].toFixed(2)).padStart(6)));
  console.log('kinetics', P);
  console.log('building the latent-image table…');
  const lut = K.buildLUT(P, 3000, 11);
  fs.writeFileSync(root + `data/kin_${film}.json`, JSON.stringify({ kinetics: P, mu: K.LUT_MU, T: K.LUT_T, trials: 3000, reciprocity: { kodak: RECIPROCITY[film], grainAim: target, model: target.map(([T], i) => [T, +c[i].toFixed(3)]) }, data: Array.from(lut, (v) => +v.toFixed(4)) }));
  console.log('wrote', `data/kin_${film}.json`);
}
