// A step wedge without drawing a single grain: the expected density of each colour record at
// each exposure, and its granularity (the rms scatter of density a microdensitometer would read
// through a given aperture), both from the grain populations themselves.
//
// Granularity: a grain of a given size bin ends up in one of four classes (latent image, one or
// two atoms short, untouched) with the probabilities of the latent-image table, and after
// development contributes its area times the developed fraction of its class. The grains lie at
// random (a Poisson count in the aperture) and act independently, so the variance of a
// sub-layer's silver in the aperture is the sum over its size bins of
//   n · c² · Σ p_q f_q²        (n grains in the aperture on average, c area per grain / aperture)
// and σ_D follows through the slope of each sub-layer's dye-versus-silver law: where a layer has
// run out of coupler the slope is flat, and its grains stop showing. tools/calibrate.mjs fits this
// to granularity targets; `node tools/granularity.mjs check` compares it with patches developed
// grain by grain (the numbers in data/filters.json).
import { expectedCoverage, populations, NCAT, NSUB, NS } from '../js/emulsion.js';
import { lutLookup } from '../js/kinetics.js';
import { createDevelop, devFrac } from '../js/develop.js';

// Diffuse rms granularity is read through a 48 µm round aperture.
export const APERTURE_UM2 = Math.PI * 24 * 24;

// film: { pops, dyeYield, dyeCap, chem? }; A[k][i]: photons per µm² on record k at step i
export function wedge(film, { lut, A, Texp, apertureUm2 = APERTURE_UM2, chem = film.chem || {}, dt = 1 }) {   // dt: development time step, s
  const pops = populations(film), N = A[0].length;
  const Sarr = new Float32Array(N * 3 * NS), tmp = new Float64Array(NS);
  for (let i = 0; i < N; i++) for (let k = 0; k < 3; k++) {
    expectedCoverage(pops[k], A[k][i], Texp, lut, tmp);
    for (let q = 0; q < NS; q++) Sarr[(i * 3 + k) * NS + q] = tmp[q];
  }
  const dv = createDevelop({ W: N, H: 1, S: Sarr, pxUm: 1000, film, cell: 1, diffusion: false, chem });
  while (dv.t < dv.P.timeS - 1e-6) dv.step(Math.min(dt, dv.P.timeS - dv.t));
  const out = dv.render({}), theta = dv.fields().theta, P = dv.P;
  const T = P.tempC + 273.15, T0 = 37.8 + 273.15, fogScale = Math.exp(-P.EaFogExtra / 8.314 * (1 / T - 1 / T0));
  const taus = [P.tau[0], P.tau[1], P.tau[2], P.tau[3] / fogScale];
  const dye = [[], [], []], sigma = [[], [], []], p = [0, 0, 0];
  const perSub = (x) => (Array.isArray(x) ? x : [x, x, x]), dyeY = film.dyeYield.map(perSub), dyeCap = film.dyeCap.map(perSub);
  for (let k = 0; k < 3; k++) for (let i = 0; i < N; i++) {
    const f = taus.map((tau) => devFrac(theta[i * 3 + k], tau, P.growth));
    const ag = new Float64Array(NSUB), va = new Float64Array(NSUB);
    for (const pop of pops[k]) for (const b of pop.bins) {
      lutLookup(lut, b.eta * b.area * A[k][i], Texp, p);
      const p3 = Math.max(0, 1 - p[0] - p[1] - p[2]);
      // reversal films: the dye comes from what the first developer leaves, 1 − f of each grain
      const g = film.reversal ? f.map((v) => 1 - v) : f;
      const m1 = p[0] * g[0] + p[1] * g[1] + p[2] * g[2] + p3 * g[3];
      const m2 = p[0] * g[0] * g[0] + p[1] * g[1] * g[1] + p[2] * g[2] * g[2] + p3 * g[3] * g[3];
      const c = b.area * pop.thick;                 // silver per grain
      ag[pop.rank] += b.num * c * m1;
      va[pop.rank] += b.num * c * c * m2 / apertureUm2;
    }
    let v = 0;
    for (let r = 0; r < NSUB; r++) { const sl = dyeY[k][r] * Math.exp(-dyeY[k][r] * ag[r] / dyeCap[k][r]); v += sl * sl * va[r]; }
    dye[k].push(out.dye[i * 3 + k]);
    sigma[k].push(Math.sqrt(v));
  }
  return { dye, sigma };
}

// ---- Granularity targets.
// Kodak's consumer data sheets give only a Print Grain Index (E-7022: 44, E-7023: 46, E-7024: 48, all
// for a 4 × 6 inch print from 35 mm), which says how the films rank but not how the grain is split
// between the records or how it changes with density. Those come from the one modern Kodak colour
// negative with published rms granularity curves for each record: VISION3 500T (H-1-5219, 48 µm
// aperture), digitised from the data sheet's vector graphics as σ_D against density above D-min.
export const V3_500T = {
  netD: [[0.02, 0.15, 0.37, 0.59, 0.81, 1.05, 1.27, 1.47, 1.64], [0.04, 0.19, 0.45, 0.73, 0.98, 1.21, 1.49, 1.74], [0.05, 0.20, 0.45, 0.70, 0.94, 1.19, 1.44, 1.67, 1.87]],
  sigma: [[0.0072, 0.0103, 0.0080, 0.0067, 0.0060, 0.0064, 0.0059, 0.0057, 0.0053], [0.0100, 0.0137, 0.0099, 0.0086, 0.0071, 0.0078, 0.0082, 0.0076], [0.0294, 0.0308, 0.0258, 0.0199, 0.0190, 0.0198, 0.0197, 0.0169, 0.0138]],
};
// The other VISION3 stocks, digitised the same way from their brochures (H-1-5203, H-1-5213) and read
// at the same densities. The 200T brochure leaves out the red record's curve: it is 500T's red, scaled
// by 200T's green against 500T's green.
export const V3_50D = { netD: V3_500T.netD, sigma: [[0.0035, 0.0064, 0.0048, 0.0047, 0.0047, 0.0045, 0.0039, 0.0034, 0.0029], [0.0045, 0.0063, 0.005, 0.0046, 0.0044, 0.0046, 0.0048, 0.0044], [0.0097, 0.0113, 0.0101, 0.0096, 0.0085, 0.0086, 0.0082, 0.007, 0.0058]] };
export const V3_200T = { netD: V3_500T.netD, sigma: [[0.0042, 0.0075, 0.0062, 0.0059, 0.0048, 0.0059, 0.0051, 0.0046, 0.004], [0.0068, 0.0098, 0.0078, 0.0069, 0.0064, 0.0068, 0.0065, 0.0058], [0.0176, 0.0224, 0.0163, 0.0147, 0.0153, 0.016, 0.0159, 0.0146, 0.0133]] };
// Print Grain Index → granularity relative to VISION3 500T. The index rises 20 units when the
// enlargement doubles (E-7022: 44 at 4.4×, 64 at 8.8×), and print granularity goes as the
// enlargement, so 20 units is a factor of two. VISION3 500T has no index of its own: PORTRA 400
// (same grain technology) is 37 and PORTRA 800 is 46, which puts a 500-speed film near 40.
export const PGI_V3 = 40;
export const pgiFactor = (pgi) => Math.pow(2, (pgi - PGI_V3) / 20);
export function targetSigma(k, netD, pgi, table = V3_500T) {
  const x = table.netD[k], y = table.sigma[k];
  let v;
  if (netD <= x[0]) v = y[0]; else if (netD >= x[x.length - 1]) v = y[y.length - 1];
  else { let i = 1; while (x[i] < netD) i++; const t = (netD - x[i - 1]) / (x[i] - x[i - 1]); v = y[i - 1] * Math.pow(y[i] / y[i - 1], t); }
  return table === V3_500T ? v * pgiFactor(pgi) : v;
}

// node tools/granularity.mjs check: the formula against patches developed grain by grain
if (process.argv[1] && process.argv[1].endsWith('granularity.mjs') && process.argv[2] === 'check') {
  const fs = await import('fs');
  const root = new URL('..', import.meta.url).pathname, read = (f) => JSON.parse(fs.readFileSync(root + f));
  const lut = Float32Array.from(read('data/lut.json').data), filters = read('data/filters.json');
  for (const key of Object.keys(filters.stocks)) {
    const film = read(`data/calib_${key}.json`), g = filters.stocks[key].grain;
    const A = film.midA.map((m) => g.logE.map((le) => m * Math.pow(10, le)));
    const w = wedge(film, { lut, A, Texp: 1 / 125, apertureUm2: filters.pxRefUm ** 2 });
    console.log(key);
    for (let i = 1; i < g.logE.length; i += 2) console.log(String(g.logE[i]).padStart(5), ' formula', w.sigma.map((s) => s[i].toFixed(4)).join(' '), ' grain by grain', g.sigmaD[i].map((v) => v.toFixed(4)).join(' '));
  }
}
