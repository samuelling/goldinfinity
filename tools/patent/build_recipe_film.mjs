// A shipping film rebuilt on a patent's recipe, the way HL-145 was (build_hl145.mjs), for recipes whose couplers'
// molar masses have not been worked out.
// From the patent, as printed: every emulsion's diameter × thickness and silver, which layer it is in, and each
// layer's image coupler by weight.
// Fitted, because no patent states it: the light each speed class of emulsion absorbs and how much that varies from
// grain to grain (three numbers each per record, starting from the sheet-fitted film's class), one scale per record
// from grams of image coupler to a layer's most dye, and each layer's dye per unit of developed silver, as a share
// of what a two-equivalent coupler can make. A single yield per record cut back by each layer's DIR couplers, as in
// HL-145, left the curves 0.013 D off and the grey scale visibly crossed (cool highlights, warm shadows); a yield
// per layer does what the DIR couplers do without a model of them. The DIR amounts are kept in the output.
// The fit is to the data sheet's curves and Print Grain Index, as held in the sheet-fitted calibration, which is
// kept in tools/patent/base/ so this can be rerun.
// Usage: node tools/patent/build_recipe_film.mjs <recipe> <stock> [write]      e.g. mlA99 gold200 write
import fs from 'fs';
import { wedge, targetSigma } from '../granularity.mjs';
import { RECIPES } from './recipe_test.mjs';
import { CHEM } from './patent_film.mjs';

const root = new URL('../..', import.meta.url).pathname, read = (f) => JSON.parse(fs.readFileSync(root + f));
const [recName, stock, doWrite] = process.argv.slice(2), REC = RECIPES[recName];
const lut = Float32Array.from(read('data/lut.json').data), gi = read(`tools/patent/base/calib_${stock}_sheetfit.json`);
const PGI = gi.grain.pgi, W_GRAIN = +(process.env.W_GRAIN || 0.15), LE = gi.logE, target = gi.target, TEXP = gi.exposureTimeRef;
const LAYERS = ['fast', 'mid', 'slow'], AG_UNIT = 0.446;
const yieldMax = 'RGB'.split('').map((c) => 0.1 * CHEM[c].eps * (AG_UNIT / 107.87) / 2);
// per record and layer [fast, mid, slow]: grams of image coupler, and DIR coupler per gram of it
const chem = 'RGB'.split('').map((c) => LAYERS.map((layer, r) => { const g = REC[c][layer] ? REC[c][layer].coupler : 0, dir = REC.dir ? REC.dir[c][r] : 0; return { g, dir, d: g > 0 ? dir / g : 0 }; }));
// the emulsions, each classed fast, medium or slow to borrow the sheet-fitted film's grain statistics. A record with
// three layers: by layer. One with two (yellow): the fast layer's are fast; in the slower layer the largest is medium.
const EM = 'RGB'.split('').map((c) => { const three = LAYERS.every((l) => REC[c][l]);
  return LAYERS.flatMap((layer, rank) => { const L = REC[c][layer]; if (!L) return []; const dmax = Math.max(...L.em.map((e) => e[0]));
    return L.em.map(([d, t, ag]) => { const tt = t ?? d * 2 / 3, cls = three ? rank : layer === 'fast' ? 0 : d === dmax ? 1 : 2;
      return { rank, cls, ecd: d, t: tt, agGm2: ag, area: Math.PI * d * d / 4, thick: tt / 0.12, coverage: ag / (AG_UNIT * tt / 0.12) }; }); }); });
// par[k] = [log10 light absorbed against the sheet-fitted class: fast, medium, slow; density per g/m² of coupler; yield share by layer: fast, mid, slow; efficiency spread by class]
function makeFilm(par) {
  return { stock: gi.stock, label: gi.label, iso: gi.iso, midA: gi.midA.slice(), exposureTimeRef: TEXP, profile: gi.profile,
    pops: EM.map((ems, k) => ems.map((e) => { const like = gi.pops[k][e.cls];
      return { area: +e.area.toFixed(4), thick: +e.thick.toFixed(3), rank: e.rank, eta: like.eta * like.area / e.area * Math.pow(10, par[k][e.cls]), sigma: like.sigma, etaSpread: +Math.abs(par[k][7 + e.cls]).toFixed(4), coverage: +e.coverage.toFixed(4), ecd: e.ecd, t: e.t, agGm2: e.agGm2 }; })),
    dyeCap: chem.map((ls, k) => ls.map((l) => Math.max(0.02, Math.abs(par[k][3]) * l.g))),
    dyeYield: chem.map((ls, k) => ls.map((l, r) => Math.min(1, Math.max(0.005, Math.abs(par[k][4 + r]))) * yieldMax[k])) };
}
const A = (film) => film.midA.map((m) => LE.map((x) => m * Math.pow(10, x)));
function sim(film) { const w = wedge(film, { lut, A: A(film), Texp: TEXP }); return { dens: w.dye.map((d) => d.map((v) => v - d[0])), sigma: w.sigma }; }
function lossK(par, k) { const s = sim(makeFilm(par)); let e = 0, eg = 0;
  for (let i = 0; i < LE.length; i++) { e += (LE[i] > -1.8 && LE[i] < 2.8 ? 1 : 0.4) * (s.dens[k][i] - target[k][i]) ** 2;
    const d = s.dens[k][i]; if (d > 0.08 && d < 1.9) eg += Math.log10(Math.max(1e-5, s.sigma[k][i]) / targetSigma(k, d, PGI)) ** 2; }
  const p = par[k]; let pen = 0;
  for (const j of [0, 1, 2]) if (Math.abs(p[j]) > 1) pen += (Math.abs(p[j]) - 1) ** 2;          // within ten times the sheet-fitted emulsions
  const s3 = Math.abs(p[3]); if (s3 > 8) pen += (s3 - 8) ** 2; if (s3 < 0.3) pen += 4 * (0.3 - s3) ** 2;
  for (const j of [4, 5, 6]) if (Math.abs(p[j]) > 1) pen += 4 * (Math.abs(p[j]) - 1) ** 2;
  for (const j of [7, 8, 9]) if (Math.abs(p[j]) > 1.3) pen += 4 * (Math.abs(p[j]) - 1.3) ** 2;
  return e + W_GRAIN * eg + pen; }
function nm(f, x0, steps, iters) { const n = x0.length; let pts = [x0.slice()]; for (let i = 0; i < n; i++) { const x = x0.slice(); x[i] += steps[i]; pts.push(x); }
  let vals = pts.map(f);
  for (let it = 0; it < iters; it++) { const idx = vals.map((v, i) => i).sort((a, b) => vals[a] - vals[b]); pts = idx.map((i) => pts[i]); vals = idx.map((i) => vals[i]);
    const c = new Array(n).fill(0); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c[j] += pts[i][j] / n;
    const w = pts[n], xr = c.map((v, j) => 2 * v - w[j]), fr = f(xr);
    if (fr < vals[0]) { const xe = c.map((v, j) => 3 * v - 2 * w[j]), fe = f(xe); if (fe < fr) { pts[n] = xe; vals[n] = fe; } else { pts[n] = xr; vals[n] = fr; } }
    else if (fr < vals[n - 1]) { pts[n] = xr; vals[n] = fr; } else { const xc = c.map((v, j) => (v + w[j]) / 2), fc = f(xc); if (fc < vals[n]) { pts[n] = xc; vals[n] = fc; } else for (let i = 1; i <= n; i++) { pts[i] = pts[i].map((v, j) => (v + pts[0][j]) / 2); vals[i] = f(pts[i]); } } }
  const b = vals.indexOf(Math.min(...vals)); return { x: pts[b], f: vals[b] }; }
const sp = (k) => gi.pops[k].map((q) => q.etaSpread || 0.5);
const startsOf = (k) => [[0, 0, 0, 3, 0.15, 0.2, 0.3, ...sp(k)], [0, 0, 0, 2, 0.3, 0.3, 0.3, ...sp(k)], [0.3, 0, -0.3, 4, 0.1, 0.15, 0.4, ...sp(k)], [-0.2, 0.2, 0.3, 3, 0.2, 0.4, 0.6, ...sp(k)]];
let par = [0, 1, 2].map((k) => startsOf(k)[0].slice());
for (let round = 0; round < +(process.env.ROUNDS || 3); round++) for (let k = 0; k < 3; k++) {
  const f = (x) => { const q = par.map((p) => p.slice()); q[k] = x; return lossK(q, k); };
  let best = null; for (const s0 of round === 0 ? startsOf(k) : [par[k]]) { const r = nm(f, s0, [0.2, 0.2, 0.2, 0.5, 0.05, 0.1, 0.15, 0.1, 0.1, 0.1], +(process.env.ITERS || 400)); if (!best || r.f < best.f) best = r; }
  par[k] = best.x;
}
const film = makeFilm(par), s = sim(film), L = LE.map((x, i) => i).filter((i) => LE[i] <= 2.21);
const rms = [0, 1, 2].map((k) => Math.sqrt(L.reduce((a, i) => a + (s.dens[k][i] - target[k][i]) ** 2, 0) / L.length));
const pgiOf = (dens, sig) => [0, 1, 2].map((k) => { let a = 0, n = 0; LE.forEach((x, i) => { const d = dens[k][i]; if (d > 0.08 && d < 1.9) { a += Math.log2(sig[k][i] / targetSigma(k, d, PGI)); n++; } }); return PGI + 20 * a / n; });
const pgi = pgiOf(s.dens, s.sigma), was = pgiOf(gi.fitted, gi.grain.fitted);
console.log(`${REC.src} as ${stock}: curves rms to +2.2 ${rms.map((v) => v.toFixed(3)).join(' ')} (all ${Math.sqrt(rms.reduce((a, v) => a + v * v, 0) / 3).toFixed(3)})   grain as PGI ${pgi.map((v) => v.toFixed(1)).join(' ')} (sheet ${PGI}; sheet-fitted film ${was.map((v) => v.toFixed(1)).join(' ')})`);
par.forEach((p, k) => console.log(' ', 'RGB'[k], 'light vs sheet-fitted class', p.slice(0, 3).map((v) => Math.pow(10, v).toFixed(2)).join('/'), ' density per g coupler', Math.abs(p[3]).toFixed(2), ' yield shares', p.slice(4, 7).map((v) => Math.min(1, Math.abs(v)).toFixed(3)).join('/'), ' spreads', p.slice(7, 10).map((v) => Math.abs(v).toFixed(2)).join('/'),
  ' yields', film.dyeYield[k].map((v) => v.toFixed(3)).join('/'), ' caps', film.dyeCap[k].map((v) => v.toFixed(2)).join('/'), ' eta', film.pops[k].map((q) => q.eta.toFixed(4)).join(' ')));
if (doWrite === 'write') {
  film.logE = LE; film.fitted = s.dens.map((r) => r.map((v) => +v.toFixed(4))); film.target = target;
  film.grain = { apertureUm2: gi.grain.apertureUm2, pgi: PGI, fitted: s.sigma.map((r) => r.map((v) => +v.toFixed(5))), target: s.dens.map((r, k) => r.map((v) => +targetSigma(k, v, PGI).toFixed(5))) };
  film.pops.flat().forEach((q) => { q.eta = +q.eta.toFixed(5); });
  film.chemistry = { couplerGm2: chem.map((ls) => ls.map((l) => l.g)), dirGm2: chem.map((ls) => ls.map((l) => l.dir)), densityPerGramCoupler: par.map((p) => +Math.abs(p[3]).toFixed(3)), yieldShare: par.map((p) => p.slice(4, 7).map((v) => +Math.min(1, Math.abs(v)).toFixed(4))), lightVsSheetFit: par.map((p) => p.slice(0, 3).map((v) => +Math.pow(10, v).toFixed(3))) };
  film.source = `Grain sizes and thicknesses, silver, image and DIR couplers, layer by layer, from ${REC.src}. Spectral data, curves and Print Grain Index from the film's Kodak data sheet. Fitted: the light each speed class of emulsion absorbs and its spread, a density per gram of coupler per colour record, and each layer's dye yield.`;
  fs.writeFileSync(root + `data/calib_${stock}.json`, JSON.stringify(film)); console.log(`wrote data/calib_${stock}.json`);
}
