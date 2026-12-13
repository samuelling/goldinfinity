// The recipes with nothing fitted: the "dev" films.
// Each is a patent's multilayer as printed (grain diameter × thickness and silver for every emulsion, image coupler
// per layer; tools/patent/recipe_test.mjs), with one set of constants for all of them in place of everything the
// patents leave out. No data sheet's curves are used, and no film gets a number of its own:
//   · every grain has the same light efficiency (ETA) and the same spread of it (0.5), whatever its size or layer,
//     so a film's speed, the shape of its curve and the balance of its three records come from grain sizes and silver;
//   · developed silver makes all the dye chemistry allows: one dye per two silver (magenta, yellow) or four (cyan);
//   · a layer's most dye is its image coupler's moles times a textbook molar absorption for the dye's class (the
//     molar masses are those of US 5,763,145's couplers; the other patents' couplers are taken to be alike).
// ETA has no textbook value in this model. It is set once, so that the 1996 recipe (ref145) is as dense in its
// green record at mid-grey as the film it was sold as (E-7023), and then used unchanged for all six.
// Spectral sensitivity and dye spectra still come from a data sheet (the film each recipe sits nearest in date),
// because the patents give none; the camera exposes each at its box speed.
// Usage: node tools/patent/build_raw_films.mjs [write]
import fs from 'fs';
import * as S from '../../js/spectra.js';
import { wedge, targetSigma } from '../granularity.mjs';
import { RECIPES } from './recipe_test.mjs';
import { grains, couplers, CHEM } from './patent_film.mjs';

const root = new URL('../..', import.meta.url).pathname, read = (f) => JSON.parse(fs.readFileSync(root + f));
const lut = Float32Array.from(read('data/lut.json').data);
export const RAW = [
  { key: 'raw_hl145', name: 'HL-145 raw', recipe: 'ref145', prof: 'film_ultramax400.json', base: 'calib_ultramax400.json', iso: 400, pgi: 46 },
  { key: 'raw_gold200', name: 'G 200 raw', recipe: 'mlA99', prof: 'film_gold200.json', base: 'calib_gold200.json', iso: 200, pgi: 44 },
  { key: 'raw_p2000', name: 'P-2000 raw', recipe: 'sl2000', prof: 'film_maxv400.json', base: 'calib_maxv400.json', iso: 400, pgi: 48 },
  { key: 'raw_p2003', name: 'P-2003 raw', recipe: 'link03', prof: 'film_ultramax400.json', base: 'calib_ultramax400.json', iso: 400, pgi: 46 },
  { key: 'raw_p2005', name: 'P-2005 raw', recipe: 'singer05', prof: 'film_ultramax400.json', base: 'calib_ultramax400.json', iso: 400, pgi: 46 },
  { key: 'raw_p1999', name: 'P-1999 raw', recipe: 'mlB99', prof: 'film_ultramax800.json', base: 'calib_ultramax800.json', iso: 800, pgi: 48 },
];
const AG_UNIT = 0.446, SPREAD = 0.5, SIZE_SPREAD = 0.5, EQ = { R: 4, G: 2, B: 2 };
const yieldOf = 'RGB'.split('').map((c) => 0.1 * CHEM[c].eps * (AG_UNIT / 107.87) / EQ[c]);
const capPerGram = 'RGB'.split('').map((c) => 0.1 * CHEM[c].eps / CHEM[c].mw);
function makeFilm(r, eta) {
  const rec = RECIPES[r.recipe], g = grains(rec), cp = couplers(rec), gi = read('data/' + r.base);
  return { stock: r.key, label: r.name, iso: r.iso, midA: gi.midA.slice(), exposureTimeRef: gi.exposureTimeRef, profile: r.prof,
    pops: g.map((layer) => layer.map((e) => ({ area: +e.area.toFixed(4), thick: +e.thick.toFixed(3), rank: e.rank, eta, sigma: SIZE_SPREAD, etaSpread: SPREAD, coverage: +e.coverage.toFixed(4), ecd: e.d, t: e.t ?? e.d * 2 / 3, agGm2: e.ag }))),
    dyeYield: yieldOf.map((y) => [y, y, y].map((v) => +v.toFixed(4))), dyeCap: cp.map((ls, k) => ls.map((gm) => +Math.max(0.02, capPerGram[k] * gm).toFixed(4))), _gi: gi };
}
function sim(film) { const gi = film._gi, LE = gi.logE, A = film.midA.map((m) => LE.map((x) => m * Math.pow(10, x)));
  const w = wedge(film, { lut, A, Texp: film.exposureTimeRef }); return { LE, dens: w.dye.map((d) => d.map((v) => v - d[0])), sigma: w.sigma }; }
const at = (LE, d, x) => { for (let i = 1; i < LE.length; i++) if (LE[i] >= x) return d[i - 1] + (d[i] - d[i - 1]) * (x - LE[i - 1]) / (LE[i] - LE[i - 1]); return d[d.length - 1]; };
// ETA: the 1996 recipe's green record at mid-grey, against its data sheet
let lo = -4, hi = 0; const want = (() => { const gi = read('data/calib_ultramax400.json'); return at(gi.logE, gi.target[1], 0); })();
for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2, s = sim(makeFilm(RAW[0], Math.pow(10, m))); if (at(s.LE, s.dens[1], 0) < want) lo = m; else hi = m; }
const ETA = +Math.pow(10, (lo + hi) / 2).toFixed(5);
console.log(`ETA = ${ETA} (the 1996 recipe's green density at mid-grey = ${want.toFixed(3)}, as on E-7023)`);
for (const r of RAW) {
  const film = makeFilm(r, ETA), gi = film._gi, s = sim(film), LE = s.LE; delete film._gi;
  const col = (d, t) => [0, 1, 2].map((k) => { const a = at(LE, d[k], t); return a; });
  const mid = col(s.dens, 0), midT = col(gi.target, 0), gam = [0, 1, 2].map((k) => (at(LE, s.dens[k], 1) - at(LE, s.dens[k], -1)) / 2), gamT = [0, 1, 2].map((k) => (at(LE, gi.target[k], 1) - at(LE, gi.target[k], -1)) / 2);
  // the exposure, in stops, at which each record reaches the sheet's mid-grey density: how far off box speed it is
  const off = [0, 1, 2].map((k) => { for (let x = -3; x <= 3; x += 0.01) if (at(LE, s.dens[k], x) >= midT[k]) return x / Math.log10(2); return NaN; });
  const L = LE.map((x, i) => i).filter((i) => LE[i] <= 2.21), rms = [0, 1, 2].map((k) => Math.sqrt(L.reduce((a, i) => a + (s.dens[k][i] - gi.target[k][i]) ** 2, 0) / L.length));
  const pgi = [0, 1, 2].map((k) => { let a = 0, n = 0; LE.forEach((x, i) => { const d = s.dens[k][i]; if (d > 0.08 && d < 1.9) { a += Math.log2(s.sigma[k][i] / targetSigma(k, d, r.pgi)); n++; } }); return r.pgi + 20 * a / n; });
  const top = [0, 1, 2].map((k) => Math.max(...s.dens[k]));
  console.log(`${r.name.padEnd(12)} density at mid-grey ${mid.map((v) => v.toFixed(2)).join('/')} (sheet ${midT.map((v) => v.toFixed(2)).join('/')})  slope ${gam.map((v) => v.toFixed(2)).join('/')} (sheet ${gamT.map((v) => v.toFixed(2)).join('/')})  stops slow(+)/fast(-) ${off.map((v) => v.toFixed(1)).join('/')}  top ${top.map((v) => v.toFixed(1)).join('/')}  curves off ${rms.map((v) => v.toFixed(2)).join('/')} D  grain PGI ${pgi.map((v) => v.toFixed(0)).join('/')} (sheet ${r.pgi})`);
  if (process.argv[2] === 'write') {
    film.logE = LE; film.fitted = s.dens.map((q) => q.map((v) => +v.toFixed(4))); film.target = gi.target;
    film.grain = { apertureUm2: gi.grain.apertureUm2, pgi: r.pgi, fitted: s.sigma.map((q) => q.map((v) => +v.toFixed(5))), target: s.dens.map((q, k) => q.map((v) => +targetSigma(k, v, r.pgi).toFixed(5))) };
    film.raw = { eta: ETA, etaSpread: SPREAD, dyePerSilver: yieldOf.map((v) => +v.toFixed(3)), densityPerGramCoupler: capPerGram.map((v) => +v.toFixed(2)) };
    film.source = `${RECIPES[r.recipe].src}, as printed, with nothing fitted: one light efficiency for every grain, the dye chemistry allows per silver, textbook dye strength per gram of coupler. Spectral data from ${r.prof}. See tools/patent/build_raw_films.mjs.`;
    fs.writeFileSync(root + `data/calib_${r.key}.json`, JSON.stringify(film));
  }
}
