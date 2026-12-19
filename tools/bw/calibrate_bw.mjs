// Calibrate a black-and-white film: one panchromatic silver record (the engine's record 0) holding up to three
// emulsions (fast, medium, slow), developed in a black-and-white developer at 20 °C.
//
// Physics kept apart from the colour films:
//  - Grain shape. Tri-X and Plus-X have three-dimensional crystals: a grain's silver goes as its projected area to
//    the power 3/2 (its thickness is about its width). T-MAX's T-GRAIN crystals are thin tablets about 0.14 µm
//    thick whatever their area, so they catch light with a big area but carry little silver: same speed, less
//    silver per grain, finer grain. The engine counts silver in units of a 0.12 µm thick crystal (thick).
//  - Density is the developed silver itself, at the film's covering power (optical density per g/m² of silver),
//    which falls a little as the developed grains get bigger. There is no coupler: nothing caps it but the silver.
//  - The latent-image kinetics are the film's own (tools/bw/fit_kinetics.mjs, from Kodak's reciprocity table).
//  - Development: induction and growth of each kind of grain, fog, developer used and bromide released by the
//    silver, all fitted to Kodak's family of D-76 curves at several development times, which is what pins down
//    how contrast grows with time. The granularity at a net density of 1.0 is the sheet's diffuse rms.
// Then each other developer is given the activity that reaches the same contrast index in Kodak's time for it.
// Usage: node tools/bw/calibrate_bw.mjs trix400|plusx125|tmax400|techpan|p3200        (FRESH=1 to ignore the last fit)
import fs from 'fs';
import * as S from '../../js/spectra.js';
import * as K from '../../js/kinetics.js';
import { createDevelop } from '../../js/develop.js';
import { wedge, APERTURE_UM2 } from '../granularity.mjs';
import { contrastIndex } from './ci_only.mjs';

const stock = process.argv[2] || 'trix400';
const root = new URL('../..', import.meta.url).pathname, read = (f) => JSON.parse(fs.readFileSync(root + 'data/' + f));
// silver: g/m² a roll film of the kind carries (weak prior); rms: the sheet's diffuse rms granularity ×1000 at net D 1.0
// times: Kodak's small-tank development times at 20 °C (minutes) for each developer, aiming at a contrast index of 0.56
const cfg = {
  trix400: { iso: 400, label: 'X 400', shape: 'cubic', areas: [1.0, 0.45, 0.18], silver: 5.5, rms: 17, refAgitation: 'largeTank', granTime: 8,
    times: { mq: 6.75, mq11: 9.75, asc: 7, asc11: 9, conc: 3.75 } },
  plusx125: { iso: 125, label: 'X 125', shape: 'cubic', areas: [0.42, 0.18, 0.07], silver: 4.5, rms: 10, refAgitation: 'inversions', granTime: 5,
    times: { mq: 5.5, mq11: 8.5, asc: 5.5, conc: 3.5 } },
  tmax400: { iso: 400, label: 'T 400', shape: 'tabular', areas: [2.0, 0.9, 0.35], silver: 3.6, rms: 10, refAgitation: 'inversions', granTime: 8,
    times: { mq: 7.5, mq11: 10.25, asc: 6.5, asc11: 9.25, conc: 5.5 } },
  // Technical Pan: a fine, uniform cubic emulsion with extended red sensitivity, made for high contrast. Kodak gives D-76 curves
  // at 6–12 minutes (contrast index about 1.2 to 2.5) and HC-110 (B) from 4 minutes; its pictorial use needed a special
  // low-contrast developer, so in the app's developers it comes out stark, as it does in a standard developer. Rated at 25,
  // the sheet's trial exposure index (the fit's speed point in D-76 at 6 minutes is about 20). Granularity:
  // the sheet's 8 (HC-110 at dilution D, about the contrast of D-76 at 8 minutes).
  techpan: { iso: 25, label: 'TP 25', shape: 'cubic', areas: [0.12, 0.06, 0.03], aMin: 0.01, silver: 3.5, rms: 8, refAgitation: 'inversions', granTime: 8,
    times: { mq: 6, mq11: 8.5, asc: 6, asc11: 8.5, conc: 4 } },
  // T-MAX P3200: big T-GRAIN tablets, rated at EI 3200 and developed for it (F-4001's times at EI 3200, 20 °C; the sheet
  // has no D-76 1+1 time, so it gets D-76's plus a third). Curves: D-76 at 6, 7.5 and 10 minutes. Granularity 18 (D-76).
  p3200: { iso: 3200, label: 'P 3200', shape: 'tabular', areas: [3.5, 1.5, 0.6], silver: 5, rms: 18, refAgitation: 'inversions', granTime: 10,
    times: { mq: 14, mq11: 18.5, asc: 13.5, asc11: 18.5, conc: 10.5 } },
}[stock];
// the developers (generic names in the app): what sets each apart besides its activity
//   mq: metol–hydroquinone–borax, stock (D-76)          mq11: the same diluted 1+1: half the developing agent, used up twice as fast where silver develops
//   asc: ascorbate–phenidone (XTOL): superadditive, develops weaker latent specks a little sooner (about a third of a stop of shadow speed)
//   conc: liquid concentrate at dilution B (HC-110): very active, a little more fog
const DEV = {
  mq: { name: 'D-76', alphaD: 1, sub: 1, fog: 1 },
  mq11: { name: 'D-76 1:1', alphaD: 2, sub: 1, fog: 1 },
  asc: { name: 'XTOL', alphaD: 1, sub: 0.7, fog: 1 },
  asc11: { name: 'XTOL 1:1', alphaD: 2, sub: 0.7, fog: 1 },
  conc: { name: 'HC-110 (B)', alphaD: 1.5, sub: 1, fog: 1.6 },
};
const prof = S.prepareProfile(read(`film_${stock}.json`)), kin = read(`kin_${stock}.json`);
const lut = Float32Array.from(kin.data), base = prof.base[34];   // base density at 550 nm (neutral)
const ref = prof.raw.bw.curves;
const midA = S.layerFluence(S.photonFluenceForExposure(Float64Array.from(S.LAMBDA, (l) => S.planck(l, 5500)), S.midgrayH(cfg.iso)), prof)[0];
const Texp = 1 / 100, CP_UNIT = 0.446;   // g/m² of silver in a coverage of 1 of 0.12 µm thick silver bromide
const LOGH = []; for (let x = -3.4; x <= 0.301; x += 0.125) LOGH.push(+x.toFixed(3));
const A0 = LOGH.map((h) => midA * Math.pow(10, h) / S.midgrayH(cfg.iso)), Z = LOGH.map(() => 0);
const target = ref.map((c) => LOGH.map((h) => (h >= c.logH[0] && h <= c.logH[c.logH.length - 1] ? S.interpCurve(c.logH, c.D, h) : NaN)));

const ecd = (a) => 2 * Math.sqrt(a / Math.PI);
const thickOf = (a) => (cfg.shape === 'tabular' ? 0.14 : 0.886 * ecd(a)) / 0.12;
// par: [ls, sg, lcv, lgA] × 3 emulsions, log10 covering power, log10 [tau latent, 1 short, 2 short, fog], log10 growth
function makeFilm(par) {
  const pops = [0, 1, 2].map((j) => {
    const area = cfg.areas[j] * Math.pow(10, par[4 * j + 3]), sg = Math.abs(par[4 * j + 1]), sa = Math.min(sg, 0.5);
    return { area, eta: Math.pow(10, par[4 * j]) / area, sigma: sa, etaSpread: sg - sa, coverage: Math.pow(10, par[4 * j + 2]), thick: thickOf(area), rank: j };
  });
  const cp = Math.pow(10, par[12]);
  return { mono: true, pops: [pops, [], []], dyeYield: [pops.map((p) => +(cp * CP_UNIT * Math.pow(ecd(p.area), -0.3)).toFixed(5)), [1, 1, 1], [1, 1, 1]], dyeCap: [[1000, 1000, 1000], [1, 1, 1], [1, 1, 1]], coveringPower: cp };
}
function makeChem(par, dev = DEV.mq, activity = 1) {
  const t = [13, 14, 15, 16].map((i) => Math.pow(10, par[i]));
  return { tempC: 20, Ea: 60e3, dilution: activity, tau: [t[0], t[1] * dev.sub, t[2] * dev.sub, t[3] / dev.fog], growth: Math.pow(10, par[17]),
    alphaD: 0.2 * dev.alphaD, dirRelease: 0, agitation: cfg.refAgitation };
}
let DT = 2;   // development time step while fitting (s); the results below are at 1 s
function run(film, chem, timeMin) { const w = wedge(film, { lut, A: [A0, Z, Z], Texp, chem: { ...chem, timeS: timeMin * 60 }, dt: DT }); return { D: w.dye[0], sigma: w.sigma[0] }; }
// density (net of the fog) → rms, by interpolation along the wedge
function sigmaAt(r, net) { const fog = r.D[0]; for (let i = 1; i < r.D.length; i++) if (r.D[i] - fog >= net) { const t = (net - (r.D[i - 1] - fog)) / Math.max(1e-9, r.D[i] - r.D[i - 1]); return r.sigma[i - 1] + t * (r.sigma[i] - r.sigma[i - 1]); } return r.sigma[r.sigma.length - 1]; }
const W_GRAIN = 3;
function loss(par, parts) {
  const film = makeFilm(par), chem = makeChem(par);
  let e = 0, n = 0, eg = 0;
  ref.forEach((c, ci) => {
    const r = run(film, chem, c.min);
    LOGH.forEach((h, i) => { const t = target[ci][i]; if (Number.isNaN(t)) return; const w = h > -3.25 && h < 0.2 ? 1 : 0.3; e += w * (base + r.D[i] - t) ** 2; n++; });
    if (c.min === cfg.granTime) eg = Math.log10(Math.max(1e-6, sigmaAt(r, 1.0)) / (cfg.rms / 1000)) ** 2;
  });
  if (parts) { parts.curves = e; parts.n = n; parts.grain = eg; }
  e += W_GRAIN * eg;
  // priors: physical grains
  let silver = 0;
  film.pops[0].forEach((p, j) => {
    silver += p.coverage * p.thick * CP_UNIT;
    // share of the light on a grain that it absorbs: a thick crystal takes up to about a third (blue, where silver
    // bromide itself absorbs), a thin tablet only what its dye monolayer takes
    const etaMax = cfg.shape === 'tabular' ? 0.15 : 0.3; if (p.eta > etaMax) e += 2 * Math.log10(p.eta / etaMax) ** 2;
    const aMin = cfg.aMin || 0.05; if (p.area > 12) e += Math.log10(p.area / 12) ** 2; if (p.area < aMin) e += 4 * Math.log10(aMin / p.area) ** 2;
    const sg = Math.abs(par[4 * j + 1]); if (sg > 1.4) e += (sg - 1.4) ** 2;
    if (p.coverage < 0.05) e += 0.05 * Math.log10(0.05 / p.coverage) ** 2;
    if (p.eta < 0.02) e += 2 * Math.log10(0.02 / p.eta) ** 2;   // a slow emulsion is slow because its grains are small, not because they are blind
  });
  if (par[4] > par[0] - 0.2) e += (par[4] - par[0] + 0.2) ** 2; if (par[8] > par[4] - 0.2) e += (par[8] - par[4] + 0.2) ** 2;   // fast > medium > slow
  for (let j = 0; j < 2; j++) { const r = Math.log10(film.pops[0][j + 1].area / film.pops[0][j].area); if (r > -0.1) e += (r + 0.1) ** 2; }
  e += 0.5 * Math.log10(silver / cfg.silver) ** 2;
  const cp = film.coveringPower, [lo, hi] = cfg.shape === 'tabular' ? [0.6, 1.6] : [0.35, 1.1];
  if (cp < lo) e += Math.log10(lo / cp) ** 2; if (cp > hi) e += Math.log10(cp / hi) ** 2;
  const tau = [13, 14, 15, 16].map((i) => par[i]); for (let q = 0; q < 3; q++) if (tau[q + 1] < tau[q] + 0.1) e += (tau[q] + 0.1 - tau[q + 1]) ** 2;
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
// photons a grain must catch for an even chance of a latent image at the sensitometer's exposure time
function threshold() { const p = [0, 0, 0]; let lo = 0.05, hi = 3000; for (let k = 0; k < 50; k++) { const m = Math.sqrt(lo * hi); K.lutLookup(lut, m, Texp, p); if (p[0] < 0.5) lo = m; else hi = m; } return Math.sqrt(lo * hi); }

const outPath = root + `data/calib_${stock}.json`;
let par;
if (fs.existsSync(outPath + '.par') && !process.env.FRESH) par = JSON.parse(fs.readFileSync(outPath + '.par'));
else if (fs.existsSync(outPath) && !process.env.FRESH) par = JSON.parse(fs.readFileSync(outPath)).par;
else {
  const thr = threshold(), Hsp = Math.pow(10, -2.6) / S.midgrayH(cfg.iso);   // around the speed point
  par = [];
  for (let j = 0; j < 3; j++) { const lv = Math.log10(thr / (midA * Hsp)) + 0.15 - 0.55 * j, cov = cfg.silver / CP_UNIT / 3 / thickOf(cfg.areas[j]); par.push(lv, 0.5, Math.log10(cov), 0); }
  par.push(Math.log10(cfg.shape === 'tabular' ? 1.0 : 0.6), Math.log10(40), Math.log10(300), Math.log10(1500), Math.log10(15000), Math.log10(1 / 100));
}
const report = (tag) => { const q = {}; const l = loss(par, q); console.error(tag, 'loss', l.toFixed(4), ' curves rms', Math.sqrt(q.curves / q.n).toFixed(3), 'D  grain', q.grain.toFixed(3)); };
report('start');
const ROUNDS = +(process.env.ROUNDS || 4), ITERS = +(process.env.ITERS || 700);
const steps = [0.2, 0.15, 0.2, 0.12, 0.2, 0.15, 0.2, 0.12, 0.2, 0.15, 0.2, 0.12, 0.08, 0.15, 0.15, 0.15, 0.2, 0.15];
for (let round = 0; round < ROUNDS; round++) {
  // the emulsion with the covering power, then the chemistry, then everything
  for (const block of [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], [12, 13, 14, 15, 16, 17], null]) {
    const idx = block || par.map((_, i) => i);
    const f = (x) => { const q = par.slice(); idx.forEach((i, k) => (q[i] = x[k])); return loss(q); };
    const r = nelderMead(f, idx.map((i) => par[i]), idx.map((i) => steps[i] * (round ? 0.6 : 1)), block ? ITERS : ITERS * 1.5);
    idx.forEach((i, k) => (par[i] = r.x[k]));
  }
  report('round ' + round);
  fs.writeFileSync(outPath + '.par', JSON.stringify(par));
}
DT = 1;

// ---- results
const film = makeFilm(par), chem = makeChem(par);
console.log('\nlogH ' + ref.map((c) => `${c.min} min`.padStart(13)).join(''));
const runs = ref.map((c) => run(film, chem, c.min));
for (let i = 0; i < LOGH.length; i += 3) console.log(LOGH[i].toFixed(1).padStart(5), ref.map((c, ci) => `${(base + runs[ci].D[i]).toFixed(2)}/${Number.isNaN(target[ci][i]) ? ' -- ' : target[ci][i].toFixed(2)}`.padStart(13)).join(''));
ref.forEach((c, ci) => console.log(`${c.min} min: contrast index ${contrastIndex(LOGH, runs[ci].D.map((d) => d + base)).toFixed(2)} (sheet ${contrastIndex(c.logH, c.D).toFixed(2)})`));
const gr = runs[ref.findIndex((c) => c.min === cfg.granTime)];
console.log(`rms granularity at net D 1.0: ${(1000 * sigmaAt(gr, 1.0)).toFixed(1)} (sheet ${cfg.rms})`);
let silver = 0;
film.pops[0].forEach((p, j) => { silver += p.coverage * p.thick * CP_UNIT; console.log(['fast', 'medium', 'slow'][j], `area ${p.area.toFixed(3)} µm² (${ecd(p.area).toFixed(2)} µm across, ${(p.thick * 0.12).toFixed(2)} µm thick)  eta ${p.eta.toFixed(3)}  spread ${p.sigma.toFixed(2)}+${p.etaSpread.toFixed(2)}  silver ${(p.coverage * p.thick * CP_UNIT).toFixed(2)} g/m²  density per unit ${film.dyeYield[0][j].toFixed(3)}`); });
console.log(`silver ${silver.toFixed(2)} g/m², covering power ${film.coveringPower.toFixed(2)} D per g/m²; chemistry`, { tau: chem.tau.map((v) => +v.toFixed(1)), growth: +chem.growth.toFixed(5) });

// film-level reciprocity: extra exposure for the same speed point (net 0.1) at long and short times
function speedPoint(T, chemX, tMin) {
  const w = wedge(film, { lut, A: [A0, Z, Z], Texp: T, chem: { ...chemX, timeS: tMin * 60 } }); const D = w.dye[0], fog = D[0];
  for (let i = 1; i < D.length; i++) if (D[i] - fog >= 0.1) return LOGH[i - 1] + (fog + 0.1 - D[i - 1]) / (D[i] - D[i - 1]) * 0.1;
  return NaN;
}
const devRef = { ...chem, agitation: 'inversions' }, tRef = cfg.times.mq;
const sp0 = speedPoint(1e-2, devRef, tRef);
console.log(`speed point (net 0.1) in D-76 small tank ${tRef} min: log H ${sp0.toFixed(2)} → ISO-style speed ${(0.8 / Math.pow(10, sp0)).toFixed(0)}`);
console.log('reciprocity (stops more light), film level:', [1e-4, 1, 10, 100].map((T) => `${T} s: ${((speedPoint(T, devRef, tRef) - sp0) / Math.log10(2)).toFixed(2)}`).join('  '));

// ---- developers: the activity that gives each one the D-76 contrast index in Kodak's time for it (small tank, 20 °C)
const ciOf = (ch, tMin) => contrastIndex(LOGH, run(film, ch, tMin).D.map((d) => d + base));
const ciRef = ciOf(devRef, tRef);
const developers = {};
for (const [key, tMin] of Object.entries(cfg.times)) {
  const d = DEV[key]; let act = 1;
  if (key !== 'mq') {
    let lo = -1.2, hi = 1.2;
    for (let it = 0; it < 30; it++) { const m = 0.5 * (lo + hi); if (ciOf({ ...makeChem(par, d, Math.pow(10, m)), agitation: 'inversions' }, tMin) < ciRef) lo = m; else hi = m; }
    act = Math.pow(10, 0.5 * (lo + hi));
  }
  const ch = { ...makeChem(par, d, act), agitation: 'inversions', timeS: tMin * 60 };
  developers[key] = { name: d.name, minutes: tMin, ...ch, dilution: +act.toFixed(4) };
  const sp = speedPoint(1e-2, ch, tMin);
  console.log(`${d.name.padEnd(11)} ${String(tMin).padStart(5)} min  activity ${act.toFixed(2)}  CI ${ciOf(ch, tMin).toFixed(2)}  speed ${(0.8 / Math.pow(10, sp)).toFixed(0)}`);
}
fs.writeFileSync(outPath, JSON.stringify({
  stock, label: cfg.label, iso: cfg.iso, mono: true, midA: [midA, midA, midA], exposureTimeRef: Texp, profile: `film_${stock}.json`, kinetics: `kin_${stock}.json`,
  ...film, chem: developers.mq, developers, par,
  logE: LOGH, fitted: ref.map((c, ci) => runs[ci].D.map((d) => +(d + base).toFixed(4))), target: target.map((r) => r.map((v) => (Number.isNaN(v) ? null : +v.toFixed(4)))), targetTimes: ref.map((c) => c.min),
  grain: { apertureUm2: APERTURE_UM2, rms: cfg.rms, fitted: +(1000 * sigmaAt(gr, 1.0)).toFixed(2) },
}));
console.log('wrote', `data/calib_${stock}.json`);
