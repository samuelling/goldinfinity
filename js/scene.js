// The world: a back yard with a patio table (colour chart, grey wedge, spheres), a house,
// a board fence, trees and flower beds. One description feeds both the GPU path tracer
// (packed into a float texture) and the JS ray caster used for autofocus, collision and
// locating the chart in a photograph.

// Material: type 0 diffuse, 1 glossy plastic, 2 metal, 3 glass.
// Pattern: 0 plain, 1 ground (lawn / patio), 2 wood planks, 3 clapboard, 4 colour chart,
// 5 grey wedge, 6 foliage, 7 soil, 8 fence boards, 9 bark
export const MATERIALS = [
  /* 0 lawn     */ { type: 0, pat: 1, a: [0.050, 0.110, 0.022], b: [0.085, 0.150, 0.035] },
  /* 1 stone    */ { type: 0, pat: 0, a: [0.34, 0.31, 0.27], b: [0.22, 0.21, 0.19] },
  /* 2 wood     */ { type: 0, pat: 2, a: [0.30, 0.16, 0.075] },
  /* 3 siding   */ { type: 0, pat: 3, a: [0.78, 0.66, 0.40] },
  /* 4 chart    */ { type: 0, pat: 4, a: [0.035, 0.035, 0.035] },
  /* 5 wedge    */ { type: 0, pat: 5, a: [0.8, 0.8, 0.8] },
  /* 6 gold     */ { type: 2, pat: 0, a: [1.00, 0.72, 0.30] },
  /* 7 chrome   */ { type: 2, pat: 0, a: [0.58, 0.58, 0.58] },
  /* 8 red      */ { type: 1, pat: 0, a: [0.56, 0.035, 0.03] },
  /* 9 white    */ { type: 0, pat: 0, a: [0.80, 0.80, 0.78] },
  /* 10 glass   */ { type: 3, pat: 0, a: [1, 1, 1] },
  /* 11 black   */ { type: 0, pat: 0, a: [0.035, 0.035, 0.035] },
  /* 12 window  */ { type: 1, pat: 0, a: [0.02, 0.025, 0.03] },
  /* 13 door    */ { type: 1, pat: 0, a: [0.03, 0.12, 0.07] },
  /* 14 trim    */ { type: 0, pat: 0, a: [0.12, 0.12, 0.13] },
  /* 15 fence   */ { type: 0, pat: 8, a: [0.30, 0.26, 0.21] },
  /* 16 soil    */ { type: 0, pat: 7, a: [0.06, 0.04, 0.025] },
  /* 17 leaves  */ { type: 0, pat: 6, a: [0.030, 0.085, 0.018], b: [0.075, 0.15, 0.03] },
  /* 18 bark    */ { type: 0, pat: 9, a: [0.10, 0.07, 0.05] },
  /* 19 red fl. */ { type: 0, pat: 0, a: [0.65, 0.03, 0.04] },
  /* 20 yellow  */ { type: 0, pat: 0, a: [0.85, 0.62, 0.03] },
  /* 21 purple  */ { type: 0, pat: 0, a: [0.25, 0.06, 0.45] },
  /* 22 white f */ { type: 0, pat: 0, a: [0.86, 0.86, 0.83] },
  /* 23 bench   */ { type: 1, pat: 0, a: [0.05, 0.18, 0.45] },
  /* 24 trimW   */ { type: 0, pat: 0, a: [0.85, 0.85, 0.82] },
];
export const MAT = { lawn: 0, stone: 1, wood: 2, siding: 3, chart: 4, wedge: 5, gold: 6, chrome: 7, red: 8, white: 9, glass: 10, black: 11, window: 12, door: 13, trim: 14, fence: 15, soil: 16, leaves: 17, bark: 18, flRed: 19, flYellow: 20, flPurple: 21, flWhite: 22, bench: 23, trimW: 24 };

const B = (min, max, mat) => ({ min, max, mat });
const Sp = (c, r, mat) => ({ c, r, mat });

// chart & wedge geometry (used again by the app to find them in a photograph)
export const CHART = { x0: -0.47, x1: -0.11, y0: 0.75, y1: 1.0, z: -0.145 };
export const WEDGE_CARD = { x0: 0.03, x1: 0.53, y0: 0.75, y1: 0.84, z: -0.305, py0: 0.765, py1: 0.825 };
export const TABLE = { x0: -0.70, x1: 0.70, z0: -0.48, z1: 0.48, top: 0.75 };
export const YARD = { x0: -5.8, x1: 5.8, z0: -1.95, z1: 6.8 };

export const BOXES = [
  B([-0.70, 0.70, -0.48], [0.70, 0.75, 0.48], MAT.wood),           // table top
  B([-0.66, 0.0, -0.44], [-0.61, 0.70, -0.39], MAT.wood),
  B([0.61, 0.0, -0.44], [0.66, 0.70, -0.39], MAT.wood),
  B([-0.66, 0.0, 0.39], [-0.61, 0.70, 0.44], MAT.wood),
  B([0.61, 0.0, 0.39], [0.66, 0.70, 0.44], MAT.wood),
  B([CHART.x0, 0.75, -0.16], [CHART.x1, 1.0, CHART.z], MAT.chart), // colour chart
  B([CHART.x0, 0.75, CHART.z], [CHART.x1, 0.755, -0.10], MAT.black),
  B([WEDGE_CARD.x0, 0.75, -0.32], [WEDGE_CARD.x1, 0.84, WEDGE_CARD.z], MAT.wedge), // grey wedge
  B([-6.2, 0.0, -8.0], [6.2, 3.0, -2.2], MAT.siding),               // house
  B([-6.4, 3.0, -8.2], [6.4, 3.12, -1.95], MAT.trim),               // eave
  B([-3.6, 0.95, -2.21], [-2.2, 2.15, -2.19], MAT.window),           // windows, door
  B([2.3, 0.95, -2.21], [3.7, 2.15, -2.19], MAT.window),
  B([0.95, 0.0, -2.21], [1.85, 2.1, -2.185], MAT.door),
  B([-3.7, 0.88, -2.205], [-2.1, 0.95, -2.12], MAT.trimW),           // sills
  B([2.2, 0.88, -2.205], [3.8, 0.95, -2.12], MAT.trimW),
  B([-6.1, 0.0, -2.2], [-6.0, 1.8, 7.0], MAT.fence),                 // fence
  B([6.0, 0.0, -2.2], [6.1, 1.8, 7.0], MAT.fence),
  B([-6.1, 0.0, 7.0], [6.1, 1.8, 7.1], MAT.fence),
  B([-4.8, 0.0, -2.2], [-1.4, 0.16, -1.55], MAT.soil),               // flower beds
  B([2.0, 0.0, -2.2], [5.4, 0.16, -1.55], MAT.soil),
  B([2.5, 0.42, 3.4], [3.9, 0.47, 3.8], MAT.bench),                  // bench
  B([2.5, 0.47, 3.76], [3.9, 0.85, 3.8], MAT.bench),
  B([2.55, 0.0, 3.45], [2.62, 0.42, 3.75], MAT.black),
  B([3.78, 0.0, 3.45], [3.85, 0.42, 3.75], MAT.black),
  B([-3.68, 0.0, 3.32], [-3.42, 2.3, 3.58], MAT.bark),               // tree trunks
  B([4.52, 0.0, -0.33], [4.76, 2.1, -0.09], MAT.bark),
];

function canopy(cx, cy, cz, s, seed) {
  const out = []; let a = seed;
  const r = () => { a = (a * 16807) % 2147483647; return a / 2147483647; };
  out.push(Sp([cx, cy, cz], 1.0 * s, MAT.leaves));
  for (let i = 0; i < 5; i++) { const t = i / 5 * 6.283 + r(); out.push(Sp([cx + Math.cos(t) * 0.75 * s, cy + (r() - 0.3) * 0.6 * s, cz + Math.sin(t) * 0.75 * s], (0.55 + 0.25 * r()) * s, MAT.leaves)); }
  return out;
}
function flowers(x0, x1, z0, z1, n, seed) {
  const out = []; let a = seed;
  const r = () => { a = (a * 16807) % 2147483647; return a / 2147483647; };
  const cols = [MAT.flRed, MAT.flYellow, MAT.flPurple, MAT.flWhite];
  for (let i = 0; i < n; i++) { const rad = 0.09 + 0.06 * r(); out.push(Sp([x0 + (x1 - x0) * (i + 0.2 + 0.6 * r()) / n, 0.16 + rad * 0.85, z0 + (z1 - z0) * (0.25 + 0.5 * r())], rad, cols[Math.floor(r() * 4)])); }
  return out;
}
export const SPHERES = [
  Sp([0.02, 0.82, 0.05], 0.07, MAT.gold),
  Sp([0.24, 0.805, 0.18], 0.055, MAT.chrome),
  Sp([-0.20, 0.81, 0.20], 0.06, MAT.red),
  Sp([0.42, 0.80, -0.06], 0.05, MAT.white),
  Sp([-0.42, 0.81, 0.18], 0.06, MAT.glass),
  ...canopy(-3.55, 2.9, 3.45, 1.0, 11),
  ...canopy(4.64, 2.6, -0.21, 0.85, 29),
  ...flowers(-4.7, -1.5, -2.15, -1.6, 7, 5),
  ...flowers(2.1, 5.3, -2.15, -1.6, 7, 17),
];
if (SPHERES.length > 32 || BOXES.length > 32) throw new Error('scene too large for the shader');

// ---------- JS ray caster (same geometry) ----------
export function raycast(ro, rd, maxT = 1e9) {
  let best = maxT, mat = -1, n = null;
  if (rd[1] < 0) { const t = -ro[1] / rd[1]; if (t > 1e-4 && t < best) { best = t; mat = MAT.lawn; n = [0, 1, 0]; } }
  for (const b of BOXES) {
    let tn = -Infinity, tf = Infinity, ax = -1;
    for (let k = 0; k < 3; k++) {
      const inv = 1 / rd[k]; let t0 = (b.min[k] - ro[k]) * inv, t1 = (b.max[k] - ro[k]) * inv; if (t0 > t1) [t0, t1] = [t1, t0];
      if (t0 > tn) { tn = t0; ax = k; } if (t1 < tf) tf = t1;
    }
    if (tn <= tf && tf > 1e-4) { const t = tn > 1e-4 ? tn : tf; if (t < best) { best = t; mat = b.mat; n = [0, 0, 0]; n[ax] = -Math.sign(rd[ax]); } }
  }
  for (const s of SPHERES) {
    const oc = [ro[0] - s.c[0], ro[1] - s.c[1], ro[2] - s.c[2]];
    const b = oc[0] * rd[0] + oc[1] * rd[1] + oc[2] * rd[2], c = oc[0] ** 2 + oc[1] ** 2 + oc[2] ** 2 - s.r * s.r, d = b * b - c;
    if (d < 0) continue; const q = Math.sqrt(d); let t = -b - q; if (t < 1e-4) t = -b + q;
    if (t > 1e-4 && t < best) { best = t; mat = s.mat; }
  }
  return mat < 0 ? null : { t: best, mat, n };
}

// keep the photographer inside the yard and out of solid things
export function collide(p, radius = 0.25) {
  p[0] = Math.max(YARD.x0, Math.min(YARD.x1, p[0])); p[2] = Math.max(YARD.z0, Math.min(YARD.z1, p[2]));
  const solids = BOXES.filter((b) => b.max[1] > 0.3 && b.min[1] < 1.9 && b.mat !== MAT.fence && b.mat !== MAT.siding);
  for (const b of solids) {
    const x0 = b.min[0] - radius, x1 = b.max[0] + radius, z0 = b.min[2] - radius, z1 = b.max[2] + radius;
    if (p[0] > x0 && p[0] < x1 && p[2] > z0 && p[2] < z1) {
      const d = [p[0] - x0, x1 - p[0], p[2] - z0, z1 - p[2]]; const m = Math.min(...d), i = d.indexOf(m);
      if (i === 0) p[0] = x0; else if (i === 1) p[0] = x1; else if (i === 2) p[2] = z0; else p[2] = z1;
    }
  }
  return p;
}

// pack into an RGBA32F texture, width 32: rows 0-1 spheres (c,r)/(mat), 2-3 boxes min/max (+mat),
// 4-5 materials A(+type)/B(+pattern), 6 chart colours
export function packScene(fitSigmoid, srgbDecode, CHECKER) {
  const Wt = 32, Ht = 7, d = new Float32Array(Wt * Ht * 4);
  const set = (row, i, v) => { const o = (row * Wt + i) * 4; for (let k = 0; k < 4; k++) d[o + k] = v[k] ?? 0; };
  SPHERES.forEach((s, i) => { set(0, i, [...s.c, s.r]); set(1, i, [s.mat, 0, 0, 0]); });
  BOXES.forEach((b, i) => { set(2, i, [...b.min, b.mat]); set(3, i, [...b.max, 0]); });
  MATERIALS.forEach((m, i) => { set(4, i, [...fitSigmoid(m.a), m.type]); set(5, i, [...fitSigmoid(m.b || m.a), m.pat]); });
  CHECKER.forEach((c, i) => set(6, i, [...fitSigmoid(c.map((v) => srgbDecode(v / 255))), 0]));
  return { data: d, W: Wt, H: Ht, nS: SPHERES.length, nB: BOXES.length };
}
