// C-41 colour development as reaction–diffusion.
//
// Developer diffuses through the swollen gelatin and the still boundary layer of solution
// on the film; agitation exchanges that layer with the fresh bath. Where grains develop,
// developer is used up and bromide is released (both slow further development), and the
// oxidised developer couples with the colour coupler of that layer to make dye. Each sub-layer
// has only so much coupler: where much silver develops the coupler runs out and the dye stops
// short of what the silver could have made (D = cap · (1 − e^(−yield · silver / cap))). Fast
// layers are coated coupler-starved on purpose: a big grain standing alone in the shadows makes
// its full cloud of dye, but in the mid-tones the layer's dye is set by the coupler, not by which
// grains happened to develop, and the grain of the picture stays fine. How far the coupler is
// used up around a pixel is set by the silver expected to develop there (E, the grain populations
// without their luck); the pixel's own grains (S) add or remove dye at the rate that leaves:
//   dye = D(expected silver) + D'(expected silver) · (its silver − expected silver).
// So the mean density of a patch does not depend on how finely it is sampled, and its
// granularity is the one tools/granularity.mjs computes. Some of the
// couplers are DIR couplers: they release an inhibitor that diffuses to neighbouring areas
// and other layers (sharpness and inter-image colour effects).
//
// A grain starts developing after an induction period that depends on the size of its
// silver speck (full latent image fast, one or two atoms short much slower, unexposed grains
// only as fog), then its silver grows to completion. Both steps run at a rate set by the
// local chemistry, r = k(T) · developer · inhibition, so every grain's progress is a function
// of the accumulated "chemical time" θ of its neighbourhood.
// Chemistry lives on a grid of cells (cell x cell pixels); grains are evaluated per pixel
// with θ interpolated between cells.
//
// Reversal (slide) films (film.reversal): this is their first developer, a black-and-white one. It develops the
// exposed grains to silver and makes no dye; the silver it develops releases iodide, which holds back development
// nearby and in the other layers (the interimage effects that give these films their colour). Then the film is
// fogged (chemically in E-6, by light, layer by layer, in K-14) and every grain the first developer left is developed
// to completion in a colour developer, its dye coupled where it lies: the dye follows the silver halide that is LEFT,
// which is what makes the picture a positive. In E-6 the couplers are coated in the film (dyeCap is what each
// sub-layer can make); in K-14 they are in the three colour developers, and nothing but the silver limits the dye.

import { NCAT, NSUB, NS } from './emulsion.js';

export const DEFAULT_CHEM = {
  tempC: 37.8, timeS: 195, agitation: 'rotary', dilution: 1,
  Ea: 60e3, EaFogExtra: 35e3,
  tau: [22, 170, 950, 26000], // induction (s of θ): latent, 1 short, 2 short, unexposed (fog)
  growth: 1 / 55,             // silver growth rate once started (per s of θ)
  diffM2s: 5.5e-10,            // diffusion in gelatin + boundary layer
  alphaD: 0.20, alphaB: 0.65, B0: 2.2, // developer used and bromide released per unit of silver developed
  dirRelease: 0.35, I0: 1.0, inhDecay: 0.012, wSelf: 0.55, wCross: 0.45,
  dragPxPerS: 0.6,
};
// exchange rate with the bath (1/s) for agitation styles; intermittent pulses every 30 s
export const AGITATION = {
  rotary: { base: 0.09, pulse: 0, every: 0, label: 'Rotary / continuous (lab standard)' },
  inversions: { base: 0.012, pulse: 0.22, every: 30, len: 5, label: '4 inversions every 30 s (small tank)' },
  stand: { base: 0.0035, pulse: 0, every: 0, label: 'Stand (no agitation)' },
  // a big tank of rolls on a rack: lifted, tilted and drained once a minute (the black-and-white data sheets' "large tank")
  largeTank: { base: 0.006, pulse: 0.16, every: 60, len: 10, label: 'Lift and drain once a minute (large tank)' },
};

// two-stage first-order kinetics: fraction of a grain class developed after θ
export function devFrac(theta, tau, b) {
  const a = 1 / tau;
  if (Math.abs(b - a) < 1e-9) return 1 - Math.exp(-a * theta) * (1 + a * theta);
  return 1 - (b * Math.exp(-a * theta) - a * Math.exp(-b * theta)) / (b - a);
}

// S: grain populations as drawn (emulsion.js exposeEmulsion); E: as expected (expectEmulsion).
// Without E the populations in S are taken to be the expected ones (uniform patches, tables).
export function createDevelop({ W, H, S, E = S, pxUm, film, chem = {}, cell = 2, diffusion = true }) {
  const P = { ...DEFAULT_CHEM, ...chem };
  const agi = AGITATION[P.agitation] || AGITATION.rotary;
  const CW = Math.ceil(W / cell), CH = Math.ceil(H / cell), NC = CW * CH;
  const cellUm = pxUm * cell;
  const Dc = diffusion ? P.diffM2s / Math.pow(cellUm * 1e-6, 2) : 0; // cells^2 / s
  const T = P.tempC + 273.15, T0 = 37.8 + 273.15;
  const kT = Math.exp(-P.Ea / 8.314 * (1 / T - 1 / T0)) * P.dilution;
  const fogScale = Math.exp(-P.EaFogExtra / 8.314 * (1 / T - 1 / T0));
  const taus = [P.tau[0], P.tau[1], P.tau[2], P.tau[3] / fogScale];
  // dye per unit of developed silver while coupler lasts, and the most dye the coupler allows:
  // [record][sub-layer] (a single number per record stands for all three sub-layers)
  const perSub = (v) => (Array.isArray(v) ? v : [v, v, v]);
  const dyeY = film.dyeYield.map(perSub), dyeCap = film.dyeCap.map(perSub);
  const dyeOf = (k, r, a) => dyeCap[k][r] * (1 - Math.exp(-dyeY[k][r] * a / dyeCap[k][r]));
  const rev = !!film.reversal;
  // tabulate devFrac(θ) per grain class for speed
  const TH_STEP = 0.25, TH_N = 16000;
  const frTab = taus.map((tau) => Float32Array.from({ length: TH_N + 1 }, (_, i) => devFrac(i * TH_STEP, tau, P.growth)));
  const fr = (q, th) => { const x = th / TH_STEP; if (x >= TH_N) return frTab[q][TH_N]; const i = x | 0, f = x - i; const tb = frTab[q]; return tb[i] + (tb[i + 1] - tb[i]) * f; };

  // expected grain coverage per cell (mean over its pixels): the chemistry follows the expectation
  const Sc = new Float32Array(NC * 3 * NS);
  const cnt = new Float32Array(NC);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const c = ((y / cell) | 0) * CW + ((x / cell) | 0); cnt[c]++;
    const po = (y * W + x) * 3 * NS, co = c * 3 * NS;
    for (let q = 0; q < 3 * NS; q++) Sc[co + q] += E[po + q];
  }
  for (let c = 0; c < NC; c++) for (let q = 0; q < 3 * NS; q++) Sc[c * 3 * NS + q] /= cnt[c];

  const dev = new Float32Array(NC).fill(1), br = new Float32Array(NC), inh = new Float32Array(NC * 3);
  const theta = new Float32Array(NC * 3), agC = new Float32Array(NC * 3), dyeC = new Float32Array(NC * 3);
  const tmp = new Float32Array(NC);
  let t = 0;

  function exch(time) {
    if (!agi.every) return agi.base;
    return agi.base + ((time % agi.every) < agi.len ? agi.pulse : 0);
  }
  function lap(f, stride = 1, off = 0) { // returns laplacian into tmp (Neumann)
    for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
      const i = y * CW + x, v = f[i * stride + off];
      const l = f[(x > 0 ? i - 1 : i) * stride + off], r = f[(x < CW - 1 ? i + 1 : i) * stride + off];
      const u = f[(y > 0 ? i - CW : i) * stride + off], d = f[(y < CH - 1 ? i + CW : i) * stride + off];
      tmp[i] = l + r + u + d - 4 * v;
    }
    return tmp;
  }
  function step(dt) {
    const kex = exch(t);
    const pulsing = agi.every && (t % agi.every) < agi.len;
    for (let c = 0; c < NC; c++) {
      let agRate = 0;
      for (let k = 0; k < 3; k++) {
        const cross = inh[c * 3] + inh[c * 3 + 1] + inh[c * 3 + 2] - inh[c * 3 + k];
        const g = 1 / (1 + br[c] / P.B0 + (P.wSelf * inh[c * 3 + k] + P.wCross * 0.5 * cross) / P.I0);
        const rate = kT * Math.max(0, dev[c]) * g;
        const th1 = theta[c * 3 + k] + rate * dt;
        theta[c * 3 + k] = th1;
        const so = (c * 3 + k) * NS; let ag1 = 0, d1 = 0;
        for (let r = 0; r < NSUB; r++) { // silver and dye of each sub-layer at the new chemical time
          let a = 0; for (let q = 0; q < NCAT; q++) { const s = Sc[so + r * NCAT + q]; if (s > 0) a += s * fr(q, th1); }
          ag1 += a; if (!rev) d1 += dyeOf(k, r, a);
        }
        const dAg = ag1 - agC[c * 3 + k]; agC[c * 3 + k] = ag1;
        const d0 = dyeC[c * 3 + k];
        dyeC[c * 3 + k] = d1;
        inh[c * 3 + k] += P.dirRelease * (rev ? dAg : d1 - d0) - (P.inhDecay + 0.3 * kex) * inh[c * 3 + k] * dt;
        agRate += dAg;
      }
      dev[c] += kex * (1 - dev[c]) * dt - P.alphaD * agRate;
      br[c] += -kex * br[c] * dt + P.alphaB * agRate;
      if (dev[c] < 0) dev[c] = 0;
    }
    if (Dc > 0) {
      const sub = Math.max(1, Math.ceil(Dc * dt * 4.5)); const h = dt / sub;
      for (let s = 0; s < sub; s++) {
        lap(dev); for (let c = 0; c < NC; c++) dev[c] += Dc * h * tmp[c];
        lap(br); for (let c = 0; c < NC; c++) br[c] += Dc * h * tmp[c];
        for (let k = 0; k < 3; k++) { lap(inh, 3, k); for (let c = 0; c < NC; c++) inh[c * 3 + k] += Dc * 0.6 * h * tmp[c]; }
      }
      // bromide drag: during agitation, the flow sweeps exhausted solution along the film width (image y)
      if (pulsing && P.dragPxPerS > 0) {
        const v = P.dragPxPerS / cell * dt;
        for (let y = CH - 1; y > 0; y--) for (let x = 0; x < CW; x++) { const i = y * CW + x; br[i] += v * (br[i - CW] - br[i]); dev[i] += v * (dev[i - CW] - dev[i]); }
      }
    }
    t += dt;
  }

  // per-pixel evaluation: silver and dye (channel densities) at the current θ
  function render(out) { // out: {dye: Float32Array W*H*3, ag: Float32Array W*H*3}
    const dye = out.dye || new Float32Array(W * H * 3), ag = out.ag || new Float32Array(W * H * 3);
    for (let y = 0; y < H; y++) {
      const fy = Math.min(CH - 1, Math.max(0, (y + 0.5) / cell - 0.5)), y0 = Math.floor(fy), y1 = Math.min(CH - 1, y0 + 1), wy = fy - y0;
      for (let x = 0; x < W; x++) {
        const fx = Math.min(CW - 1, Math.max(0, (x + 0.5) / cell - 0.5)), x0 = Math.floor(fx), x1 = Math.min(CW - 1, x0 + 1), wx = fx - x0;
        const i = y * W + x;
        for (let k = 0; k < 3; k++) {
          const th = (theta[(y0 * CW + x0) * 3 + k] * (1 - wx) + theta[(y0 * CW + x1) * 3 + k] * wx) * (1 - wy) + (theta[(y1 * CW + x0) * 3 + k] * (1 - wx) + theta[(y1 * CW + x1) * 3 + k] * wx) * wy;
          const so = (i * 3 + k) * NS; let at = 0, d = 0;
          for (let r = 0; r < NSUB; r++) {
            let a = 0, e = 0, ta = 0, te = 0;
            for (let q = 0; q < NCAT; q++) { const f = fr(q, th), sa = S[so + r * NCAT + q], se = E[so + r * NCAT + q]; a += sa * f; e += se * f; ta += sa; te += se; }
            at += a;
            // reversal: the colour developer develops what the first developer left (pixel: ta − a; expected: te − e)
            if (rev) { const ra = ta - a, re = te - e; d += dyeOf(k, r, re) + dyeY[k][r] * Math.exp(-dyeY[k][r] * re / dyeCap[k][r]) * (ra - re); }
            else d += dyeOf(k, r, e) + dyeY[k][r] * Math.exp(-dyeY[k][r] * e / dyeCap[k][r]) * (a - e);
          }
          ag[i * 3 + k] = at;
          dye[i * 3 + k] = d;
        }
      }
    }
    out.dye = dye; out.ag = ag; return out;
  }
  return {
    W, H, CW, CH, cell, P, step, render,
    get t() { return t; },
    fields: () => ({ dev, br, inh, theta }),
  };
}
