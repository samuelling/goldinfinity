// HL-145 rebuilt with its dye side taken from the patent too.
// tools/build_homages.mjs put the recipe's grains, silver and image couplers into the model and fitted, per record,
// a density per gram of coupler and one dye yield. Here the patent's chemistry sets more of it:
//   - each layer's most dye from the moles of its image coupler (molar masses from the
//     structures drawn in the patent; tools/patent/patent_film.mjs CHEM), times one scale per record for the dyes'
//     molar absorption, which the patent does not give;
//   - each layer's dye per unit of developed silver cut back by that layer's own DIR couplers: the inhibitor a
//     developing grain releases stops it early, so yield = Y / (1 + K · d), d the layer's moles of DIR coupler per
//     mole of image coupler, K one inhibitor strength per record (the three records use different DIR couplers);
//   - the fit is to the data sheet's curves (E-7023) and to its Print Grain Index, not to the modelled G 400.
// Still fitted, because no patent states it: the light each speed class of emulsion absorbs (three numbers per record).
// Usage: node tools/patent/build_hl145.mjs [ref|ex7] [write]
import fs from 'fs';
import { wedge, targetSigma } from '../granularity.mjs';
import { RECIPES, CHEM, COUPLERS } from './patent_film.mjs';

const root = new URL('../..', import.meta.url).pathname, read = (f) => JSON.parse(fs.readFileSync(root + f));
const recName = process.argv[2] || 'ref', lut = Float32Array.from(read('data/lut.json').data), gi = read('data/calib_ultramax400.json');
const PGI = 46, W_GRAIN = +(process.env.W_GRAIN || 0.06), LE = gi.logE, target = gi.target;
// DIR couplers, g/m² by layer [fast, mid, slow], and their molar masses (from the drawn structures)
const DIR_MW = { 1: 847, 2: 604, 3: 1081, 4: 797, 5: 759, 6: 800 };
const DIR = {
  ref: { R: [{ 1: 0.027, 2: 0.048 }, { 1: 0.015 }, { 1: 0.0151 }], G: [{ 4: 0.032 }, { 3: 0.038 }, {}], B: [{ 5: 0.086 }, { 5: 0.054, 1: 0.027 }, {}] },
  ex7: { R: [{ 1: 0.027, 2: 0.048 }, { 1: 0.015 }, { 1: 0.0151 }], G: [{ 4: 0.032, 6: 0.003 }, { 3: 0.032 }, {}], B: [{ 5: 0.086 }, { 5: 0.054, 1: 0.027 }, {}] },
}[recName];
const MASKW = +(process.env.MASKW ?? 0);   // how much of a masking coupler's moles count towards the layer's image dye: the curves fit best with none (0.014 D rms against 0.019 with all of it)
const REC = RECIPES[recName], LAYERS = ['fast', 'mid', 'slow'], AG_UNIT = 0.446;
// per record and layer: mmol/m² of image + masking coupler, of DIR coupler, and the chemistry's dye cap
const chem = 'RGB'.split('').map((c) => COUPLERS[recName][c].map(([g, m], r) => { const ch = CHEM[c];
  m = m * MASKW; const mmol = 1000 * (g / ch.mw + (m ? m / ch.mask.mw : 0)), dir = 1000 * Object.entries(DIR[c][r]).reduce((a, [n, w]) => a + w / DIR_MW[n], 0);
  return { mmol, dir, d: mmol > 0 ? dir / mmol : 0, cap: 0.1 * (ch.eps * g / ch.mw + (m ? ch.mask.eps * m / ch.mask.mw : 0)) }; }));
const yieldMax = 'RGB'.split('').map((c) => 0.1 * CHEM[c].eps * (AG_UNIT / 107.87) / CHEM[c].eq);
// the emulsions; the blue record's slow yellow layer (rank 1) holds three, classed by size as in build_homages
const cls = (c, layer, d) => (c === 'B' ? (layer === 'fast' ? 0 : d > 1.5 ? 1 : 2) : LAYERS.indexOf(layer));
const EM = 'RGB'.split('').map((c) => LAYERS.flatMap((layer, rank) => (REC[c][layer] ? REC[c][layer].em.map(([d, t, ag]) => {
  const tt = t ?? d * 2 / 3; return { rank, cls: cls(c, layer, d), ecd: d, t: tt, agGm2: ag, area: Math.PI * d * d / 4, thick: tt / 0.12, coverage: ag / (AG_UNIT * tt / 0.12) }; }) : [])));
// par[k] = [log10 light absorbed against G 400's class: fast, medium, slow; scale on the chemistry's dye caps; yield as a share of stoichiometry; log10 K]
function makeFilm(par) {
  return { stock: 'hl145', label: 'HL-145', iso: 400, midA: gi.midA.slice(), exposureTimeRef: 1 / 125, profile: 'film_ultramax400.json',
    pops: EM.map((ems, k) => ems.map((e) => { const like = gi.pops[k][e.cls];
      return { area: +e.area.toFixed(4), thick: +e.thick.toFixed(3), rank: e.rank, eta: like.eta * like.area / e.area * Math.pow(10, par[k][e.cls]), sigma: like.sigma, etaSpread: like.etaSpread || 0, coverage: +e.coverage.toFixed(4), ecd: e.ecd, t: e.t, agGm2: e.agGm2 }; })),
    dyeCap: chem.map((ls, k) => ls.map((l) => Math.max(0.02, Math.abs(par[k][3]) * l.cap))),
    dyeYield: chem.map((ls, k) => ls.map((l) => Math.min(1, Math.abs(par[k][4])) * yieldMax[k] / (1 + Math.pow(10, par[k][5]) * l.d))) };
}
const A = (film) => film.midA.map((m) => LE.map((x) => m * Math.pow(10, x)));
function sim(film) { const w = wedge(film, { lut, A: A(film), Texp: 1 / 125 }); return { dens: w.dye.map((d) => d.map((v) => v - d[0])), sigma: w.sigma }; }
function lossK(par, k) { const s = sim(makeFilm(par)); let e = 0, eg = 0;
  for (let i = 0; i < LE.length; i++) { e += (LE[i] > -1.8 && LE[i] < 2.8 ? 1 : 0.4) * (s.dens[k][i] - target[k][i]) ** 2;
    const d = s.dens[k][i]; if (d > 0.08 && d < 1.9) eg += Math.log10(Math.max(1e-5, s.sigma[k][i]) / targetSigma(k, d, PGI)) ** 2; }
  const p = par[k]; let pen = 0;
  for (const j of [0, 1, 2]) if (Math.abs(p[j]) > 1) pen += (Math.abs(p[j]) - 1) ** 2;          // within ten times G 400's emulsions
  const s3 = Math.abs(p[3]); if (s3 > 1.5) pen += 4 * (s3 - 1.5) ** 2; if (s3 < 0.5) pen += 4 * (0.5 - s3) ** 2;   // the dyes' absorption within the textbook range
  if (Math.abs(p[4]) > 1) pen += 4 * (Math.abs(p[4]) - 1) ** 2; if (p[5] > 3) pen += (p[5] - 3) ** 2; if (p[5] < -1) pen += (p[5] + 1) ** 2;
  return e + W_GRAIN * eg + pen; }
function nm(f, x0, steps, iters) { const n = x0.length; let pts = [x0.slice()]; for (let i = 0; i < n; i++) { const x = x0.slice(); x[i] += steps[i]; pts.push(x); }
  let vals = pts.map(f);
  for (let it = 0; it < iters; it++) { const idx = vals.map((v, i) => i).sort((a, b) => vals[a] - vals[b]); pts = idx.map((i) => pts[i]); vals = idx.map((i) => vals[i]);
    const c = new Array(n).fill(0); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c[j] += pts[i][j] / n;
    const w = pts[n], xr = c.map((v, j) => 2 * v - w[j]), fr = f(xr);
    if (fr < vals[0]) { const xe = c.map((v, j) => 3 * v - 2 * w[j]), fe = f(xe); if (fe < fr) { pts[n] = xe; vals[n] = fe; } else { pts[n] = xr; vals[n] = fr; } }
    else if (fr < vals[n - 1]) { pts[n] = xr; vals[n] = fr; } else { const xc = c.map((v, j) => (v + w[j]) / 2), fc = f(xc); if (fc < vals[n]) { pts[n] = xc; vals[n] = fc; } else for (let i = 1; i <= n; i++) { pts[i] = pts[i].map((v, j) => (v + pts[0][j]) / 2); vals[i] = f(pts[i]); } } }
  const b = vals.indexOf(Math.min(...vals)); return { x: pts[b], f: vals[b] }; }
// several starts per record (the inhibitor strength makes the surface lumpy); the best one is kept
const starts = [[0, 0, 0, 0.8, 0.3, 0.5], [0, 0, 0, 0.8, 0.6, 1.5], [0.3, 0, -0.3, 1, 0.15, 0], [-0.2, 0.2, 0.3, 0.7, 0.8, 2.2]];
let par = [0, 1, 2].map(() => starts[0].slice());
for (let round = 0; round < +(process.env.ROUNDS || 3); round++) for (let k = 0; k < 3; k++) {
  const f = (x) => { const q = par.map((p) => p.slice()); q[k] = x; return lossK(q, k); };
  let best = null; for (const s0 of round === 0 ? starts : [par[k]]) { const r = nm(f, s0, [0.2, 0.2, 0.2, 0.15, 0.15, 0.5], +(process.env.ITERS || 400)); if (!best || r.f < best.f) best = r; }
  par[k] = best.x;
}
const film = makeFilm(par), s = sim(film), L = LE.map((x, i) => i).filter((i) => LE[i] <= 2.21);
const rms = [0, 1, 2].map((k) => Math.sqrt(L.reduce((a, i) => a + (s.dens[k][i] - target[k][i]) ** 2, 0) / L.length));
const pgi = [0, 1, 2].map((k) => { let a = 0, n = 0; LE.forEach((x, i) => { const d = s.dens[k][i]; if (d > 0.08 && d < 1.9) { a += Math.log2(s.sigma[k][i] / targetSigma(k, d, PGI)); n++; } }); return PGI + 20 * a / n; });
console.log(`${REC.name}: curves rms to +2.2 ${rms.map((v) => v.toFixed(3)).join(' ')} (all ${Math.sqrt(rms.reduce((a, v) => a + v * v, 0) / 3).toFixed(3)})   grain as PGI ${pgi.map((v) => v.toFixed(1)).join(' ')} (sheet ${PGI})`);
par.forEach((p, k) => console.log(' ', 'RGB'[k], 'light vs G 400 class', p.slice(0, 3).map((v) => Math.pow(10, v).toFixed(2)).join('/'), ' cap scale', Math.abs(p[3]).toFixed(2), ' yield share', Math.min(1, Math.abs(p[4])).toFixed(3), ' K', Math.pow(10, p[5]).toFixed(1),
  ' d', chem[k].map((l) => l.d.toFixed(3)).join('/'), ' yields', film.dyeYield[k].map((v) => v.toFixed(3)).join('/'), ' caps', film.dyeCap[k].map((v) => v.toFixed(2)).join('/'), ' eta', film.pops[k].map((q) => q.eta.toFixed(4)).join(' ')));
if (process.argv[3] === 'write') {
  film.logE = LE; film.fitted = s.dens.map((r) => r.map((v) => +v.toFixed(4))); film.target = target;
  film.grain = { apertureUm2: Math.PI * 576, pgi: PGI, fitted: s.sigma.map((r) => r.map((v) => +v.toFixed(5))), target: s.dens.map((r, k) => r.map((v) => +targetSigma(k, v, PGI).toFixed(5))) };
  film.pops.flat().forEach((q) => { q.eta = +q.eta.toFixed(5); });
  film.chemistry = { couplerMmolM2: chem.map((ls) => ls.map((l) => +l.mmol.toFixed(4))), dirMmolM2: chem.map((ls) => ls.map((l) => +l.dir.toFixed(4))), capScale: par.map((p) => +Math.abs(p[3]).toFixed(3)), yieldShare: par.map((p) => +Math.min(1, Math.abs(p[4])).toFixed(4)), K: par.map((p) => +Math.pow(10, p[5]).toFixed(2)), lightVsG400: par.map((p) => p.slice(0, 3).map((v) => +Math.pow(10, v).toFixed(3))) };
  film.source = 'Grain sizes and thicknesses, silver, image and DIR couplers, layer by layer, from the multilayer of US 5,763,145 (H. G. Ling, Eastman Kodak; filed 1996, granted 1998). Each layer\'s most dye from its couplers\' moles; its dye per unit of silver cut back by its own DIR couplers. Spectral data from G 400. Fitted to the curves and Print Grain Index of Kodak data sheet E-7023: the light each speed class of emulsion absorbs, one scale per record on the dyes\' absorption, one dye yield and one inhibitor strength per record.';
  fs.writeFileSync(root + 'data/calib_hl145.json', JSON.stringify(film)); console.log('wrote data/calib_hl145.json');
}
