// Calibrate a colour reversal (slide) film against its data sheet: the emulsion of each record (fast, medium and slow
// sub-layers: grain size and spread, how much light a grain absorbs, how much silver is coated), and the dye a unit of
// silver makes, so that a step wedge, exposed in daylight, through the first developer, fogged and colour-developed
// (js/develop.js, film.reversal), reproduces the sheet's falling Status A curves, and its grain the sheet's diffuse rms
// granularity at a visual density of 1.0.
//
// The two processes differ in where the coupler is:
//  - E-6 (Ektachrome): coated in each sub-layer of the film, so each sub-layer can make only so much dye (dyeCap, fitted)
//  - K-14 (Kodachrome): in the three colour developers; the film carries silver halide and nothing else, so the dye a
//    layer makes is set by the silver alone (dyeCap fixed far above anything the silver can reach). Its layers are
//    thin, which is why it is so sharp.
// Usage: node tools/slides/calibrate_slide.mjs kodachrome64|e100vs     (FRESH=1: ignore the last fit; ROUNDS, ITERS)
import fs from 'fs';
import * as S from '../../js/spectra.js';
import { wedge, APERTURE_UM2, V3_50D } from '../granularity.mjs';

const stock = process.argv[2] || 'e100vs';
const cfg = {
  // K-14's first developer is a strong one (and its dye comes later, from three colour developers): half again C-41's activity
  kodachrome64: { label: 'K 64', areas: [0.5, 0.2, 0.08], texp: 1 / 50, coupler: 'developer', chem: { tempC: 37.8, timeS: 210, dilution: 1.5 } },
  e100vs: { label: 'E 100', areas: [0.7, 0.28, 0.11], texp: 1 / 100, coupler: 'film', chem: { tempC: 38, timeS: 360 } },
}[stock];
const root = new URL('../..', import.meta.url).pathname;
const raw = JSON.parse(fs.readFileSync(root + `data/film_${stock}.json`));
const prof = S.prepareProfile(raw);
const iso = raw.iso, RMS = raw.rms;
const lut = Float32Array.from(JSON.parse(fs.readFileSync(root + 'data/lut.json')).data);

const spd = Float64Array.from(S.LAMBDA, (l) => S.planck(l, 5500));
const midA = S.layerFluence(S.photonFluenceForExposure(spd, S.midgrayH(iso)), prof);
console.log('mid-grey layer fluence (photons/µm²):', midA.map((v) => v.toFixed(1)).join(' '));

const LOGE = []; for (let x = -2.4; x <= 1.4001; x += 0.1) LOGE.push(+x.toFixed(2));
const statusA = [0, 1, 2].map((k) => LOGE.map((x) => S.interpCurve(prof.logE, prof.curves[k], x)));
const base = prof.base[34];   // the clear support (flat)
// The sheet's curves are Status A densities: what a densitometer reads through narrow red, green and blue filters
// (peaks near 645, 540 and 445 nm). The engine's dye amounts are in the units of the sheet's dye plot (each dye
// normalised so that equal amounts make a visual neutral); a cyan dye also takes a little green and blue, and so on.
// So each step's three Status A densities are turned into the three dye amounts that read that way.
const LAM = Array.from(S.LAMBDA), gauss = (c, w) => LAM.map((l) => Math.exp(-0.5 * ((l - c) / w) ** 2));
const RESP = [gauss(645, 12), gauss(538, 14), gauss(445, 13)];
function readA(a) {
  const D = LAM.map((_, i) => a[0] * prof.dye[0][i] + a[1] * prof.dye[1][i] + a[2] * prof.dye[2][i] + base);
  return RESP.map((r) => { let t = 0, n = 0; r.forEach((w, i) => { t += w * Math.pow(10, -D[i]); n += w; }); return -Math.log10(t / n); });
}
function amounts(dA) {
  let a = dA.map((v) => Math.max(0, v - base));
  for (let it = 0; it < 30; it++) {
    const r = readA(a).map((v, k) => v - dA[k]); if (Math.hypot(...r) < 1e-5) break;
    const J = [0, 1, 2].map((j) => { const q = a.slice(); q[j] += 1e-3; return readA(q).map((v, k) => (v - dA[k] - r[k]) / 1e-3); });
    const dx = S.solve3([0, 1, 2].map((k) => [0, 1, 2].map((j) => J[j][k])), r.map((v) => -v));
    a = a.map((v, j) => Math.max(0, v + dx[j]));
  }
  return a;
}
const amt = LOGE.map((_, i) => amounts([0, 1, 2].map((k) => statusA[k][i])));
const target = [0, 1, 2].map((k) => amt.map((a) => a[k] + base));   // the dye amounts (plus the base, as the wedge reports them)
console.log('Status A → dye amounts at mid-grey:', [0, 1, 2].map((k) => statusA[k][24].toFixed(2)).join(' '), '→', amt[24].map((v) => v.toFixed(2)).join(' '), '  D-max', amt[0].map((v) => v.toFixed(2)).join(' '));

// how much each dye adds to a visual density (small-density weights under 5000 K): grain of each record seen by eye
const lam = Array.from(S.LAMBDA), ill = lam.map((l) => S.planck(l, 5000));
let ny = 0; lam.forEach((l, i) => { ny += ill[i] * S.ybar(l); });
const vis = [0, 1, 2].map((k) => lam.reduce((s, l, i) => s + ill[i] * S.ybar(l) * (prof.dye[k][i] || 0), 0) / ny);
const vsum = vis.reduce((a, b) => a + b); const vw = vis.map((v) => v / vsum);   // shares of a visual density
console.log('visual weight of each dye (C M Y):', vw.map((v) => v.toFixed(2)).join(' '));
// the split of grain between the records, from the one modern Kodak colour film with per-record rms curves of a slow speed
const GSHAPE = [V3_50D.sigma[0][4] / V3_50D.sigma[1][4], 1, V3_50D.sigma[2][4] / V3_50D.sigma[1][4]];

const W_GRAIN = 0.4, ETA_MAX = 0.1, SG_MAX = 1.5, SA_MAX = 0.5, Y_MAX = 3, A_MIN = 0.04, A_MAX = 6;
const KCAP = 60;   // K-14: no coupler in the film; the cap is out of reach
const kodachrome = cfg.coupler === 'developer';
function makeFilm(par) {
  return {
    reversal: true,
    pops: par.map((p) => [0, 1, 2].map((j) => { const area = cfg.areas[j] * Math.pow(10, p[13 + j]);
      const sg = Math.abs(p[4 * j + 1]), sa = Math.min(sg, SA_MAX);
      return { area, eta: Math.pow(10, p[4 * j]) / area, sigma: sa, etaSpread: sg - sa, coverage: Math.abs(p[4 * j + 2]) }; })),
    dyeYield: par.map((p) => { const y = Math.abs(p[12]); return [y, y, y]; }),
    dyeCap: par.map((p) => [0, 1, 2].map((j) => (kodachrome ? KCAP : Math.abs(p[4 * j + 3]) + 0.02))),
  };
}
const Aw = [0, 1, 2].map((k) => LOGE.map((x) => midA[k] * Math.pow(10, x)));
function sim(film) { const w = wedge(film, { lut, A: Aw, Texp: cfg.texp, chem: cfg.chem, dt: DT }); return { dens: w.dye.map((d) => d.map((v) => v + base)), sigma: w.sigma }; }
let DT = 2;
// visual rms at a visual density of 1.0 (diffuse, 48 µm), and each record's at that step
function grainAt(s) {
  const vd = LOGE.map((_, i) => vw[0] * s.dens[0][i] + vw[1] * s.dens[1][i] + vw[2] * s.dens[2][i]);
  for (let i = 1; i < vd.length; i++) if ((vd[i - 1] - 1) * (vd[i] - 1) <= 0) {
    const t = (vd[i - 1] - 1) / (vd[i - 1] - vd[i]);
    const sk = [0, 1, 2].map((k) => s.sigma[k][i - 1] + t * (s.sigma[k][i] - s.sigma[k][i - 1]));
    return { vis: Math.sqrt(sk.reduce((a, v, k) => a + (vw[k] * v) ** 2, 0)), rec: sk };
  }
  return { vis: 1, rec: [1, 1, 1] };
}
function loss(par, parts) {
  const film = makeFilm(par), s = sim(film);
  let e = 0;
  for (let k = 0; k < 3; k++) for (let i = 0; i < LOGE.length; i++) {
    // the clear highlights matter most on a slide
    const w = target[k][i] < 0.3 ? 2 : target[k][i] < 3.2 ? 1 : 0.4; e += w * (s.dens[k][i] - target[k][i]) ** 2;
  }
  const g = grainAt(s);
  let eg = Math.log10(g.vis / (RMS / 1000)) ** 2;
  for (const k of [0, 2]) eg += 0.15 * Math.log10((g.rec[k] / g.rec[1]) / GSHAPE[k]) ** 2;
  if (parts) { parts.curves = e; parts.grain = eg; parts.g = g; }
  e += W_GRAIN * eg;
  par.forEach((p, k) => {
    let cov = 0;
    for (let j = 0; j < 3; j++) {
      const sg = Math.abs(p[4 * j + 1]); if (sg > SG_MAX) e += (sg - SG_MAX) ** 2;
      const eta = film.pops[k][j].eta; if (eta > ETA_MAX) e += 2 * Math.log10(eta / ETA_MAX) ** 2;
      const etaTop = eta * Math.exp(2 * film.pops[k][j].etaSpread); if (etaTop > 3 * ETA_MAX) e += 2 * Math.log10(etaTop / (3 * ETA_MAX)) ** 2;
      const cv = Math.abs(p[4 * j + 2]); cov += cv; if (cv < 0.1) e += 0.02 * (0.1 - cv);
      const a = film.pops[k][j].area; if (a > A_MAX) e += Math.log10(a / A_MAX) ** 2; if (a < A_MIN) e += Math.log10(A_MIN / a) ** 2;
    }
    if (p[4] > p[0] - 0.25) e += (p[4] - p[0] + 0.25) ** 2; if (p[8] > p[4] - 0.25) e += (p[8] - p[4] + 0.25) ** 2;
    for (let j = 0; j < 2; j++) { const r = Math.log10(film.pops[k][j + 1].area / film.pops[k][j].area); if (r > -0.1) e += (r + 0.1) ** 2; }
    e += 0.02 * Math.log10(cov / 3.5) ** 2;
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

const outPath = root + `data/calib_${stock}.json`;
let par;
if (fs.existsSync(outPath + '.par') && !process.env.FRESH) par = JSON.parse(fs.readFileSync(outPath + '.par'));
else {
  // each sub-layer holds back a third of the dye range; the fast one gives way first (at the lowest exposure)
  const Y0 = 1.5;
  par = [0, 1, 2].map((k) => {
    const c = target[k], hi = Math.max(...c), lo = Math.min(...c), p = [];
    const at = (f) => { const d = hi - f * (hi - lo); for (let i = 1; i < c.length; i++) if (c[i] <= d) return LOGE[i]; return 0; };
    for (let j = 0; j < 3; j++) {
      const cx = at([0.2, 0.5, 0.8][j]), a = (hi - lo - base) / 3;
      p.push(Math.log10(5.1 / (midA[k] * Math.pow(10, cx + 0.3))), 0.5, 2 * a / Y0, a * 1.1);
    }
    p.push(Y0, 0, 0, 0);
    return p;
  });
}
const report = (tag) => { const q = {}; const l = loss(par, q); console.log(tag, 'loss', l.toFixed(4), ` curves rms ${Math.sqrt(q.curves / (3 * LOGE.length)).toFixed(3)} D`, ` visual rms ${(1000 * q.g.vis).toFixed(1)} (sheet ${RMS})`, ' R:G:B', q.g.rec.map((v) => (v / q.g.rec[1]).toFixed(2)).join(':')); };
report('initial');
const ROUNDS = +(process.env.ROUNDS || 5), ITERS = +(process.env.ITERS || 900);
const steps = [0.15, 0.1, 0.3, 0.1, 0.15, 0.1, 0.3, 0.1, 0.15, 0.1, 0.3, 0.1, 0.2, 0.15, 0.15, 0.15];
for (let round = 0; round < ROUNDS; round++) {
  for (let k = 0; k < 3; k++) {
    const f = (x) => { const q = par.map((p) => p.slice()); q[k] = x; return loss(q); };
    par[k] = nelderMead(f, par[k], steps.map((v) => v * (round ? 0.6 : 1)), ITERS).x;
  }
  report('round ' + round);
  fs.writeFileSync(outPath + '.par', JSON.stringify(par));
}
DT = 1;
const film = makeFilm(par), s = sim(film);
for (let i = 0; i < LOGE.length; i += 2) console.log(LOGE[i].toFixed(1).padStart(5), [0, 1, 2].map((k) => `${s.dens[k][i].toFixed(2)}/${target[k][i].toFixed(2)}`).join('  '), '  σ×1000', [0, 1, 2].map((k) => (1000 * s.sigma[k][i]).toFixed(1)).join(' '));
const names = ['fast', 'medium', 'slow'];
film.pops.forEach((layer, k) => layer.forEach((p, j) => console.log('RGB'[k], names[j], `area ${p.area.toFixed(3)} µm² (${(2 * Math.sqrt(p.area / Math.PI)).toFixed(2)} µm)  eta ${p.eta.toFixed(3)}  spread ${p.sigma.toFixed(2)}+${p.etaSpread.toFixed(2)}  coverage ${p.coverage.toFixed(2)}  coupler ${kodachrome ? 'in the developer' : film.dyeCap[k][j].toFixed(2) + ' D'}`)));
console.log('dye per unit silver', film.dyeYield.map((v) => v[0].toFixed(3)));
const g = grainAt(s);
fs.writeFileSync(outPath, JSON.stringify({ stock, label: cfg.label, iso, midA, exposureTimeRef: cfg.texp, profile: `film_${stock}.json`, process: raw.process, chem: cfg.chem,
  ...film, logE: LOGE, fitted: s.dens, target, targetStatusA: statusA, base, par,
  grain: { apertureUm2: APERTURE_UM2, rms: RMS, fitted: +(1000 * g.vis).toFixed(2), records: g.rec.map((v) => +(1000 * v).toFixed(2)) } }));
console.log('wrote', `data/calib_${stock}.json`);
