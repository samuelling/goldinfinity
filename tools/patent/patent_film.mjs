// A film built from a patent's own recipe instead of inferred from a data sheet's curves.
// US 5,763,145 (Hans G. Ling, Eastman Kodak; filed 27 November 1996) gives a complete 13-layer colour negative:
// every emulsion's grain diameter × thickness and silver laydown, and every layer's couplers. Those go into the
// model as written (grain area, thickness, silver coverage, which layer). What the patent does not state stays
// free: how efficiently a record's grains use light, the extra spread of that efficiency, the dye a unit of
// developed silver makes, and the scale from grams of coupler to density. The data sheet's curves fit those few
// numbers; the granularity is then a prediction, not a target.
// Usage: node tools/patent/patent_film.mjs <ref|ex7> <maxv400|ultramax400|maxzoom800|ultramax800> [LEVEL=1|2]
import fs from 'fs';
import * as S from '../../js/spectra.js';
import { wedge, targetSigma } from '../granularity.mjs';

// [diameter µm, thickness µm, silver g/m²]; 3-D grain: [diameter, null, silver]
export const RECIPES = {
  // "Multilayer Used in Examples" (the reference format of Examples 1 to 6)
  ref: {
    name: 'US 5,763,145 reference format',
    R: { slow: { em: [[0.532, 0.122, 0.560], [0.53, 0.08, 0.538]], coupler: 0.403 }, mid: { em: [[1.144, 0.12, 0.101], [0.997, 0.114, 0.732]], coupler: 0.392 + 0.059 }, fast: { em: [[1.87, 0.13, 0.926]], coupler: 0.226 + 0.022 } },
    G: { slow: { em: [[0.671, 0.12, 0.334]], coupler: 0.301 + 0.054 }, mid: { em: [[1.144, 0.12, 1.033], [0.779, 0.144, 0.592]], coupler: 0.140 + 0.151 }, fast: { em: [[2.67, 0.137, 0.969]], coupler: 0.140 + 0.054 } },
    B: { mid: { em: [[0.54, 0.08, 0.237], [0.77, 0.14, 0.409], [1.67, 0.135, 0.452]], coupler: 1.012 }, fast: { em: [[1.02, null, 0.614]], coupler: 0.355 } },
  },
  // Example 7, "a further multilayer color element"
  ex7: {
    name: 'US 5,763,145 Example 7',
    R: { slow: { em: [[0.532, 0.122, 0.441], [0.53, 0.08, 0.506]], coupler: 0.370 }, mid: { em: [[1.44, 0.12, 1.173]], coupler: 0.258 + 0.059 }, fast: { em: [[2.83, 0.13, 0.947]], coupler: 0.280 + 0.022 } },
    G: { slow: { em: [[0.779, 0.144, 0.151], [0.671, 0.12, 0.301]], coupler: 0.312 + 0.054 }, mid: { em: [[1.144, 0.12, 1.184], [0.779, 0.144, 0.108]], coupler: 0.097 + 0.118 }, fast: { em: [[2.67, 0.137, 0.883]], coupler: 0.151 + 0.054 } },
    B: { mid: { em: [[0.54, 0.08, 0.463], [0.77, 0.14, 0.301], [1.67, 0.135, 0.108]], coupler: 1.033 }, fast: { em: [[1.02, null, 0.646]], coupler: 0.355 } },
  },
};
const AG_UNIT = 0.446;            // g/m² of silver in one unit of coverage of crystals 0.12 µm thick
const RANK = { fast: 0, mid: 1, slow: 2 };
export function grains(rec) {     // the part of the film the patent fixes
  return 'RGB'.split('').map((c) => Object.entries(rec[c]).flatMap(([layer, L]) => L.em.map(([d, t, ag]) => {
    const area = Math.PI * d * d / 4, thick = (t ?? d * 2 / 3) / 0.12;   // a 3-D grain as a sphere: mean thickness 2d/3
    return { layer, rank: RANK[layer], d, t, ag, area, thick, coverage: ag / (AG_UNIT * thick), threeD: t == null };
  })));
}
export const couplers = (rec) => 'RGB'.split('').map((c) => [0, 1, 2].map((r) => { const L = Object.entries(rec[c]).find(([n]) => RANK[n] === r); return L ? L[1].coupler : 0; }));

// ---- The dye side, from the patent's couplers (structures drawn in its columns 19 to 28) -------------------------
// Molar masses from the drawn structures; equivalency from the coupling position (C-1 has a hydrogen there: four
// silver per dye; M-1, MC-2 and Y-1 carry leaving groups: two). Molar absorptions of the developed dyes are not in
// the patent: textbook values for these dye classes (indoaniline cyan, pyrazolone azomethine magenta,
// pivaloylacetanilide azomethine yellow), good to perhaps ±25 %.
export const CHEM = {
  R: { mw: 598.8, eq: 4, eps: 3.0e4, mask: { mw: 1150, eps: 3.0e4 } },   // C-1 C36H46N4O4; MC-1 (naphthol masking coupler)
  G: { mw: 1040.1, eq: 2, eps: 5.5e4, mask: { mw: 942.7, eps: 5.5e4 } }, // M-1 C55H71Cl4N5O4S; MC-2 C47H56Cl4N6O6
  B: { mw: 649.3, eq: 2, eps: 1.8e4 },                                    // Y-1 C35H53ClN2O7
};
const AG_MMOL = AG_UNIT / 107.87 * 1000;          // mmol of silver per m² in a unit of coverage
// g/m² of image coupler and masking coupler in each layer, [fast, mid, slow]
export const COUPLERS = {
  ref: { R: [[0.226, 0.022], [0.392, 0.059], [0.403, 0]], G: [[0.140, 0.054], [0.140, 0.151], [0.301, 0.054]], B: [[0.355, 0], [1.012, 0], [0, 0]] },
  ex7: { R: [[0.280, 0.022], [0.258, 0.059], [0.370, 0]], G: [[0.151, 0.054], [0.097, 0.118], [0.312, 0.054]], B: [[0.355, 0], [1.033, 0], [0, 0]] },
};
// the most dye each layer's coupler can make (density), and the dye a unit of silver makes at full efficiency
export function chemDye(recName) {
  return 'RGB'.split('').map((c) => { const ch = CHEM[c];
    return { cap: COUPLERS[recName][c].map(([g, m]) => 0.1 * (ch.eps * g / ch.mw + (m ? ch.mask.eps * m / ch.mask.mw : 0))), yieldMax: 0.1 * ch.eps * AG_MMOL / ch.eq / 1000 }; });
}
const SPREAD_MAX = +(process.env.SPREAD_MAX || 0.8);
const SIZE_SPREAD = 0.5;          // spread of ln(area) within an emulsion (not in the patent; the model's usual value)
// LEVEL 1, per record: [log10 eta, eta spread, dye per silver, density per g/m² of coupler] (+ blue: log10 of the 3-D grain's eta over the tabular grains')
// LEVEL 2, per record: [log10 eta fast, mid, slow, eta spread, dye per silver, coupler cap fast, mid, slow] (+ the same blue term)
export function makeFilm(rec, par, level = 1, recName = 'ref') {
  const g = grains(rec), cp = couplers(rec);
  if (level === 3) {   // dye side from the couplers: par[k] = [log10 eta fast, mid, slow, eta spread, coupling efficiency]
    const cd = chemDye(recName);
    return { pops: g.map((layer, k) => layer.map((e) => ({ area: e.area, thick: e.thick, rank: e.rank, coverage: e.coverage, sigma: SIZE_SPREAD, etaSpread: Math.abs(par[k][3]), eta: Math.pow(10, par[k][e.rank]) }))),
      dyeYield: par.map((p, k) => { const y = Math.min(1, Math.abs(p[4])) * cd[k].yieldMax; return [y, y, y]; }), dyeCap: cd.map((c) => c.cap.map((v) => v + 0.02)) };
  }
  if (level === 4) {   // as 3, with each layer's own coupling efficiency: par[k] = [log10 eta ×3, eta spread, efficiency fast, mid, slow]
    const cd = chemDye(recName);
    return { pops: g.map((layer, k) => layer.map((e) => ({ area: e.area, thick: e.thick, rank: e.rank, coverage: e.coverage, sigma: SIZE_SPREAD, etaSpread: Math.abs(par[k][3]), eta: Math.pow(10, par[k][e.rank]) }))),
      dyeYield: par.map((p, k) => [0, 1, 2].map((r) => Math.min(1, Math.max(0.005, Math.abs(p[4 + r]))) * cd[k].yieldMax)), dyeCap: cd.map((c) => c.cap.map((v) => v + 0.02)) };
  }
  if (level === 5) {   // each layer free in efficiency, its spread and its coupling efficiency: par[k] = [log10 eta ×3, eta spread ×3, efficiency ×3]
    const cd = chemDye(recName);
    return { pops: g.map((layer, k) => layer.map((e) => ({ area: e.area, thick: e.thick, rank: e.rank, coverage: e.coverage, sigma: SIZE_SPREAD, etaSpread: Math.abs(par[k][3 + e.rank]), eta: Math.pow(10, par[k][e.rank]) }))),
      dyeYield: par.map((p, k) => [0, 1, 2].map((r) => Math.min(1, Math.max(0.005, Math.abs(p[6 + r]))) * cd[k].yieldMax)), dyeCap: cd.map((c) => c.cap.map((v) => v + 0.02)) };
  }
  const pops = g.map((layer, k) => layer.map((e) => {
    const p = par[k], le = level === 1 ? p[0] : p[e.rank], extra = k === 2 && e.threeD ? p[p.length - 1] : 0;
    return { area: e.area, thick: e.thick, rank: e.rank, coverage: e.coverage, sigma: SIZE_SPREAD, etaSpread: Math.abs(level === 1 ? p[1] : p[3]), eta: Math.pow(10, le + extra) };
  }));
  const dyeYield = par.map((p) => { const y = Math.abs(level === 1 ? p[2] : p[4]); return [y, y, y]; });
  const dyeCap = par.map((p, k) => [0, 1, 2].map((r) => 0.02 + (level === 1 ? Math.abs(p[3]) * cp[k][r] : cp[k][r] > 0 ? Math.abs(p[5 + r]) : 0)));
  return { pops, dyeYield, dyeCap };
}

if (process.argv[1] && process.argv[1].endsWith('patent_film.mjs')) {
  const [recName = 'ref', stock = 'maxv400'] = process.argv.slice(2), level = +(process.env.LEVEL || 1), W_GRAIN = +(process.env.W_GRAIN || 0), tag = level + (W_GRAIN > 0 ? 'g' : '');
  const T = { maxv400: ['film_maxv400.json', 400, 48], ultramax400: ['film_ultramax400.json', 400, 46], maxzoom800: ['film_maxzoom800.json', 800, 48], ultramax800: ['film_ultramax800.json', 800, 48], gold200: ['film_gold200.json', 200, 44] }[stock];
  const root = new URL('../..', import.meta.url).pathname, rec = RECIPES[recName];
  const prof = S.prepareProfile(JSON.parse(fs.readFileSync(root + 'data/' + T[0])));
  const lut = Float32Array.from(JSON.parse(fs.readFileSync(root + 'data/lut.json')).data);
  const spd = Float64Array.from(S.LAMBDA, (l) => S.planck(l, 5500));
  const midA = S.layerFluence(S.photonFluenceForExposure(spd, S.midgrayH(T[1])), prof);
  const LOGE = []; for (let x = -2.6; x <= 3.6001; x += 0.2) LOGE.push(+x.toFixed(2));
  const target = [0, 1, 2].map((k) => LOGE.map((x) => S.interpCurve(prof.logE, prof.curves[k], x)));
  const Awedge = [0, 1, 2].map((k) => LOGE.map((x) => midA[k] * Math.pow(10, x)));
  const sim = (film) => { const w = wedge(film, { lut, A: Awedge, Texp: 1 / 100 }); return { dens: w.dye.map((d) => d.map((v) => v - d[0])), sigma: w.sigma }; };
  const loss = (par) => { const s = sim(makeFilm(rec, par, level, recName)); let e = 0;
    for (let k = 0; k < 3; k++) for (let i = 0; i < LOGE.length; i++) e += (LOGE[i] > -1.8 && LOGE[i] < 2.8 ? 1 : 0.4) * (s.dens[k][i] - target[k][i]) ** 2;
    if (W_GRAIN > 0) { let eg = 0; for (let k = 0; k < 3; k++) for (let i = 0; i < LOGE.length; i++) { const d = s.dens[k][i]; if (d > 0.08 && d < 1.9) eg += Math.log10(Math.max(1e-5, s.sigma[k][i]) / targetSigma(k, d, T[2])) ** 2; } e += W_GRAIN * eg; }
    if (level === 5) par.forEach((p, k) => { const n = k === 2 ? 2 : 3, gr = grains(rec)[k];
      const ea = (r) => { const q = gr.filter((x) => x.rank === r); return p[r] + Math.log10(Math.max(...q.map((x) => x.area))); };   // log10 of eta · area of the layer's largest grains
      for (let r = 0; r < n; r++) { const sp = Math.abs(p[3 + r]); if (sp > 1.3) e += 4 * (sp - 1.3) ** 2; if (p[r] > -0.8) e += 4 * (p[r] + 0.8) ** 2; const f = Math.abs(p[6 + r]); if (f > 1) e += 4 * (f - 1) ** 2;
        if (r > 0 && ea(r) > ea(r - 1) - 0.2) e += (ea(r) - ea(r - 1) + 0.2) ** 2; } });   // fast above mid above slow
    if (level === 3 || level === 4) par.forEach((p, k) => { const n = k === 2 ? 2 : 3, m = p.slice(0, n).reduce((a, v) => a + v, 0) / n;   // one dye set, one kind of crystal: efficiencies within a factor of three of each other
      for (let j = 0; j < n; j++) { const dv = Math.abs(p[j] - m); if (dv > 0.5) e += 2 * (dv - 0.5) ** 2; if (p[j] > -0.5) e += 4 * (p[j] + 0.5) ** 2; }
      if (level === 4) for (let r = 0; r < 3; r++) { const f = Math.abs(p[4 + r]); if (f > 1) e += 4 * (f - 1) ** 2; } });
    par.forEach((p) => { const y = Math.abs(level === 1 ? p[2] : p[4]); if (level < 3 && y > 5) e += (y - 5) ** 2; if (level === 3 && y > 1) e += 4 * (y - 1) ** 2;       // more dye than the silver's stoichiometry allows
      const sp = Math.abs(level === 1 ? p[1] : p[3]); if (level !== 5 && sp > SPREAD_MAX) e += 4 * (sp - SPREAD_MAX) ** 2; });   // grains of one emulsion are alike: the calibrated films' limit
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
  const start1 = (k) => [-1.3, 0.5, 1.0, 2.5, ...(k === 2 ? [0.3] : [])], step1 = (k) => [0.2, 0.15, 0.3, 0.6, ...(k === 2 ? [0.2] : [])];
  let par;
  if (level === 1) par = [0, 1, 2].map(start1);
  else if (level === 3) par = [0, 1, 2].map(() => [-1.4, -1.6, -2.0, 0.5, 0.5]);
  else if (level === 5) par = [0, 1, 2].map(() => [-1.3, -1.7, -2.3, 0.6, 0.6, 0.6, 0.1, 0.25, 0.4]);
  else if (level === 4) par = [0, 1, 2].map(() => [-1.3, -1.5, -1.7, 0.6, 0.08, 0.25, 0.4]);
  else { const l1 = JSON.parse(fs.readFileSync(root + `tools/patent/fit_${recName}_${stock}_1.json`)).par, cp = couplers(rec);
    par = l1.map((p, k) => [p[0], p[0], p[0], p[1], p[2], ...cp[k].map((c) => Math.abs(p[3]) * c), ...(k === 2 ? [p[4]] : [])]); }
  const stepOf = (k) => level === 1 ? step1(k) : level === 3 ? [0.2, 0.2, 0.2, 0.15, 0.15] : level === 4 ? [0.2, 0.2, 0.2, 0.15, 0.05, 0.1, 0.15] : level === 5 ? [0.2, 0.2, 0.2, 0.15, 0.15, 0.15, 0.05, 0.1, 0.15] : [0.15, 0.15, 0.15, 0.1, 0.2, 0.15, 0.15, 0.15, ...(k === 2 ? [0.15] : [])];
  for (let round = 0; round < +(process.env.ROUNDS || 5); round++) {
    for (let k = 0; k < 3; k++) { const f = (x) => { const q = par.map((p) => p.slice()); q[k] = x; return loss(q); }; par[k] = nelderMead(f, par[k], stepOf(k), +(process.env.ITERS || 250)).x; }
  }
  const film = makeFilm(rec, par, level, recName), s = sim(film);
  const rms = (k) => Math.sqrt(LOGE.reduce((a, x, i) => a + (s.dens[k][i] - target[k][i]) ** 2, 0) / LOGE.length);
  // granularity: predicted against the data sheet's Print Grain Index (never used in this fit)
  const gr = [0, 1, 2].map((k) => { let a = 0, n = 0; LOGE.forEach((x, i) => { const d = s.dens[k][i]; if (d > 0.08 && d < 1.9) { a += Math.log2(s.sigma[k][i] / targetSigma(k, d, T[2])); n++; } }); return a / n; });
  const out = { recipe: recName, stock, level, par, rmsD: [0, 1, 2].map(rms), rmsAll: Math.sqrt([0, 1, 2].reduce((a, k) => a + rms(k) ** 2, 0) / 3),
    grainLog2: gr, pgiEquivalent: gr.map((v) => T[2] + 20 * v), eta: film.pops.map((l) => [...new Set(l.map((p) => +p.eta.toFixed(4)))]), dyeYield: film.dyeYield.map((v) => v.map((y) => +y.toFixed(3))), dyeCap: film.dyeCap.map((v) => v.map((c) => +c.toFixed(3))),
    logE: LOGE, fitted: s.dens.map((d) => d.map((v) => +v.toFixed(4))), target: target.map((d) => d.map((v) => +v.toFixed(4))), sigma: s.sigma.map((d) => d.map((v) => +v.toFixed(5))), film };
  fs.writeFileSync(root + `tools/patent/fit_${recName}_${stock}_${tag}.json`, JSON.stringify(out));
  console.log(`${rec.name} vs ${stock} (level ${tag}): curves rms ${out.rmsD.map((v) => v.toFixed(3)).join(' ')} D (all ${out.rmsAll.toFixed(3)});  grain vs PGI ${T[2]}: ${out.pgiEquivalent.map((v) => v.toFixed(1)).join(' ')};  eta ${JSON.stringify(out.eta)}  yield ${JSON.stringify(out.dyeYield)}  caps ${JSON.stringify(out.dyeCap)}`);
}
