// Spectral basics: wavelength grid, CIE 1931 observer, Planck, daylight atmosphere,
// smooth reflectance spectra, colour conversion, and film/paper data loading.
// Everything is in SI-ish units with wavelength in nanometres.

export const H_PLANCK = 6.62607015e-34;
export const C_LIGHT = 2.99792458e8;
export const K_BOLTZ = 1.380649e-23;

// Shared wavelength grid (matches the datasheet profiles): 380..780 nm, 5 nm.
export const L0 = 380, L1 = 780, DL = 5;
export const NL = (L1 - L0) / DL + 1;
export const LAMBDA = Float64Array.from({ length: NL }, (_, i) => L0 + i * DL);

// Range the path tracer samples (film is blind beyond it).
export const TR0 = 380, TR1 = 740;

// ---- CIE 1931 2° colour matching functions (Wyman, Sloan & Shirley 2013 multi-lobe fit)
function g(x, mu, s1, s2) { const t = (x - mu) / (x < mu ? s1 : s2); return Math.exp(-0.5 * t * t); }
export function xbar(l) { return 1.056 * g(l, 599.8, 37.9, 31.0) + 0.362 * g(l, 442.0, 16.0, 26.7) - 0.065 * g(l, 501.1, 20.4, 26.2); }
export function ybar(l) { return 0.821 * g(l, 568.8, 46.9, 40.5) + 0.286 * g(l, 530.9, 16.3, 31.1); }
export function zbar(l) { return 1.217 * g(l, 437.0, 11.8, 36.0) + 0.681 * g(l, 459.0, 26.0, 13.8); }

// ---- Planck spectral radiance, W / (m^2 sr nm)
export function planck(lnm, T) {
  const l = lnm * 1e-9;
  const a = 2 * H_PLANCK * C_LIGHT * C_LIGHT / Math.pow(l, 5);
  const b = Math.exp(H_PLANCK * C_LIGHT / (l * K_BOLTZ * T)) - 1;
  return a / b * 1e-9;
}

// ---- Daylight from first principles: the Sun as a 5778 K black body, attenuated by a
// Rayleigh + aerosol atmosphere. Returns per-nm spectra on LAMBDA.
// elevDeg: solar elevation; turbidity scales aerosol depth; overcast blends to cloud light.
export function daylight(elevDeg, { turbidity = 1, overcast = 0 } = {}) {
  const h = Math.max(elevDeg, 0.5) * Math.PI / 180;
  const omegaFactor = Math.pow(6.957e8 / 1.496e11, 2); // (R_sun / AU)^2
  const m = 1 / (Math.sin(h) + 0.50572 * Math.pow(Math.max(elevDeg, 0.5) + 6.07995, -1.6364)); // Kasten-Young air mass
  const sun = new Float64Array(NL), sky = new Float64Array(NL);
  for (let i = 0; i < NL; i++) {
    const l = LAMBDA[i], lu = l / 1000;
    const Etoa = Math.PI * planck(l, 5778) * omegaFactor; // W/m^2/nm, normal incidence
    const tR = 0.0088 * Math.pow(lu, -4.05);
    const tA = 0.09 * turbidity * Math.pow(lu / 0.55, -1.3);
    const direct = Etoa * Math.exp(-m * (tR + tA));
    // diffuse sky reaching a horizontal surface: half of what is scattered goes down,
    // aerosol scatter is forward-peaked (0.8 down)
    const scat = 0.5 * (1 - Math.exp(-m * tR)) + 0.8 * (1 - Math.exp(-m * tA)) * 0.9;
    const skyH = Etoa * Math.sin(h) * scat * Math.exp(-0.5 * m * (tR + tA) * 0.3);
    // overcast: cloud deck diffuses the direct beam into a near-neutral sky, losing ~75%
    sun[i] = direct * (1 - overcast);
    const cloud = (direct * Math.sin(h) + skyH) * 0.28;
    sky[i] = (skyH * (1 - overcast) + cloud * overcast) / Math.PI; // radiance of a uniform sky with same irradiance
  }
  return { sun, sky, airmass: m };
}

export function integrate(f) { // f sampled on LAMBDA -> integral d(lambda) in nm
  let s = 0; for (let i = 0; i < NL; i++) s += f[i] * ((i === 0 || i === NL - 1) ? 0.5 : 1); return s * DL;
}
export function illuminance(spectralIrr) { // W/m^2/nm -> lux
  let s = 0; for (let i = 0; i < NL; i++) s += spectralIrr[i] * ybar(LAMBDA[i]); return 683 * s * DL;
}

// ---- Smooth reflectance spectra (Jakob & Hanika style sigmoid polynomial)
export function sigmoidSpec(c, l) {
  const x = (l - 555) / 150;
  const z = c[0] * x * x + c[1] * x + c[2];
  return 0.5 + z / (2 * Math.sqrt(1 + z * z));
}

const M_XYZ2SRGB = [3.2404542, -1.5371385, -0.4985314, -0.9692660, 1.8760108, 0.0415560, 0.0556434, -0.2040259, 1.0572252];
const M_SRGB2XYZ = [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.0721750, 0.0193339, 0.1191920, 0.9503041];
export function mul3(M, v) { return [M[0] * v[0] + M[1] * v[1] + M[2] * v[2], M[3] * v[0] + M[4] * v[1] + M[5] * v[2], M[6] * v[0] + M[7] * v[1] + M[8] * v[2]]; }
export function xyzToLinSRGB(xyz) { return mul3(M_XYZ2SRGB, xyz); }
export function linSRGBtoXYZ(rgb) { return mul3(M_SRGB2XYZ, rgb); }
export function srgbEncode(x) { x = Math.min(1, Math.max(0, x)); return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055; }
export function srgbDecode(x) { return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }
// Bradford D50 -> D65
const M_D50_D65 = [0.9555766, -0.0230393, 0.0631636, -0.0282895, 1.0099416, 0.0210077, 0.0122982, -0.0204830, 1.3299098];
export function d50toD65(xyz) { return mul3(M_D50_D65, xyz); }

function lab(xyz, wp) {
  const f = (t) => t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116;
  const fx = f(xyz[0] / wp[0]), fy = f(xyz[1] / wp[1]), fz = f(xyz[2] / wp[2]);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

// reflectance spectrum -> XYZ under an illuminant spectrum (normalised so white Y=1)
export function reflXYZ(reflFn, illum) {
  let X = 0, Y = 0, Z = 0, N = 0;
  for (let i = 0; i < NL; i++) {
    const l = LAMBDA[i], e = illum[i], r = reflFn(l);
    X += e * r * xbar(l); Y += e * r * ybar(l); Z += e * r * zbar(l); N += e * ybar(l);
  }
  return [X / N, Y / N, Z / N];
}

let _d65 = null;
export function D65approx() { // CIE D65 is close to a 6504 K black body for our purpose of fitting
  if (!_d65) { _d65 = new Float64Array(NL); for (let i = 0; i < NL; i++) _d65[i] = planck(LAMBDA[i], 6504); }
  return _d65;
}

// Fit a smooth spectrum whose colour under D65 matches a linear-sRGB target.
export function fitSigmoid(linRGB) {
  const ill = D65approx();
  const wp = reflXYZ(() => 1, ill);
  const target = lab(linSRGBtoXYZ(linRGB), [0.95047, 1, 1.08883]);
  const Y = Math.max(1e-4, Math.min(0.999, linSRGBtoXYZ(linRGB)[1]));
  let c = [0, 0, (2 * Y - 1) / Math.sqrt(1 - (2 * Y - 1) ** 2)];
  const res = (cc) => { const L = lab(reflXYZ((l) => sigmoidSpec(cc, l), ill), wp); return [L[0] - target[0], L[1] - target[1], L[2] - target[2]]; };
  for (let it = 0; it < 60; it++) {
    const r = res(c); const err = Math.hypot(...r); if (err < 0.05) break;
    const J = [];
    for (let j = 0; j < 3; j++) { const d = c.slice(); d[j] += 1e-4; const rj = res(d); J.push(rj.map((v, k) => (v - r[k]) / 1e-4)); }
    // solve (J^T J + mu I) dx = -J^T r
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
    for (let a = 0; a < 3; a++) { for (let q = 0; q < 3; q++) { let s = 0; for (let k = 0; k < 3; k++) s += J[a][k] * J[q][k]; A[a][q] = s + (a === q ? 1e-3 : 0); } let s = 0; for (let k = 0; k < 3; k++) s += J[a][k] * r[k]; b[a] = -s; }
    const dx = solve3(A, b);
    for (let j = 0; j < 3; j++) c[j] += Math.max(-5, Math.min(5, dx[j]));
  }
  return c;
}
export function solve3(A, b) {
  const m = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < 3; i++) {
    let p = i; for (let k = i + 1; k < 3; k++) if (Math.abs(m[k][i]) > Math.abs(m[p][i])) p = k;
    [m[i], m[p]] = [m[p], m[i]];
    const d = m[i][i] || 1e-12;
    for (let k = 0; k < 3; k++) if (k !== i) { const f = m[k][i] / d; for (let q = i; q < 4; q++) m[k][q] -= f * m[i][q]; }
  }
  return [m[0][3] / (m[0][0] || 1e-12), m[1][3] / (m[1][1] || 1e-12), m[2][3] / (m[2][2] || 1e-12)];
}

// ---- Film / paper profiles
function clean(arr2, cols) { // replace nulls by nearest valid value (edges) or 0
  const n = arr2.length, out = [];
  for (let c = 0; c < cols; c++) {
    const col = arr2.map((r) => (Array.isArray(r) ? r[c] : r));
    const first = col.findIndex((v) => v !== null), last = n - 1 - [...col].reverse().findIndex((v) => v !== null);
    out.push(Float64Array.from(col, (v, i) => (v !== null ? v : first < 0 ? 0 : i < first ? col[first] : i > last ? col[last] : 0)));
  }
  return out;
}
export function prepareProfile(p) {
  const sensE = clean(p.log_sensitivity, 3).map((col) => Float64Array.from(col, (v) => Math.pow(10, v)));
  // photon-basis sensitivity: an absorbed photon is what counts, so s_p ∝ S_energy * (hc/λ)… normalised to peak 1
  const sensP = sensE.map((col) => { const a = Float64Array.from(col, (v, i) => v * 550 / LAMBDA[i]); const mx = Math.max(...a); return a.map((v) => v / mx); });
  const dye = clean(p.channel_density, 3);
  const base = clean([p.base_density].flat().map((v) => [v]), 1)[0];
  const le = Float64Array.from(p.log_exposure);
  const curves = clean(p.density_curves, 3);
  return { name: p.name, stock: p.stock, sensE, sensP, dye, base, logE: le, curves, model: p.density_curves_model || null, raw: p };
}
export function interpCurve(xs, ys, x) {
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  let lo = 0, hi = xs.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] > x) hi = m; else lo = m; }
  const t = (x - xs[lo]) / (xs[hi] - xs[lo]);
  return ys[lo] * (1 - t) + ys[hi] * t;
}

// Photon fluence (photons / µm^2 / nm) of a film-plane exposure H (lux·s) with spectral shape spd.
export function photonFluenceForExposure(spd, Hlux) {
  const lux = illuminance(spd); // per unit spd scale
  const k = Hlux / lux;         // J/m^2/nm = k*spd
  return Float64Array.from(spd, (v, i) => k * v * (LAMBDA[i] * 1e-9) / (H_PLANCK * C_LIGHT) * 1e-12);
}
// "absorbable" fluence per layer: ∫ Φ(λ) s_p,k(λ) dλ
export function layerFluence(phi, prof) {
  return [0, 1, 2].map((k) => { let s = 0; for (let i = 0; i < NL; i++) s += phi[i] * prof.sensP[k][i]; return s * DL; });
}
// Exposure equation (ISO 2720 meter K=12.5, lens/flare q=0.65) => film-plane H of a metered mid-grey
export function midgrayH(iso) { return 0.65 * 12.5 / iso; }
