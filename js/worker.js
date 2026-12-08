// Darkroom worker: exposure of the emulsion, development, prints and the grain loupe.
import * as S from './spectra.js';
import * as K from './kinetics.js';
import { exposeEmulsion, expectEmulsion, lightSpread, populations, expectedCoverage, NCAT, NSUB, NS } from './emulsion.js';
import { createDevelop, devFrac } from './develop.js';
import * as PR from './print.js';

let film = null, filmProf = null, paperProf = null, lut = null, M = null;
let W = 0, H = 0, pxUm = 0, A = null, S_ = null, E_ = null, T = 0.01, dev = null, result = null, chemUsed = null;
let bleach = true;

const post = (type, data, transfer) => postMessage({ type, ...data }, transfer || []);

function stats() {
  // how many photons did a typical mid-tone grain absorb? (fast sub-layer, median size)
  const vals = [0, 1, 2].map((k) => { const a = Float32Array.from(A[k]).sort(); return a[(a.length / 2) | 0]; });
  const fast = film.pops.map((l) => l[0]);
  return { medianA: vals, fastPhotons: vals.map((v, k) => v * fast[k].eta * fast[k].area) };
}

function latentMap() { // fraction of grain area carrying a latent image, per record, as an image
  const img = new Uint8ClampedArray(W * H * 4);
  for (let p = 0; p < W * H; p++) {
    for (let k = 0; k < 3; k++) {
      const o = (p * 3 + k) * NS; let lat = 0, tot = 0;
      for (let q = 0; q < NS; q++) { tot += S_[o + q]; if (q % NCAT === 0) lat += S_[o + q]; }
      img[p * 4 + k] = Math.round(255 * Math.pow(lat / Math.max(1e-9, tot), 0.6));
    }
    img[p * 4 + 3] = 255;
  }
  return img;
}

function subsample(src, comps, f) {
  const w = Math.floor(W / f), h = Math.floor(H / f), out = new Float32Array(w * h * comps);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < comps; c++) out[(y * w + x) * comps + c] = src[((y * f) * W + x * f) * comps + c];
  return { out, w, h };
}

onmessage = async (ev) => {
  const m = ev.data;
  try {
    if (m.type === 'init') {
      film = m.film; filmProf = S.prepareProfile(m.filmProfile); paperProf = S.prepareProfile(m.paperProfile);
      lut = Float32Array.from(m.lut);
      M = PR.prepPrintModel(filmProf, paperProf);
      post('ready', {});
    } else if (m.type === 'setLUT') {
      lut = Float32Array.from(m.lut); post('lutSet', {});
    } else if (m.type === 'buildLUT') {
      const kin = { ...K.DEFAULT_KIN, ...m.kin };
      const L = K.buildLUT(kin, m.trials || 500, 3, (p) => post('progress', { what: 'kinetics', p }));
      post('lutBuilt', { lut: Array.from(L), recip: K.reciprocityCurve(L), kin });
    } else if (m.type === 'expose') {
      W = m.W; H = m.H; pxUm = m.pxUm; T = m.shutter;
      const tau = 0.9, Neff = m.fnum * m.bellows;
      const fac = Math.PI / (4 * Neff * Neff) * tau * T * 1e-9 / (S.H_PLANCK * S.C_LIGHT) * 1e-12;
      const A0 = m.A ? m.A : m.Q.map((q) => Float32Array.from(q, (v) => v * fac));
      A = lightSpread(A0, W, H, pxUm, m.spread);
      S_ = exposeEmulsion({ A, W, H, pxUm, T, film, lut, seed: m.seed || 1, onProgress: (p) => post('progress', { what: 'expose', p }) });
      E_ = expectEmulsion({ A, W, H, T, film, lut });
      dev = null; result = null;
      const img = latentMap();
      post('exposed', { stats: stats(), latent: img, W, H }, [img.buffer]);
    } else if (m.type === 'develop') {
      chemUsed = m.chem; bleach = m.bleach !== false;
      dev = createDevelop({ W, H, S: S_, E: E_, pxUm, film, chem: m.chem, cell: m.cell || 2 });
      const total = dev.P.timeS, frameEvery = Math.max(5, total / 24);
      let nextFrame = frameEvery; const dt = 1;
      const half = 2;
      while (dev.t < total - 1e-9) {
        dev.step(Math.min(dt, total - dev.t));
        if (!m.quiet && (dev.t >= nextFrame || dev.t >= total - 1e-9)) {
          nextFrame += frameEvery;
          const r = dev.render({});
          // during development the film is still full of silver and milky halide: show silver density
          const sub = subsample(r.dye, 3, half), subAg = subsample(r.ag, 3, half);
          const img = PR.renderNegative(M, sub.out, subAg.out, sub.w, sub.h, { bleach: false });
          post('devFrame', { t: dev.t, total, img, w: sub.w, h: sub.h }, [img.buffer]);
        }
      }
      result = dev.render({});
      const neg = PR.renderNegative(M, result.dye, result.ag, W, H, { bleach });
      post('developed', { neg, W, H }, [neg.buffer]);
    } else if (m.type === 'print') {
      const ref = refDye(m.ref && m.ref.point ? m.ref : { kind: 'integral' });
      const bal = PR.balancePrint(M, ref.dye, ref.agD);
      const img = PR.renderPrint(M, result.dye, result.ag, W, H, { logG: bal.logG, exposureStops: m.exposureStops || 0, extraCC: m.extraCC || { y: 0, m: 0, c: 0 }, bleach });
      post('printed', { img, W, H, pack: bal.pack }, [img.buffer]);
    } else if (m.type === 'filmLUT') {
      // A grain-free "what the film will do" table for a live viewfinder: for a grid of
      // scene colours (linear RGB relative to a metered mid-grey), the expected grain
      // populations, a uniform-patch C-41 development, and the print, balanced on grey.
      const n = m.n, N = n * n * n, Mx = m.Mx, Hw = m.Hwhite, pops = populations(film);
      const vals = Array.from({ length: n }, (_, i) => 0.18 * Math.pow(2, m.lo + (m.hi - m.lo) * i / (n - 1)));
      const Sarr = new Float32Array((N + 1) * 3 * NS), tmp = new Float64Array(NS);
      const fill = (idx, r, g, b) => { for (let k = 0; k < 3; k++) { const A = Math.max(1e-3, Hw * (Mx[k * 3] * r + Mx[k * 3 + 1] * g + Mx[k * 3 + 2] * b)); expectedCoverage(pops[k], A, 1 / 125, lut, tmp); for (let q = 0; q < NS; q++) Sarr[(idx * 3 + k) * NS + q] = tmp[q]; } };
      let idx = 0;
      for (let ib = 0; ib < n; ib++) for (let ig = 0; ig < n; ig++) for (let ir = 0; ir < n; ir++) fill(idx++, vals[ir], vals[ig], vals[ib]);
      fill(N, 0.18, 0.18, 0.18); // the grey the printer balances on
      const dv = createDevelop({ W: N + 1, H: 1, S: Sarr, pxUm: 1000, film, chem: m.chem, cell: 1, diffusion: false });
      while (dv.t < dv.P.timeS - 1e-9) dv.step(Math.min(1, dv.P.timeS - dv.t));
      const r = dv.render({});
      const g = N * 3; const bal = PR.balancePrint(M, [r.dye[g], r.dye[g + 1], r.dye[g + 2]], 0);
      const img = PR.renderPrint(M, r.dye, r.ag, N + 1, 1, { logG: bal.logG, bleach: m.bleach !== false });
      const out = new Uint8Array(N * 3); for (let i = 0; i < N; i++) { out[i * 3] = img[i * 4]; out[i * 3 + 1] = img[i * 4 + 1]; out[i * 3 + 2] = img[i * 4 + 2]; }
      post('filmLUT', { lut: out, n, lo: m.lo, hi: m.hi }, [out.buffer]);
    } else if (m.type === 'sample') { // densitometry at given pixel regions
      const out = m.points.map(([x, y, r]) => {
        x = Math.min(W - 1 - r, Math.max(r, x)); y = Math.min(H - 1 - r, Math.max(r, y));
        const acc = [0, 0, 0], le = [0, 0, 0]; let n = 0;
        for (let yy = Math.max(0, y - r); yy <= Math.min(H - 1, y + r); yy++) for (let xx = Math.max(0, x - r); xx <= Math.min(W - 1, x + r); xx++) {
          const p = yy * W + xx; for (let k = 0; k < 3; k++) { acc[k] += result.dye[p * 3 + k]; le[k] += Math.log10(Math.max(1e-6, A[k][p] / film.midA[k])); } n++;
        }
        return { dye: acc.map((v) => v / n), logE: le.map((v) => v / n) };
      });
      post('sampled', { id: m.id, out });
    } else if (m.type === 'loupe') {
      const r = loupe(m.x, m.y, m.view);
      post('loupe', r, [r.img.buffer]);
    }
  } catch (e) { post('error', { message: String(e && e.stack || e) }); }
};

function refDye(ref) {
  if (ref && ref.kind === 'region') {
    const [x, y, r] = ref.point; const acc = [0, 0, 0], ag = [0, 0, 0]; let n = 0;
    for (let yy = Math.max(0, y - r); yy <= Math.min(H - 1, y + r); yy++) for (let xx = Math.max(0, x - r); xx <= Math.min(W - 1, x + r); xx++) { const p = yy * W + xx; for (let k = 0; k < 3; k++) { acc[k] += result.dye[p * 3 + k]; ag[k] += result.ag[p * 3 + k]; } n++; }
    return { dye: acc.map((v) => v / n), agD: bleach ? 0 : PR.SILVER_DENSITY * (ag[0] + ag[1] + ag[2]) / n };
  }
  // integrate to grey: average density of the whole frame (as a minilab does)
  const acc = [0, 0, 0]; let agS = 0;
  for (let p = 0; p < W * H; p++) { for (let k = 0; k < 3; k++) acc[k] += result.dye[p * 3 + k]; agS += result.ag[p * 3] + result.ag[p * 3 + 1] + result.ag[p * 3 + 2]; }
  return { dye: acc.map((v) => v / (W * H)), agD: bleach ? 0 : PR.SILVER_DENSITY * agS / (W * H) };
}

// ---------- Loupe: the negative at the scale of single grains ----------
function bilin(arr, x, y, stride = 1, off = 0, w = W, h = H) {
  x = Math.min(w - 1.001, Math.max(0, x)); y = Math.min(h - 1.001, Math.max(0, y));
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
  const g = (xx, yy) => arr[(yy * w + xx) * stride + off];
  return (g(x0, y0) * (1 - fx) + g(x0 + 1, y0) * fx) * (1 - fy) + (g(x0, y0 + 1) * (1 - fx) + g(x0 + 1, y0 + 1) * fx) * fy;
}
function loupe(cx, cy, view) {
  const sizeUm = 110, N = 440, umPx = sizeUm / N;
  const rand = K.rng(1234 + cx * 7 + cy * 131);
  const pops = populations(film);
  const fields = dev.fields(); const CW = dev.CW, CH = dev.CH, cell = dev.cell;
  const P = dev.P; const Tk = P.tempC + 273.15, T0 = 37.8 + 273.15;
  const fogScale = Math.exp(-P.EaFogExtra / 8.314 * (1 / Tk - 1 / T0));
  const taus = [P.tau[0], P.tau[1], P.tau[2], P.tau[3] / fogScale];
  const perSub = (v) => (Array.isArray(v) ? v : [v, v, v]), dyeY = film.dyeYield.map(perSub), dyeCap = film.dyeCap.map(perSub);
  const dens = Array.from({ length: 3 * NSUB }, () => new Float32Array(N * N)); // silver's worth of dye, per record and sub-layer
  const silver = new Float32Array(N * N), halide = new Float32Array(N * N);
  const p = [0, 0, 0];
  const x0um = cx * pxUm - sizeUm / 2, y0um = cy * pxUm - sizeUm / 2;
  let nGrains = 0, nDev = 0;
  const layers = view === 'silver' ? [1] : [0, 1, 2]; // silver: one layer (green-sensitive), or the three overlap into black
  for (const k of layers) for (const pop of pops[k]) for (const b of pop.bins) {
    const expected = b.num * sizeUm * sizeUm; let n = K.poisson(expected, rand);
    const rG = Math.sqrt(b.area / Math.PI);
    for (let i = 0; i < n; i++) {
      const ux = x0um + rand() * sizeUm, uy = y0um + rand() * sizeUm;
      const px = ux / pxUm - 0.5, py = uy / pxUm - 0.5;
      const Aloc = bilin(A[k], px, py);
      K.lutLookup(lut, b.eta * b.area * Aloc, T, p);
      const u = rand(); const q = u < p[0] ? 0 : u < p[0] + p[1] ? 1 : u < p[0] + p[1] + p[2] ? 2 : 3;
      const th = bilin(fields.theta, (px + 0.5) / cell - 0.5, (py + 0.5) / cell - 0.5, 3, k, CW, CH);
      const f = devFrac(th, taus[q], P.growth);
      nGrains++; if (f > 0.3) nDev++;
      const gx = (ux - x0um) / umPx, gy = (uy - y0um) / umPx;
      if (view === 'silver') {
        // developed silver: dense filamentary clump; undeveloped halide: faint crystal
        const rr = rG / umPx * (f > 0.05 ? 0.6 + 0.6 * f : 1);
        splat(f > 0.05 ? silver : halide, N, gx, gy, rr, f > 0.05 ? 0.55 : 0.05, true, rand); // each developed grain: a tangle of silver filaments, density ~0.5
      } else {
        const sig = Math.max(0.6, rG * 1.1 / umPx);
        const amount = dyeY[k][pop.rank] * b.area * pop.thick * f / (umPx * umPx);
        if (amount > 0) splat(dens[k * NSUB + pop.rank], N, gx, gy, sig, amount / (2 * Math.PI * sig * sig), false, rand);
      }
    }
  }
  const img = new Uint8ClampedArray(N * N * 4);
  if (view === 'silver') {
    for (let i = 0; i < N * N; i++) {
      const tr = Math.pow(10, -(silver[i] + 0.3 * halide[i]));
      const milky = Math.min(0.35, halide[i] * 0.4);
      const v = 255 * (tr * (1 - milky) + milky * 0.85);
      img[i * 4] = v * 1.0; img[i * 4 + 1] = v * 0.98; img[i * 4 + 2] = v * 0.93; img[i * 4 + 3] = 255;
    }
  } else {
    const Dl = new Float64Array(69), Tt = new Float64Array(69), d = [0, 0, 0];
    for (let i = 0; i < N * N; i++) {
      for (let k = 0; k < 3; k++) { d[k] = 0; for (let r = 0; r < NSUB; r++) d[k] += dyeCap[k][r] * (1 - Math.exp(-dens[k * NSUB + r][i] / dyeCap[k][r])); } // each sub-layer's coupler limits its dye
      PR.negDensity(M, d, 0, Dl);
      let X = 0, Y = 0, Z = 0;
      for (let j = 0; j < 69; j++) { Tt[j] = Math.pow(10, -Dl[j]); const e = M.d50[j] * Tt[j]; X += e * M.cmf[j][0]; Y += e * M.cmf[j][1]; Z += e * M.cmf[j][2]; }
      const rgb = S.xyzToLinSRGB(S.d50toD65([X / M.n50, Y / M.n50, Z / M.n50]));
      img[i * 4] = 255 * S.srgbEncode(rgb[0]); img[i * 4 + 1] = 255 * S.srgbEncode(rgb[1]); img[i * 4 + 2] = 255 * S.srgbEncode(rgb[2]); img[i * 4 + 3] = 255;
    }
  }
  return { img, N, sizeUm, nGrains, nDev, view, layers: layers.length };
}
function splat(buf, N, gx, gy, r, amp, hard, rand) {
  const R = Math.ceil(r * (hard ? 1.3 : 3));
  const x0 = Math.max(0, Math.floor(gx - R)), x1 = Math.min(N - 1, Math.ceil(gx + R)), y0 = Math.max(0, Math.floor(gy - R)), y1 = Math.min(N - 1, Math.ceil(gy + R));
  if (hard) {
    // irregular grain outline: a few lobes
    const ph = rand() * 6.28, lob = 0.18 + 0.12 * rand();
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - gx, dy = y + 0.5 - gy, d = Math.hypot(dx, dy), a = Math.atan2(dy, dx);
      const rr = r * (1 + lob * Math.sin(3 * a + ph) + 0.08 * Math.sin(7 * a - ph));
      if (d < rr) buf[y * N + x] += amp * Math.min(1, (rr - d) * 1.5);
    }
  } else {
    const i2 = 1 / (2 * r * r);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const dx = x + 0.5 - gx, dy = y + 0.5 - gy; buf[y * N + x] += amp * Math.exp(-(dx * dx + dy * dy) * i2); }
  }
}
