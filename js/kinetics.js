// Latent-image formation inside a single silver halide grain (Gurney–Mott nucleation and
// growth, simulated event by event in the spirit of Hailstone's Monte Carlo studies).
//
// Each absorbed photon makes an electron–hole pair. The hole is usually removed by a
// sensitiser or the gelatin; otherwise it recombines with the electron. A surviving
// electron is trapped and an interstitial Ag+ follows it: one silver atom. A lone atom is
// unstable and re-ionises after ~tau1 seconds unless a second electron reaches it first.
// Two atoms are a stable sub-latent speck; specks grow by capturing more electrons. A grain
// whose largest speck reaches nc atoms catalyses development (a latent image).
// Electrons that arrive while the previous ionic step is still in progress (photons closer
// together than tauIon) recombine more and scatter onto new sites (dispersity).
// Low-intensity reciprocity failure (atoms decay before partners arrive) and high-intensity
// reciprocity failure (dispersity) both emerge from this; neither is put in by hand.

export const DEFAULT_KIN = {
  holeTrap: 0.62,   // probability a hole is removed by a sensitiser/gelatin
  recomb: 0.55,     // probability a free hole recombines with the electron
  tau1: 0.35,       // lifetime of a lone Ag atom (s)
  tauIon: 2e-7,     // ionic step time (s)
  joinStable: 0.9,  // electron goes to the largest stable speck
  joinAtom: 0.8,    // electron finds a lone atom (making a pair)
  dispersity: 0.75, // concurrent electrons nucleating elsewhere
  nc: 4,            // atoms needed for a developable speck
};

// tiny fast PRNG (mulberry32)
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function poisson(mu, rand) {
  if (mu < 30) { const L = Math.exp(-mu); let k = 0, p = 1; do { k++; p *= rand(); } while (p > L); return k - 1; }
  const n = Math.round(mu + Math.sqrt(mu) * gauss(rand)); return n < 0 ? 0 : n;
}
export function gauss(rand) { let u = 0; while (u === 0) u = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); }

// Simulate one grain receiving n photons spread over an exposure of T seconds.
// Returns the size of the largest speck (capped at nc).
const times = new Float64Array(4096);
export function simulateGrain(n, T, P, rand) {
  if (n === 0) return 0;
  const nn = Math.min(n, 4096);
  for (let i = 0; i < nn; i++) times[i] = rand() * T;
  const t = times.subarray(0, nn).sort();
  let maxStable = 0;           // largest stable speck size (>=2), 0 if none
  let nStable = 0;
  const atoms = [];            // decay times of lone atoms
  let lastE = -1;              // arrival of last electron
  for (let i = 0; i < nn; i++) {
    const ti = t[i];
    // lone atoms that re-ionised before now
    for (let j = atoms.length - 1; j >= 0; j--) if (atoms[j] < ti) atoms.splice(j, 1);
    // hole fate
    const concurrent = lastE >= 0 && (ti - lastE) < P.tauIon;
    const holeFree = rand() > P.holeTrap;
    if (holeFree && rand() < (concurrent ? Math.min(1, P.recomb * 1.6) : P.recomb)) continue; // recombined
    lastE = ti;
    if (concurrent && rand() < P.dispersity) { atoms.push(ti - P.tau1 * Math.log(rand() + 1e-12)); continue; }
    if (nStable > 0 && rand() < P.joinStable) { maxStable++; if (maxStable >= P.nc) return P.nc; continue; }
    if (atoms.length > 0 && rand() < P.joinAtom) { atoms.pop(); nStable++; if (maxStable < 2) maxStable = 2; if (maxStable >= P.nc) return P.nc; continue; }
    atoms.push(ti - P.tau1 * Math.log(rand() + 1e-12));
  }
  return maxStable > 0 ? maxStable : (atoms.length ? 1 : 0);
}

// LUT over mean absorbed photons per grain (mu) and exposure time T:
// probabilities that the largest speck is >= nc, == nc-1, == nc-2.
export const LUT_MU = { lo: Math.log10(0.05), hi: Math.log10(3000), n: 56 };
export const LUT_T = { lo: -6, hi: 2, n: 25 };
export function buildLUT(P = DEFAULT_KIN, trials = 1200, seed = 7, onProgress) {
  const rand = rng(seed);
  const out = new Float32Array(LUT_MU.n * LUT_T.n * 3);
  for (let it = 0; it < LUT_T.n; it++) {
    const T = Math.pow(10, LUT_T.lo + (LUT_T.hi - LUT_T.lo) * it / (LUT_T.n - 1));
    let saturated = false;
    for (let im = 0; im < LUT_MU.n; im++) {
      const mu = Math.pow(10, LUT_MU.lo + (LUT_MU.hi - LUT_MU.lo) * im / (LUT_MU.n - 1));
      const o = (it * LUT_MU.n + im) * 3;
      if (saturated) { out[o] = 1; continue; }
      let c4 = 0, c3 = 0, c2 = 0;
      for (let k = 0; k < trials; k++) {
        const m = simulateGrain(poisson(mu, rand), T, P, rand);
        if (m >= P.nc) c4++; else if (m === P.nc - 1) c3++; else if (m === P.nc - 2) c2++;
      }
      out[o] = c4 / trials; out[o + 1] = c3 / trials; out[o + 2] = c2 / trials;
      if (c4 === trials && mu > 50) saturated = true;
    }
    if (onProgress) onProgress((it + 1) / LUT_T.n);
  }
  return out;
}

// Bilinear lookup. Returns [p_latent, p_sub1, p_sub2]
export function lutLookup(lut, mu, T, out) {
  const x = (Math.log10(Math.max(mu, 1e-9)) - LUT_MU.lo) / (LUT_MU.hi - LUT_MU.lo) * (LUT_MU.n - 1);
  const y = (Math.log10(T) - LUT_T.lo) / (LUT_T.hi - LUT_T.lo) * (LUT_T.n - 1);
  if (x < 0) { out[0] = out[1] = out[2] = 0; // below the table: scale the smallest entry down (p ~ mu^k)
    const s = Math.pow(10, x * (LUT_MU.hi - LUT_MU.lo) / (LUT_MU.n - 1));
    const yi = Math.max(0, Math.min(LUT_T.n - 1, Math.round(y)));
    const o = yi * LUT_MU.n * 3; out[0] = lut[o] * s * s * s; out[1] = lut[o + 1] * s * s; out[2] = lut[o + 2] * s; return out; }
  const xc = Math.min(x, LUT_MU.n - 1.0001), yc = Math.max(0, Math.min(y, LUT_T.n - 1.0001));
  const x0 = Math.floor(xc), y0 = Math.floor(yc), fx = xc - x0, fy = yc - y0;
  for (let c = 0; c < 3; c++) {
    const a = lut[(y0 * LUT_MU.n + x0) * 3 + c], b = lut[(y0 * LUT_MU.n + x0 + 1) * 3 + c];
    const d = lut[((y0 + 1) * LUT_MU.n + x0) * 3 + c], e = lut[((y0 + 1) * LUT_MU.n + x0 + 1) * 3 + c];
    out[c] = (a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy;
  }
  return out;
}

// Mean photons needed for a 50% chance of a latent image, as a function of exposure time:
// the grain-level reciprocity curve.
export function reciprocityCurve(lut) {
  const res = [], tmp = [0, 0, 0];
  for (let it = 0; it < LUT_T.n; it++) {
    const T = Math.pow(10, LUT_T.lo + (LUT_T.hi - LUT_T.lo) * it / (LUT_T.n - 1));
    let lo = 0.01, hi = 5000;
    for (let k = 0; k < 40; k++) { const m = Math.sqrt(lo * hi); lutLookup(lut, m, T, tmp); if (tmp[0] < 0.5) lo = m; else hi = m; }
    res.push([T, Math.sqrt(lo * hi)]);
  }
  return res;
}
