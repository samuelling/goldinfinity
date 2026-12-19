// From dyes to pictures: the processed negative on a light table, and an optical print
// on colour paper. Both are done spectrally: the negative's spectral density is the sum of
// its three dye spectra (plus base, mask and any retained silver); an enlarger lamp shines
// through dichroic filters and the negative onto paper with its own three sensitivities;
// the paper's dyes are then viewed by reflection under D50 light.

import * as S from './spectra.js';

const NB = 69; // 380..720 nm every 5 nm
const lamIdx = Array.from({ length: NB }, (_, i) => i); // same grid as profiles (380 + 5i)

export function prepPrintModel(filmProf, paperProf) {
  const lam = lamIdx.map((i) => S.LAMBDA[i]);
  const d50 = lam.map((l) => S.planck(l, 5003));
  const cmf = lam.map((l) => [S.xbar(l), S.ybar(l), S.zbar(l)]);
  let n50 = 0; for (let i = 0; i < NB; i++) n50 += d50[i] * cmf[i][1];
  // a black-and-white print has no dyes to balance its grey with: the eye takes the paper's white under this light
  // as white (von Kries, in XYZ), so a neutral silver image looks neutral
  const mono = !!(paperProf.raw && paperProf.raw.mono);
  let Xw = 0, Zw = 0; for (let i = 0; i < NB; i++) { Xw += d50[i] * cmf[i][0]; Zw += d50[i] * cmf[i][2]; }
  const adapt = mono ? [0.9642 / (Xw / n50), 1, 0.8249 / (Zw / n50)] : [1, 1, 1];
  // enlarger: 3200 K halogen lamp behind a heat-absorbing (KG3-like) filter
  const lamp = lam.map((l) => S.planck(l, 3200) * (l > 690 ? Math.exp(-(l - 690) / 18) : 1));
  return {
    lam, d50, cmf, n50, lamp,
    negDye: [0, 1, 2].map((k) => lamIdx.map((i) => filmProf.dye[k][i])),
    negBase: lamIdx.map((i) => filmProf.base[i]),
    papSens: [0, 1, 2].map((k) => lamIdx.map((i) => paperProf.sensE[k][i])),
    papDye: [0, 1, 2].map((k) => lamIdx.map((i) => paperProf.dye[k][i])),
    papBase: lamIdx.map((i) => paperProf.base[i]),
    papLogE: paperProf.logE, papCurves: paperProf.curves,
    // black-and-white paper (paper_vc.json): two silver emulsions in one coat, and a glossy surface that
    // reflects a little light before it reaches the silver, which is what caps a print's black
    mono, surface: (paperProf.raw && paperProf.raw.surface) || 0, adapt,
  };
}

// A slide (colour reversal film) is not printed: the film is the picture, seen by the light that comes through it. Its
// "print" here is the slide itself on a 5000 K light box (D50) in a dim room, where the eye takes the clearest film
// as white: what the light box gives through the slide's D-min (dminDye, its dye there; the base is added) is
// scaled to the display's white. The paper's slots hold the film's own dyes and base, and its "densities" are the
// slide's dye amounts themselves (renderPrint; the GPU lab's slide stock does the same with an identity curve).
// A slide is seen in a dim room, so the eye also adapts part of the way to the picture itself: midDye (the slide's dye
// for a mid-grey in daylight), if given, is taken a share `adapt` of the way to the light box's white (von Kries, in XYZ).
export function prepSlideModel(filmProf, dminDye = [0, 0, 0], midDye = null, adapt = 0.6) {
  const M = prepPrintModel(filmProf, { sensE: [0, 1, 2].map(() => S.LAMBDA.map(() => 0)), dye: filmProf.dye, base: filmProf.base, logE: [0, 1], curves: [[0, 1], [0, 1], [0, 1]], raw: {} });
  M.slide = true;
  if (midDye) {
    const T = new Float64Array(NB); for (let i = 0; i < NB; i++) T[i] = Math.pow(10, -(midDye[0] * M.papDye[0][i] + midDye[1] * M.papDye[1][i] + midDye[2] * M.papDye[2][i] + M.papBase[i]));
    const g = xyzFromSpectrum(M, T, M.d50, M.n50), w = xyzFromSpectrum(M, new Float64Array(NB).fill(1), M.d50, M.n50);
    M.adapt = [Math.pow((w[0] / w[1]) / (g[0] / g[1]), adapt), 1, Math.pow((w[2] / w[1]) / (g[2] / g[1]), adapt)];
  }
  let Y = 0;
  for (let i = 0; i < NB; i++) { const D = dminDye[0] * M.papDye[0][i] + dminDye[1] * M.papDye[1][i] + dminDye[2] * M.papDye[2][i] + M.papBase[i]; Y += M.d50[i] * Math.pow(10, -D) * M.cmf[i][1]; }
  M.slideGain = 0.98 * M.n50 / Y;
  return M;
}

// dichroic filter pack, CC units (density x 100) in the complementary band
export function filterDensity(lam, { y = 0, m = 0, c = 0 }) {
  const band = (l, a, b) => 1 / (1 + Math.exp(-(l - a) / 6)) * (1 - 1 / (1 + Math.exp(-(l - b) / 6)));
  return lam.map((l) => (y * band(l, 380, 500) + m * band(l, 495, 590) + c * band(l, 585, 720)) / 100);
}

// what a print reflects at each wavelength for a spectral density D of its image (colour papers: s = 0)
export function printReflectance(M, D, i) { return M.surface + (1 - M.surface) * Math.pow(10, -D); }
function xyzFromSpectrum(M, trans, illum, norm) {
  let X = 0, Y = 0, Z = 0;
  for (let i = 0; i < NB; i++) { const e = illum[i] * trans[i]; X += e * M.cmf[i][0]; Y += e * M.cmf[i][1]; Z += e * M.cmf[i][2]; }
  return [X / norm * M.adapt[0], Y / norm, Z / norm * M.adapt[2]];
}
function toSRGB8(xyz, out, o, gain = 1) {
  const rgb = S.xyzToLinSRGB(S.d50toD65(xyz));
  if (out instanceof Float32Array) { out[o] = S.srgbEncode(rgb[0] * gain); out[o + 1] = S.srgbEncode(rgb[1] * gain); out[o + 2] = S.srgbEncode(rgb[2] * gain); out[o + 3] = 1; return; }
  out[o] = Math.round(255 * S.srgbEncode(rgb[0] * gain)); out[o + 1] = Math.round(255 * S.srgbEncode(rgb[1] * gain)); out[o + 2] = Math.round(255 * S.srgbEncode(rgb[2] * gain)); out[o + 3] = 255;
}

// Spectral density of the negative at one pixel
export function negDensity(M, d, agD, out) {
  for (let i = 0; i < NB; i++) out[i] = d[0] * M.negDye[0][i] + d[1] * M.negDye[1][i] + d[2] * M.negDye[2][i] + M.negBase[i] + agD;
  return out;
}

// The negative on a D50 light table
// Neutral density of retained silver per unit of developed silver (film still in the developer, or bleach skipped)
export const SILVER_DENSITY = 0.3;
export function renderNegative(M, dye, ag, W, H, { bleach = true, silverDensity = SILVER_DENSITY } = {}) {
  const img = new Uint8ClampedArray(W * H * 4), D = new Float64Array(NB), T = new Float64Array(NB), dd = [0, 0, 0];
  for (let p = 0; p < W * H; p++) {
    dd[0] = dye[p * 3]; dd[1] = dye[p * 3 + 1]; dd[2] = dye[p * 3 + 2];
    const agD = bleach ? 0 : silverDensity * (ag[p * 3] + ag[p * 3 + 1] + ag[p * 3 + 2]);
    negDensity(M, dd, agD, D);
    for (let i = 0; i < NB; i++) T[i] = Math.pow(10, -D[i]);
    toSRGB8(xyzFromSpectrum(M, T, M.d50, M.n50), img, p * 4, 1.0);
  }
  return img;
}

// Paper exposure (relative) for each layer through a given negative density spectrum
function paperExposure(M, D, filt, out) {
  out[0] = out[1] = out[2] = 0;
  for (let i = 0; i < NB; i++) { const e = M.lamp[i] * Math.pow(10, -(D[i] + filt[i])); out[0] += e * M.papSens[0][i]; out[1] += e * M.papSens[1][i]; out[2] += e * M.papSens[2][i]; }
  return out;
}
function paperXYZ(M, pd) {
  const T = new Float64Array(NB);
  for (let i = 0; i < NB; i++) T[i] = printReflectance(M, pd[0] * M.papDye[0][i] + pd[1] * M.papDye[1][i] + pd[2] * M.papDye[2][i] + M.papBase[i]);
  return xyzFromSpectrum(M, T, M.d50, M.n50);
}
function labOf(xyz) { const wp = [0.9642, 1, 0.8249]; const f = (t) => t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116; const fx = f(xyz[0] / wp[0]), fy = f(xyz[1] / wp[1]), fz = f(xyz[2] / wp[2]); return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]; }
function invCurve(xs, ys, d) { // monotone density curve -> logE
  for (let i = 1; i < xs.length; i++) if (ys[i] >= d) { const t = (d - ys[i - 1]) / Math.max(1e-9, ys[i] - ys[i - 1]); return xs[i - 1] + t * (xs[i] - xs[i - 1]); }
  return xs[xs.length - 1];
}

// Paper dye amounts that give a neutral mid-grey (L* ≈ 50, a* = b* = 0) under D50 (one answer per paper)
export function neutralPaperDensities(M) {
  if (M._neutral) return M._neutral;
  let d = [0.7, 0.7, 0.7];
  const res = (dd) => { const L = labOf(paperXYZ(M, dd)); return [L[0] - 50, L[1], L[2]]; };
  for (let it = 0; it < 40; it++) {
    const r = res(d); if (Math.hypot(...r) < 0.05) break;
    const J = [0, 1, 2].map((j) => { const q = d.slice(); q[j] += 1e-3; const rq = res(q); return rq.map((v, k) => (v - r[k]) / 1e-3); });
    const A = [0, 1, 2].map((a) => [0, 1, 2].map((b) => J[b][a])); // A[row=k][col=j] = dr_k/dd_j
    const dx = S.solve3(A, r.map((v) => -v));
    d = d.map((v, j) => Math.max(0.05, v + Math.max(-0.3, Math.min(0.3, dx[j]))));
  }
  M._neutral = d; return d;
}

// Auto-balance like a printer: find per-layer exposure so that a reference area of the
// negative prints as neutral grey. Returns gains, plus the equivalent filter pack.
export function balancePrint(M, refDye, refAgD = 0) {
  if (M.slide) return { logG: [0, 0, 0], pack: { y: 0, m: 0, c: 0 } };   // nothing to balance: the slide is what it is
  const D = negDensity(M, refDye, refAgD, new Float64Array(NB));
  const E = paperExposure(M, D, new Float64Array(NB), [0, 0, 0]);
  if (M.mono) return balanceMono(M, E);
  const nd = neutralPaperDensities(M);
  const logEt = [0, 1, 2].map((k) => invCurve(M.papLogE, M.papCurves[k], nd[k]));
  const logG = [0, 1, 2].map((k) => logEt[k] - Math.log10(E[k]));
  // express as a subtractive filter pack (CC) + exposure: filters remove the excess
  const minG = Math.min(...logG);
  const cc = { c: Math.round(100 * (logG[0] - minG)), m: Math.round(100 * (logG[1] - minG)), y: Math.round(100 * (logG[2] - minG)) };
  // note: lowering exposure of a layer = adding the filter that absorbs its light, so the
  // pack is the complement: more Y filtration reduces blue (paper's yellow-forming layer).
  const pack = { y: Math.max(0, Math.round(100 * (Math.max(...logG) - logG[2])) ), m: Math.max(0, Math.round(100 * (Math.max(...logG) - logG[1]))), c: Math.max(0, Math.round(100 * (Math.max(...logG) - logG[0]))) };
  void cc;
  return { logG, pack };
}

// Black-and-white paper: its two emulsions get the same exposure on their own curves' scale (no filtration:
// the paper's middle grade), and that exposure is the one that prints the reference as a mid-grey (L* 50).
// Filtration (reprints) then moves one emulsion against the other, which is how the grade changes.
export function monoGrey(M, x, shift = [0, 0, 0]) {
  const pd = [0, 1, 2].map((k) => S.interpCurve(M.papLogE, M.papCurves[k], x + shift[k]));
  return labOf(paperXYZ(M, pd))[0];
}
function balanceMono(M, E) {
  let lo = M.papLogE[0], hi = M.papLogE[M.papLogE.length - 1];
  for (let it = 0; it < 60; it++) { const m = 0.5 * (lo + hi); if (monoGrey(M, m) > 50) lo = m; else hi = m; }
  const x = 0.5 * (lo + hi);
  return { logG: [0, 1, 2].map((k) => x - Math.log10(Math.max(1e-30, E[k]))), pack: { y: 0, m: 0, c: 0 } };
}

// Variable-contrast paper: the filtration for each grade, as the change in log exposure of the soft (green-sensitive,
// layer 1) and hard (blue-sensitive, layer 2) emulsions from the unfiltered print. A grade is set by the print's mid-tone
// gradient (reflection density per log exposure where the negative's mid-grey prints): 0 ≈ 1.25, 1 ≈ 1.55, 2 ≈ 1.95,
// 3 ≈ 2.45, 4 ≈ 3.05, 5 ≈ 3.75. Yellow takes the hard emulsion's light away (softer), magenta the soft one's (harder);
// the exposure is then set so that the negative's mid-grey still prints as mid-grey, as graded filter sets aim to.
export function paperGrades(M) {
  const L2D = (L) => -Math.log10(Math.pow((L + 16) / 116, 3));   // L* → reflection density
  const x0 = (() => { let lo = M.papLogE[0], hi = M.papLogE[M.papLogE.length - 1]; for (let i = 0; i < 60; i++) { const m = 0.5 * (lo + hi); if (monoGrey(M, m) > 50) lo = m; else hi = m; } return 0.5 * (lo + hi); })();
  const split = (p) => [0, -3 * Math.max(0, p), -3 * Math.max(0, -p)];   // p < 0: yellow (hard emulsion away), p > 0: magenta
  const balanced = (p) => { const s = split(p); let lo = -4, hi = 4; for (let i = 0; i < 50; i++) { const e = 0.5 * (lo + hi); if (monoGrey(M, x0, s.map((v) => v + e)) > 50) lo = e; else hi = e; } const e = 0.5 * (lo + hi); return s.map((v) => v + e); };
  const slope = (sh) => (L2D(monoGrey(M, x0 + 0.02, sh)) - L2D(monoGrey(M, x0 - 0.02, sh))) / 0.04;
  const G = [1.25, 1.55, 1.95, 2.45, 3.05, 3.75], out = [];
  for (let g2 = 0; g2 <= 10; g2++) {
    const g = g2 / 2, i = Math.floor(g), t = g - i, target = i >= 5 ? G[5] : G[i] * Math.pow(G[i + 1] / G[i], t);
    let lo = -1, hi = 1; for (let k = 0; k < 40; k++) { const p = 0.5 * (lo + hi); if (slope(balanced(p)) < target) lo = p; else hi = p; }
    const s = balanced(0.5 * (lo + hi)), s0 = balanced(0);
    out.push([g, +(s[1] - s0[1]).toFixed(4), +(s[2] - s0[2]).toFixed(4), +slope(s).toFixed(3)]);
  }
  return out;
}

export const AUTO_WHITE = 0.12, AUTO_BLACK = 1.95;   // print densities the printer aims the negative's 99th and 5th percentiles at
// A darkroom printer's black-and-white print (GPU lab: MetalLab.swift autoPrint, the same rule): the negative's
// densest highlights (hi, its 99th percentile) print just off the paper's white, at a reflection density of 0.12, and
// the grade is the one that brings its thin shadows (lo, its 5th percentile) to 1.95, near the paper's black;
// or, with a grade given, only the highlights are held.
// grades: the paper's table (labpack papers.vc.grades: [grade, soft shift, hard shift, …]). Returns shifts for logG.
export function autoPrintMono(M, logG, grades, hi, lo, { grade = null, gradeOffset = 0, white = AUTO_WHITE, black = AUTO_BLACK } = {}) {
  const D = new Float64Array(NB), E = [0, 0, 0];
  const expoOf = (d) => { negDensity(M, [d, 0, 0], 0, D); paperExposure(M, D, new Float64Array(NB), E); return [0, 1, 2].map((k) => Math.log10(Math.max(1e-30, E[k])) + logG[k]); };
  const eHi = expoOf(hi), eLo = expoOf(lo);
  const printD = (e, s, h) => { const silver = S.interpCurve(M.papLogE, M.papCurves[1], e[1] + s) + S.interpCurve(M.papLogE, M.papCurves[2], e[2] + h) + M.papBase[34];
    return -Math.log10(M.surface + (1 - M.surface) * Math.pow(10, -silver)); };
  const shifts = (g) => { g = Math.min(5, Math.max(0, g)); let a = grades[0], b = grades[grades.length - 1];
    for (let i = 0; i < grades.length - 1; i++) if (g >= grades[i][0] && g <= grades[i + 1][0]) { a = grades[i]; b = grades[i + 1]; break; }
    const t = b[0] > a[0] ? (g - a[0]) / (b[0] - a[0]) : 0; return [a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; };
  const hold = (g) => { const [s, h] = shifts(g); let a = -2, b = 2; for (let i = 0; i < 40; i++) { const m = (a + b) / 2; if (printD(eHi, s + m, h + m) < white) a = m; else b = m; } const m = (a + b) / 2; return [s + m, h + m]; };
  let g = grade;
  if (g === null) { let best = Infinity; for (let i = 0; i <= 50; i++) { const [s, h] = hold(i / 10), c = Math.abs(printD(eLo, s, h) - black); if (c < best) { best = c; g = i / 10; } } g += gradeOffset; }
  const [s, h] = hold(g);
  return { grade: Math.min(5, Math.max(0, g)), shift: [0, s, h] };
}

export function renderPrint(M, dye, ag, W, H, { logG, exposureStops = 0, extraCC = { y: 0, m: 0, c: 0 }, bleach = true, silverDensity = SILVER_DENSITY, float = false }) {
  const img = float ? new Float32Array(W * H * 4) : new Uint8ClampedArray(W * H * 4), D = new Float64Array(NB), E = [0, 0, 0], dd = [0, 0, 0], pd = [0, 0, 0];
  const filt = filterDensity(M.lam, extraCC);
  const T = new Float64Array(NB);
  const off = exposureStops * Math.log10(2);
  for (let p = 0; p < W * H; p++) {
    dd[0] = dye[p * 3]; dd[1] = dye[p * 3 + 1]; dd[2] = dye[p * 3 + 2];
    const agD = bleach ? 0 : silverDensity * (ag[p * 3] + ag[p * 3 + 1] + ag[p * 3 + 2]);
    if (M.slide) { for (let k = 0; k < 3; k++) pd[k] = Math.max(0, dd[k] + logG[k] + off); }   // a slide: its own dyes (a "reprint" is a duplicate, denser or thinner)
    else {
      negDensity(M, dd, agD, D);
      paperExposure(M, D, filt, E);
      for (let k = 0; k < 3; k++) pd[k] = S.interpCurve(M.papLogE, M.papCurves[k], Math.log10(Math.max(1e-30, E[k])) + logG[k] + off);
    }
    for (let i = 0; i < NB; i++) T[i] = printReflectance(M, pd[0] * M.papDye[0][i] + pd[1] * M.papDye[1][i] + pd[2] * M.papDye[2][i] + M.papBase[i]);
    toSRGB8(xyzFromSpectrum(M, T, M.d50, M.n50), img, p * 4, M.slideGain || 1.0);
  }
  return img;
}
