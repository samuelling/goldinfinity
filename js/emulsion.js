// The emulsion: three colour records (R, G, B order, as in the datasheets), each with a fast,
// a medium and a slow sub-layer of silver halide grains with a log-normal size spread.
// exposeEmulsion() turns the per-layer photon fluence field into grain populations:
// for every pixel and record, the grain area (µm² per µm² of film) whose largest silver
// speck is a full latent image, one atom short, two atoms short, or unexposed.
// Counts are drawn per pixel, so shot noise of photons and the finite number of grains
// produce the grain of the negative.

import { lutLookup, rng, gauss } from './kinetics.js';

// Gauss–Hermite nodes (probabilists') for a 5-bin log-normal size distribution
const GH_X = [-2.856970, -1.355626, 0, 1.355626, 2.856970];
const GH_W = [0.011257, 0.222076, 0.533333, 0.222076, 0.011257];
export const NCAT = 4; // latent, one short, two short, unexposed/other

export function populations(film) {
  // film.pops[k][j] = { area, sigma, eta, coverage }
  return film.pops.map((layer) => layer.map((p) => {
    const meanA = p.area * Math.exp(0.5 * p.sigma * p.sigma);
    const numPerUm2 = p.coverage / meanA;
    const bins = GH_X.map((x, i) => ({ area: p.area * Math.exp(p.sigma * x), num: numPerUm2 * GH_W[i] }));
    return { ...p, bins, numPerUm2 };
  }));
}

// Expected category coverages for a uniform exposure (no noise): used by calibration and charts.
export function expectedCoverage(pops, A, T, lut, out = new Float64Array(NCAT)) {
  out.fill(0); const p = [0, 0, 0];
  for (const pop of pops) for (const b of pop.bins) {
    lutLookup(lut, pop.eta * b.area * A, T, p);
    const cov = b.num * b.area * (pop.yf ?? 1);
    out[0] += cov * p[0]; out[1] += cov * p[1]; out[2] += cov * p[2]; out[3] += cov * Math.max(0, 1 - p[0] - p[1] - p[2]);
  }
  return out;
}

// binomial draw (normal approximation for large n, exact-ish otherwise)
function binom(n, p, rand) {
  if (p <= 0 || n <= 0) return 0; if (p >= 1) return n;
  // near-certain events are counted by their misses: the rare-event branch below would
  // return about 745 (where exp(-n·p) underflows) however many grains there are
  if (p > 0.5) return n - binom(n, 1 - p, rand);
  const m = n * p;
  if (m > 12 && n * (1 - p) > 12) { const v = Math.round(m + Math.sqrt(m * (1 - p)) * gauss(rand)); return v < 0 ? 0 : v > n ? n : v; }
  if (n < 40) { let k = 0; for (let i = 0; i < n; i++) if (rand() < p) k++; return k; }
  // Poisson approximation for rare events
  const L = Math.exp(-m); let k = 0, q = 1; do { k++; q *= rand(); } while (q > L); return Math.min(n, k - 1);
}

// A: [Float32Array W*H] x 3 layers, photons per µm² (peak-equivalent, absorbable by that record)
// returns S: Float32Array W*H*3*NCAT  (layer-major within pixel)
export function exposeEmulsion({ A, W, H, pxUm, T, film, lut, seed = 1, onProgress }) {
  const pops = populations(film);
  const rand = rng(seed);
  const S = new Float32Array(W * H * 3 * NCAT);
  const pxArea = pxUm * pxUm;
  const p = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const Ak = A[k];
    for (const pop of pops[k]) for (const b of pop.bins) {
      const nMean = b.num * pxArea; // grains of this bin per pixel
      // dye-forming equivalent per grain: fast layers are coupler-starved by design (small,
      // diffuse dye clouds per grain keep granularity down), slow layers coupler-rich
      const covPerGrain = b.area * (pop.yf ?? 1) / pxArea;
      const fac = pop.eta * b.area;
      for (let i = 0; i < W * H; i++) {
        // grain count per pixel fluctuates (random packing)
        const n = Math.floor(nMean + rand()); // grains are packed: count per pixel is nearly fixed
        lutLookup(lut, fac * Ak[i], T, p);
        const n0 = binom(n, p[0], rand);
        const r1 = n - n0; const n1 = binom(r1, p[1] / Math.max(1e-9, 1 - p[0]), rand);
        const r2 = r1 - n1; const n2 = binom(r2, p[2] / Math.max(1e-9, 1 - p[0] - p[1]), rand);
        const o = (i * 3 + k) * NCAT;
        S[o] += n0 * covPerGrain; S[o + 1] += n1 * covPerGrain; S[o + 2] += n2 * covPerGrain; S[o + 3] += (r2 - n2) * covPerGrain;
      }
    }
    if (onProgress) onProgress((k + 1) / 3);
  }
  return S;
}

// ---- Light spreading inside the film before it is absorbed.
// Irradiation: scatter off grains blurs each record (deeper layers more).
// Halation: light that crosses the emulsion reflects off the back of the base and returns
// as a halo of radius ~2x base thickness; mostly red, since blue and green are absorbed
// (and the yellow filter layer stops blue) before reaching the base.
function blurBox(src, W, H, r, tmp) {
  if (r < 1) return src;
  const out = tmp || new Float32Array(W * H), w = 2 * r + 1;
  for (let y = 0; y < H; y++) { let s = 0; const row = y * W;
    for (let x = -r; x <= r; x++) s += src[row + Math.min(W - 1, Math.max(0, x))];
    for (let x = 0; x < W; x++) { out[row + x] = s / w; s += src[row + Math.min(W - 1, x + r + 1)] - src[row + Math.max(0, x - r)]; } }
  const out2 = new Float32Array(W * H);
  for (let x = 0; x < W; x++) { let s = 0;
    for (let y = -r; y <= r; y++) s += out[Math.min(H - 1, Math.max(0, y)) * W + x];
    for (let y = 0; y < H; y++) { out2[y * W + x] = s / w; s += out[Math.min(H - 1, y + r + 1) * W + x] - out[Math.max(0, y - r) * W + x]; } }
  return out2;
}
export function gaussBlur(src, W, H, sigmaPx) {
  if (sigmaPx < 0.35) return Float32Array.from(src);
  const r = Math.max(1, Math.round(Math.sqrt(12 * sigmaPx * sigmaPx / 3 + 1) / 2 - 0.5));
  let a = blurBox(src, W, H, r); a = blurBox(a, W, H, r); a = blurBox(a, W, H, r); return a;
}
export function lightSpread(A, W, H, pxUm, opt) {
  const { halation = [0.045, 0.012, 0.003], baseUm = 125, irradiationUm = [9, 6, 3.5] } = opt || {};
  const ringSigma = 2 * baseUm / pxUm; // halo scale in pixels
  return A.map((a, k) => {
    const sharp = gaussBlur(a, W, H, irradiationUm[k] / pxUm);
    if (!halation[k]) return sharp;
    const halo1 = gaussBlur(a, W, H, ringSigma * 0.7), halo2 = gaussBlur(a, W, H, ringSigma * 1.6);
    const out = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) out[i] = sharp[i] + halation[k] * (0.6 * halo1[i] + 0.4 * halo2[i]);
    return out;
  });
}
