// Which published Kodak recipe fits which data sheet?
// Each recipe below is a complete multilayer colour negative from a Kodak patent: every emulsion's diameter ×
// thickness (µm) and silver (g/m²) by layer, and each layer's image coupler (g/m²). They go into the model as
// written. What no patent states is fitted, the same way for every recipe: each layer's light efficiency and its
// spread, the dye a unit of developed silver makes (never more than a two-equivalent coupler allows), and one scale
// per colour record from grams of coupler to the most dye a layer can make. The fit is to the data sheet's curves
// with a small weight on its Print Grain Index, so a recipe whose grains are the wrong size for the sheet shows up
// as worse curves, coarser or finer grain, or both.
// Usage: node tools/patent/recipe_test.mjs <recipe> <gold100|gold200|ultramax400|maxv400|ultramax800|maxzoom800>
import fs from 'fs';
import * as S from '../../js/spectra.js';
import { wedge, targetSigma } from '../granularity.mjs';
import { RECIPES as R145, grains, couplers, CHEM } from './patent_film.mjs';

// [diameter, thickness, silver]; a 3-D grain has thickness null. Two-layer records use 'mid' for the slower layer,
// as the 145 recipes do for yellow.
export const RECIPES = {
  ref145: { ...R145.ref, src: 'US 5,763,145 reference format (Ling; filed Nov 1996)', iso: 400 },
  ex7_145: { ...R145.ex7, src: 'US 5,763,145 Example 7 (Ling; filed Nov 1996)', iso: 400 },
  // US 5,563,026 (Singer; filed 28 Apr 1995), Example ML-1; its sibling US 5,723,263 calls the format "an ISO 200
  // speed multilayer film". The fast cyan emulsion's silver is 0.086 as printed.
  singer95: { src: 'US 5,563,026 ML-1 (Singer; filed Apr 1995)', iso: 200,
    R: { mid: { em: [[1.3, 0.118, 0.522], [0.85, 0.115, 0.337], [0.55, 0.115, 0.559]], coupler: 0.452 }, fast: { em: [[2.2, 0.128, 0.086]], coupler: 0.081 } },
    G: { slow: { em: [[0.54, 0.091, 0.194], [0.52, 0.085, 0.559]], coupler: 0.215 }, mid: { em: [[1.3, 0.113, 0.430], [0.54, 0.091, 0.172]], coupler: 0.081 }, fast: { em: [[1.8, 0.127, 0.689]], coupler: 0.048 } },
    B: { mid: { em: [[0.50, 0.085, 0.1433], [0.60, null, 0.1433], [0.68, null, 0.1433]], coupler: 0.914 }, fast: { em: [[3.1, 0.137, 0.396], [0.95, null, 0.47]], coupler: 0.346 } } },
  // US 6,319,660 (Allway et al.; filed 21 Jul 1999), format ML-A (sample ML-A-1): the slowest of its three formats
  // dir: each layer's DIR couplers (g/m²), [fast, mid, slow], for build_recipe_film.mjs
  mlA99: { src: 'US 6,319,660 ML-A (filed Jul 1999)', iso: 200, dir: { R: [0.027, 0.019, 0.027], G: [0.015, 0.043, 0.011], B: [0.076, 0.108, 0] },
    R: { slow: { em: [[0.66, 0.12, 0.302], [0.55, 0.08, 0.464]], coupler: 0.535 }, mid: { em: [[1.22, 0.11, 0.194], [1.07, 0.11, 0.238]], coupler: 0.171 }, fast: { em: [[1.33, 0.12, 0.594]], coupler: 0.184 } },
    G: { slow: { em: [[0.81, 0.12, 0.346], [0.55, 0.08, 0.130]], coupler: 0.270 }, mid: { em: [[1.22, 0.11, 0.248], [1.07, 0.11, 0.248]], coupler: 0.124 }, fast: { em: [[1.33, 0.12, 0.486]], coupler: 0.076 } },
    B: { mid: { em: [[0.55, 0.08, 0.270], [0.77, 0.14, 0.248], [1.25, 0.14, 0.400]], coupler: 1.08 }, fast: { em: [[1.25, 0.14, 0.108], [2.67, 0.13, 0.378]], coupler: 0.238 } } },
  // the same patent's format ML-B (sample ML-B-1): its fastest C-41 format
  mlB99: { src: 'US 6,319,660 ML-B (filed Jul 1999)', iso: 800,
    R: { slow: { em: [[1.25, 0.124, 0.313], [0.74, 0.12, 0.266]], coupler: 0.592 }, mid: { em: [[2.25, 0.125, 1.177]], coupler: 0.211 }, fast: { em: [[4.05, 0.13, 1.295]], coupler: 0.227 } },
    G: { slow: { em: [[0.88, 0.12, 0.539], [1.2, 0.12, 0.336]], coupler: 0.302 }, mid: { em: [[2.85, 0.116, 0.972]], coupler: 0.103 }, fast: { em: [[3.95, 0.14, 1.296]], coupler: 0.084 } },
    B: { mid: { em: [[0.54, 0.086, 0.395], [0.96, 0.26, 0.233], [1.03, 0.13, 0.081]], coupler: 0.735 }, fast: { em: [[2.9, 0.13, 0.414], [1.4, null, 0.905]], coupler: 0.426 } } },
  // US 6,316,174 / 6,447,986 (Sawyer & Lunt; filed 24 Aug 2000), Example 5: sold as ISO 400, measuring 535
  sl2000: { src: 'US 6,316,174 Example 5 (Sawyer & Lunt; filed Aug 2000)', iso: 400,
    R: { slow: { em: [[0.43, 0.11, 0.323], [0.80, 0.11, 0.323]], coupler: 0.446 }, mid: { em: [[1.24, 0.12, 0.635]], coupler: 0.226 }, fast: { em: [[2.5, 0.13, 0.603], [3.9, 0.13, 0.312]], coupler: 0.226 } },
    G: { slow: { em: [[0.53, 0.083, 0.065], [0.47, 0.12, 0.258]], coupler: 0.283 }, mid: { em: [[1.01, 0.13, 0.635]], coupler: 0.179 }, fast: { em: [[1.86, 0.13, 0.603], [2.9, 0.13, 0.312]], coupler: 0.070 } },
    B: { mid: { em: [[1.26, 0.14, 0.258], [0.99, 0.14, 0.322], [0.53, 0.083, 0.172]], coupler: 0.968 }, fast: { em: [[2.67, 0.13, 0.377], [1.22, null, 0.377]], coupler: 0.344 } } },
  // US 6,787,297 (Link, Harrison et al.; filed 12 May 2003), sample 4-1 (green speed 393). The fast yellow
  // emulsion is given as octahedral, 9.7 % iodide, without a size: 1.22 µm is the 9.7 % iodide 3-D emulsion of
  // the 2000 recipe above.
  link03: { src: 'US 6,787,297 sample 4-1 (Link et al.; filed May 2003)', iso: 400,
    R: { slow: { em: [[1.38, 0.13, 0.480], [0.79, 0.11, 0.120], [0.59, 0.11, 0.756]], coupler: 0.517 }, mid: { em: [[2.18, 0.13, 0.900]], coupler: 0.117 }, fast: { em: [[3.5, 0.13, 0.800]], coupler: 0.134 } },
    G: { slow: { em: [[1.18, 0.12, 0.150], [0.56, 0.111, 0.375]], coupler: 0.375 }, mid: { em: [[1.66, 0.128, 0.870]], coupler: 0.070 }, fast: { em: [[2.32, 0.128, 0.940]], coupler: 0.070 } },
    B: { mid: { em: [[1.98, 0.135, 0.500], [0.59, 0.110, 0.600]], coupler: 1.045 }, fast: { em: [[1.22, null, 0.875]], coupler: 0.240 } } },
};
try { Object.assign(RECIPES, JSON.parse(fs.readFileSync(new URL('./recipes_more.json', import.meta.url)))); } catch {}

const AG_UNIT = 0.446, AG_MMOL = AG_UNIT / 107.87 * 1000, SIZE_SPREAD = 0.5;
const yieldMax = 'RGB'.split('').map((c) => 0.1 * CHEM[c].eps * AG_MMOL / 2 / 1000);   // a two-equivalent coupler's dye per unit of silver
// par[k] = [log10 eta fast, mid, slow, eta spread ×3, share of the stoichiometric dye ×3, coupler-to-density scale, (blue: log10 of a 3-D grain's eta over a tabular grain's)]
export function makeFilm(rec, par) {
  const g = grains(rec), cp = couplers(rec);
  return { pops: g.map((layer, k) => layer.map((e) => ({ area: e.area, thick: e.thick, rank: e.rank, coverage: e.coverage, sigma: SIZE_SPREAD,
      etaSpread: Math.abs(par[k][3 + e.rank]), eta: Math.pow(10, par[k][e.rank] + (k === 2 && e.threeD ? par[k][10] : 0)) }))),
    dyeYield: par.map((p, k) => [0, 1, 2].map((r) => Math.min(1, Math.max(0.005, Math.abs(p[6 + r]))) * yieldMax[k])),
    dyeCap: par.map((p, k) => [0, 1, 2].map((r) => 0.02 + Math.abs(p[9]) * cp[k][r])) };
}

if (process.argv[1] && process.argv[1].endsWith('recipe_test.mjs')) {
  const [recName, stock] = process.argv.slice(2), W_GRAIN = +(process.env.W_GRAIN || 0.06);
  const T = { gold100: ['film_gold100.json', 100, 42], gold200: ['film_gold200.json', 200, 44], ultramax400: ['film_ultramax400.json', 400, 46], maxv400: ['film_maxv400.json', 400, 48],
    ultramax800: ['film_ultramax800.json', 800, 48], maxzoom800: ['film_maxzoom800.json', 800, 48] }[stock];
  const root = new URL('../..', import.meta.url).pathname, rec = RECIPES[recName];
  const prof = S.prepareProfile(JSON.parse(fs.readFileSync(root + 'data/' + T[0])));
  const lut = Float32Array.from(JSON.parse(fs.readFileSync(root + 'data/lut.json')).data);
  const spd = Float64Array.from(S.LAMBDA, (l) => S.planck(l, 5500));
  const midA = S.layerFluence(S.photonFluenceForExposure(spd, S.midgrayH(T[1])), prof);
  const LOGE = []; for (let x = -2.6; x <= 3.6001; x += 0.2) LOGE.push(+x.toFixed(2));
  const target = [0, 1, 2].map((k) => LOGE.map((x) => S.interpCurve(prof.logE, prof.curves[k], x)));
  const Awedge = [0, 1, 2].map((k) => LOGE.map((x) => midA[k] * Math.pow(10, x)));
  const sim = (film) => { const w = wedge(film, { lut, A: Awedge, Texp: 1 / 100 }); return { dens: w.dye.map((d) => d.map((v) => v - d[0])), sigma: w.sigma }; };
  const G = grains(rec);
  const loss = (par) => { const s = sim(makeFilm(rec, par)); let e = 0;
    for (let k = 0; k < 3; k++) for (let i = 0; i < LOGE.length; i++) e += (LOGE[i] > -1.8 && LOGE[i] < 2.8 ? 1 : 0.4) * (s.dens[k][i] - target[k][i]) ** 2;
    let eg = 0; for (let k = 0; k < 3; k++) for (let i = 0; i < LOGE.length; i++) { const d = s.dens[k][i]; if (d > 0.08 && d < 1.9) eg += Math.log10(Math.max(1e-5, s.sigma[k][i]) / targetSigma(k, d, T[2])) ** 2; }
    e += W_GRAIN * eg;
    par.forEach((p, k) => { const ranks = [...new Set(G[k].map((x) => x.rank))].sort();
      const ea = (r) => p[r] + Math.log10(Math.max(...G[k].filter((x) => x.rank === r).map((x) => x.area)));
      ranks.forEach((r, j) => { const sp = Math.abs(p[3 + r]); if (sp > 1.3) e += 4 * (sp - 1.3) ** 2; if (p[r] > -0.8) e += 4 * (p[r] + 0.8) ** 2; const f = Math.abs(p[6 + r]); if (f > 1) e += 4 * (f - 1) ** 2;
        if (j > 0 && ea(r) > ea(ranks[j - 1]) - 0.2) e += (ea(r) - ea(ranks[j - 1]) + 0.2) ** 2; });
      if (k === 2 && Math.abs(p[10]) > 0.7) e += 4 * (Math.abs(p[10]) - 0.7) ** 2; });
    return e; };
  function nelderMead(f, x0, steps, iters) {
    const n = x0.length; let pts = [x0.slice()]; for (let i = 0; i < n; i++) { const x = x0.slice(); x[i] += steps[i]; pts.push(x); }
    let vals = pts.map(f);
    for (let it = 0; it < iters; it++) {
      const idx = vals.map((v, i) => i).sort((a, b) => vals[a] - vals[b]); pts = idx.map((i) => pts[i]); vals = idx.map((i) => vals[i]);
      const c = new Array(n).fill(0); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c[j] += pts[i][j] / n;
      const w = pts[n], xr = c.map((v, j) => v + (v - w[j])), fr = f(xr);
      if (fr < vals[0]) { const xe = c.map((v, j) => v + 2 * (v - w[j])), fe = f(xe); if (fe < fr) { pts[n] = xe; vals[n] = fe; } else { pts[n] = xr; vals[n] = fr; } }
      else if (fr < vals[n - 1]) { pts[n] = xr; vals[n] = fr; }
      else { const xc = c.map((v, j) => v + 0.5 * (w[j] - v)), fc = f(xc);
        if (fc < vals[n]) { pts[n] = xc; vals[n] = fc; } else { for (let i = 1; i <= n; i++) { pts[i] = pts[i].map((v, j) => pts[0][j] + 0.5 * (v - pts[0][j])); vals[i] = f(pts[i]); } } }
    }
    const b = vals.indexOf(Math.min(...vals)); return { x: pts[b], f: vals[b] };
  }
  let par = [0, 1, 2].map((k) => [-1.3, -1.7, -2.3, 0.6, 0.6, 0.6, 0.15, 0.25, 0.4, 3, ...(k === 2 ? [0.2] : [])]);
  const step = (k) => [0.2, 0.2, 0.2, 0.15, 0.15, 0.15, 0.05, 0.1, 0.15, 0.6, ...(k === 2 ? [0.15] : [])];
  for (let round = 0; round < +(process.env.ROUNDS || 5); round++)
    for (let k = 0; k < 3; k++) { const f = (x) => { const q = par.map((p) => p.slice()); q[k] = x; return loss(q); }; par[k] = nelderMead(f, par[k], step(k), +(process.env.ITERS || 400)).x; }
  const s = sim(makeFilm(rec, par)), use = LOGE.map((x) => x >= -2.6 && x <= 2.2);
  const rms = (k) => Math.sqrt(LOGE.reduce((a, x, i) => a + (use[i] ? (s.dens[k][i] - target[k][i]) ** 2 : 0), 0) / use.filter(Boolean).length);
  const gr = [0, 1, 2].map((k) => { let a = 0, n = 0; LOGE.forEach((x, i) => { const d = s.dens[k][i]; if (d > 0.08 && d < 1.9) { a += Math.log2(s.sigma[k][i] / targetSigma(k, d, T[2])); n++; } }); return a / n; });
  const ag = G.map((l) => l.reduce((a, e) => a + e.ag, 0));
  const out = { recipe: recName, src: rec.src, stock, par, rmsD: [0, 1, 2].map(rms), rmsAll: Math.sqrt([0, 1, 2].reduce((a, k) => a + rms(k) ** 2, 0) / 3), pgi: gr.map((v) => T[2] + 20 * v), sheetPgi: T[2], silver: ag, loss: loss(par) };
  fs.mkdirSync(root + 'tools/patent/tests', { recursive: true });
  fs.writeFileSync(root + `tools/patent/tests/${recName}_${stock}.json`, JSON.stringify(out));
  console.log(`${recName} vs ${stock}: curves ${out.rmsAll.toFixed(3)} D (${out.rmsD.map((v) => v.toFixed(3)).join(' ')}); grain as PGI ${out.pgi.map((v) => v.toFixed(0)).join('/')} (sheet ${T[2]}); silver ${ag.map((v) => v.toFixed(2)).join('/')} g/m2`);
}
