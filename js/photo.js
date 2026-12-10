// "Your photo": put a real digital photograph through the simulated film.
//
// A camera keeps three numbers per pixel, not a spectrum, so the light has to be rebuilt.
// Each pixel's colour becomes a smooth spectrum: a mix of three smooth "blue", "green" and
// "red" reflectance bands lit by the scene's light (a black body of chosen colour
// temperature), weighted so the mix has exactly the pixel's colour to a human observer.
// That spectrum then exposes the three emulsion records through their real spectral
// sensitivities. Where film and camera disagree about a colour (metamerism), this picks
// the smoothest spectrum that could have produced it.

import * as S from './spectra.js';
import { decodeRaw, shrink, rawGain, isRaw } from './raw.js';

const $ = (id) => document.getElementById(id);
const M_SRGB2XYZ = [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.0721750, 0.0193339, 0.1191920, 0.9503041];
function mat3mul(A, B) { const C = new Array(9).fill(0); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) C[i * 3 + j] += A[i * 3 + k] * B[k * 3 + j]; return C; }
function inv3(m) {
  const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}
function xyzOfWhite(T) { let X = 0, Y = 0, Z = 0; for (const l of S.LAMBDA) { const e = S.planck(l, T); X += e * S.xbar(l); Y += e * S.ybar(l); Z += e * S.zbar(l); } return [X / Y, 1, Z / Y]; }
function bradford(fromW, toW) {
  const MB = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];
  const cs = (w) => [0, 1, 2].map((r) => MB[r * 3] * w[0] + MB[r * 3 + 1] * w[1] + MB[r * 3 + 2] * w[2]);
  const s = cs(fromW), d = cs(toW);
  return mat3mul(inv3(MB), mat3mul([d[0] / s[0], 0, 0, 0, d[1] / s[1], 0, 0, 0, d[2] / s[2]], MB));
}

// 3x3 matrix: linear sRGB -> photons per µm² (peak-equivalent) for each film record, per lux·s of a white pixel.
// filt (optional, one transmittance per wavelength of S.LAMBDA): a filter on the lens, e.g. the daylight
// conversion filter a tungsten film is shot through outdoors. Light it holds back never reaches the film.
export function uplift(prof, T, filt = null) {
  const L = S.LAMBDA, n = L.length;
  const rb = L.map((l) => 1 / (1 + Math.exp((l - 490) / 13))), rr = L.map((l) => 1 / (1 + Math.exp(-(l - 588) / 13)));
  const rho = [rr, L.map((_, i) => Math.max(0, 1 - rr[i] - rb[i])), rb];
  const ill = L.map((l) => S.planck(l, T));
  const B = rho.map((r) => r.map((v, i) => v * ill[i])); // basis spectral radiances (R, G, B bands)
  const A = new Array(9).fill(0); // XYZ of each basis
  for (let j = 0; j < 3; j++) for (let i = 0; i < n; i++) { const l = L[i]; A[j] += B[j][i] * S.xbar(l); A[3 + j] += B[j][i] * S.ybar(l); A[6 + j] += B[j][i] * S.zbar(l); }
  const Yw = A[3] + A[4] + A[5]; for (let k = 0; k < 9; k++) A[k] /= Yw;
  // camera white -> this light's white (the camera's white balance, undone)
  const P = mat3mul(inv3(A), mat3mul(bradford([0.95047, 1, 1.08883], xyzOfWhite(T)), M_SRGB2XYZ));
  // photons from each basis, for 1 lux·s of the white spectrum
  const white = L.map((_, i) => (B[0][i] + B[1][i] + B[2][i]) / Yw);
  const k = 1 / S.illuminance(white);
  const G = new Array(9).fill(0);
  for (let j = 0; j < 3; j++) for (let i = 0; i < n; i++) {
    const ph = k * B[j][i] / Yw * (L[i] * 1e-9) / (S.H_PLANCK * S.C_LIGHT) * 1e-12 * (filt ? filt[i] : 1);
    for (let r = 0; r < 3; r++) G[r * 3 + j] += ph * prof.sensP[r][i] * S.DL;
  }
  return mat3mul(G, P);
}

// An amber daylight-conversion filter (the kind built into Super 8 cameras for tungsten film): it turns
// 5500 K daylight into the spectrum of 3200 K tungsten light, and costs two thirds of a stop, which is
// what the data sheets' exposure indexes say (500T: 500 under tungsten, 320 in daylight through it).
export function daylightFilter() {
  const L = S.LAMBDA, r = Array.from(L, (l) => S.planck(l, 3200) / S.planck(l, 5500));
  let a = 0, b = 0;
  for (let i = 0; i < L.length; i++) { const y = S.planck(L[i], 5500) * S.ybar(L[i]); a += y * r[i]; b += y; }
  const sc = 0.64 * b / a;
  return Float64Array.from(r, (v) => Math.min(0.92, v * sc));
}

let W = 0, H = 0, img0 = null, raw0 = null, linBuf = null, worker = null, pending = null, cfg = null;
const st = { stock: 'ultramax400', T: 5500, comp: 0, dev: 'std', res: 1152, ref: 'integral', refPt: null, exp: 0, y: 0, m: 0, view: 'print', have: false };
const images = {};
const data = { stocks: {} };

function call(type, payload, want) { return new Promise((res, rej) => { pending = { want, res, rej }; worker.postMessage({ type, ...payload }); }); }
function busy(on, p = 0, t = '') { $('pbusy').hidden = !on; $('pbusyBar').style.width = Math.round(100 * p) + '%'; if (t) $('pbusyText').textContent = t; }

async function loadStock(s) {
  if (!data.stocks[s]) {
    const d = cfg.STOCKS[s];
    const [calib, prof] = await Promise.all([fetch(d.calib).then((r) => r.json()), fetch(d.prof).then((r) => r.json())]);
    data.stocks[s] = { calib, profRaw: prof, prof: S.prepareProfile(prof) };
  }
  const x = data.stocks[s];
  await call('init', { film: x.calib, filmProfile: x.profRaw, paperProfile: cfg.paper, lut: Array.from(cfg.lut) }, 'ready');
  $('pstockNote').textContent = cfg.STOCKS[s].note;
  return x;
}

async function loadFile(file) {
  if (!file) return;
  img0 = raw0 = null;
  if (isRaw(file)) {
    $('pinfo').textContent = `${file.name} · decoding the RAW…`;
    let img; try { img = await decodeRaw(file); } catch (e) { $('pinfo').textContent = `Couldn't decode ${file.name} as a RAW (${e.message}).`; return; }
    raw0 = shrink(img, 3072); raw0.gain = rawGain(raw0.data);
    $('pinfo').textContent = `${file.name} · RAW · ${img.width} × ${img.height}. Highlights above white are kept for the film.`;
  } else {
    let bmp;
    try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch { $('pinfo').textContent = 'This browser cannot open that file. Try a JPEG, PNG or camera RAW.'; return; }
    img0 = bmp; $('pinfo').textContent = `${file.name} · ${bmp.width} × ${bmp.height}`;
  }
  $('pdrop').hidden = true; $('pgo').disabled = false;
  prepare(); show('original');
}
// The picture at the chosen detail, as linear light (linBuf, 3 per pixel; a RAW may go above 1.0)
// and as it shows on screen (images.original).
function prepare() {
  if (raw0) {
    const r = shrink(raw0, st.res); W = r.width; H = r.height;
    const N = W * H, out = new ImageData(W, H), o = out.data; linBuf = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      for (let c = 0; c < 3; c++) { const v = r.data[i * 3 + c] * raw0.gain; linBuf[i * 3 + c] = v; o[i * 4 + c] = Math.round(255 * S.srgbEncode(v)); }
      o[i * 4 + 3] = 255;
    }
    images.original = out;
  } else {
    const long = st.res, sc = Math.min(1, long / Math.max(img0.width, img0.height));
    W = Math.round(img0.width * sc); H = Math.round(img0.height * sc);
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const ctx = c.getContext('2d'); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(img0, 0, 0, W, H);
    images.original = ctx.getImageData(0, 0, W, H);
    const lin = new Float32Array(256); for (let i = 0; i < 256; i++) lin[i] = S.srgbDecode(i / 255);
    const px = images.original.data, N = W * H; linBuf = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) linBuf[i * 3 + c] = lin[px[i * 4 + c]];
  }
  st.have = false; delete images.print; delete images.negative; $('pviewtabs').hidden = true; $('pprint').hidden = true;
}
function show(v) {
  st.view = v; const im = images[v]; if (!im) return;
  const cv = $('pview'); cv.width = im.width; cv.height = im.height; cv.getContext('2d').putImageData(im, 0, 0);
  for (const b of document.querySelectorAll('#pviewtabs button')) b.classList.toggle('on', b.dataset.pv === v);
  $('pcaption').textContent = { print: 'Optical print on colour paper, viewed under D50', negative: 'The processed negative on a light table (D50)', original: 'Your original photo' }[v];
}

async function run() {
  if (!img0 && !raw0) return;
  $('pgo').disabled = true;
  try {
    prepare();
    busy(true, 0.02, 'Loading emulsion…');
    const film = await loadStock(st.stock);
    // linear light from the photo, and the meter reading (centre-weighted mean luminance)
    const N = W * H, L = linBuf;
    let sY = 0, sw = 0;
    for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
      const p = (y * W + x) * 3, Y = 0.2126 * L[p] + 0.7152 * L[p + 1] + 0.0722 * L[p + 2];
      const dx = (x - W / 2) / (W / 2), dy = (y - H / 2) / (H / 2), w = Math.exp(-(dx * dx + dy * dy) * 1.6); sY += w * Y; sw += w;
    }
    const Ym = Math.max(1e-4, sY / sw);
    const Hwhite = S.midgrayH(film.calib.iso) * Math.pow(2, st.comp) / Ym; // lux·s that a white pixel receives
    const Mx = uplift(film.prof, st.T);
    const A = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
    for (let i = 0; i < N; i++) {
      const r = L[i * 3], g = L[i * 3 + 1], b = L[i * 3 + 2];
      for (let k = 0; k < 3; k++) A[k][i] = Math.max(1e-3, Hwhite * (Mx[k * 3] * r + Mx[k * 3 + 1] * g + Mx[k * 3 + 2] * b));
    }
    const pxUm = 36000 / Math.max(W, H);
    busy(true, 0.05, 'Absorbing photons, grain by grain…');
    const ex = await call('expose', { A, W, H, pxUm, shutter: 1 / 125, fnum: 8, bellows: 1, spread: cfg.spread, seed: (Math.random() * 1e9) | 0 }, 'exposed');
    void ex;
    const pre = cfg.DEV_PRESETS[st.dev === 'bypass' ? 'std' : st.dev];
    const chem = { ...cfg.chemX, tempC: pre.temp, timeS: pre.time, agitation: 'rotary', dilution: 1 };
    const dv = await call('develop', { chem, bleach: st.dev !== 'bypass' }, 'developed');
    images.negative = new ImageData(new Uint8ClampedArray(dv.neg), W, H);
    st.have = true; await printIt();
    $('pviewtabs').hidden = false; $('pprint').hidden = false; show('print');
  } catch (e) { $('pinfo').textContent = 'Something went wrong: ' + e.message; console.error(e); }
  busy(false); $('pgo').disabled = false;
}
async function printIt() {
  if (!st.have) return;
  busy(true, 0.6, 'Exposing paper…');
  const ref = st.ref === 'tap' && st.refPt ? { kind: 'region', point: [...st.refPt, 4] } : { kind: 'integral' };
  const r = await call('print', { ref, exposureStops: st.exp, extraCC: { y: st.y, m: st.m, c: 0 } }, 'printed');
  images.print = new ImageData(new Uint8ClampedArray(r.img), W, H);
  busy(false); if (st.view === 'print' || st.view === 'original') show('print');
}
function save(which) {
  const im = images[which]; if (!im) return;
  const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; c.getContext('2d').putImageData(im, 0, 0);
  c.toBlob((b) => { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = `gold-infinity-${cfg.STOCKS[st.stock].name.replace(/\s+/g, '')}-${which}.png`; a.click(); });
}

function seg(id, attr, fn) { $(id).addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; for (const x of $(id).children) x.classList.toggle('on', x === b); fn(b.dataset[attr]); }); }

// hand a file over from the lab
export function loadPhoto(file, stock) {
  if (stock && cfg.STOCKS[stock]) { st.stock = stock; for (const b of $('pstock').children) b.classList.toggle('on', b.dataset.s === stock); $('pstockNote').textContent = cfg.STOCKS[stock].note; }
  return loadFile(file);
}

export function initPhoto(c) {
  cfg = c;
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (ev) => {
    const m = ev.data;
    if (m.type === 'progress') { busy(true, 0.05 + 0.3 * m.p, 'Absorbing photons, grain by grain…'); return; }
    if (m.type === 'devFrame') {
      const cv = $('pview'); cv.width = m.w; cv.height = m.h; cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(m.img), m.w, m.h), 0, 0);
      const mm = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
      $('pcaption').textContent = `In the developer: ${mm(m.t)} of ${mm(m.total)}`; busy(true, 0.35 + 0.25 * m.t / m.total, 'Developing…'); return;
    }
    if (m.type === 'error') { if (pending) { pending.rej(new Error(m.message.split('\n')[0])); pending = null; } return; }
    if (pending && m.type === pending.want) { const p = pending; pending = null; p.res(m); }
  };
  $('pstockNote').textContent = cfg.STOCKS[st.stock].note;
  $('pfile').addEventListener('change', (e) => loadFile(e.target.files[0]));
  const fr = $('pframe');
  fr.addEventListener('dragover', (e) => { e.preventDefault(); $('pdrop').classList.add('over'); });
  fr.addEventListener('dragleave', () => $('pdrop').classList.remove('over'));
  fr.addEventListener('drop', (e) => { e.preventDefault(); $('pdrop').classList.remove('over'); loadFile(e.dataTransfer.files[0]); });
  seg('pstock', 's', (s) => { st.stock = s; $('pstockNote').textContent = cfg.STOCKS[s].note; });
  seg('plight', 't', (t) => { st.T = +t; });
  seg('pdev', 'd', (d) => { st.dev = d; });
  seg('pres', 'r', (r) => { st.res = +r; if (img0 || raw0) { prepare(); show('original'); } });
  seg('pref', 'r', (r) => { st.ref = r; if (r === 'integral') printIt(); else $('pcaption').textContent = 'Tap something that should be neutral grey or white.'; });
  for (const b of document.querySelectorAll('#pviewtabs button')) b.addEventListener('click', () => show(b.dataset.pv));
  const upd = () => {
    $('pcompOut').textContent = (st.comp > 0 ? '+' : st.comp < 0 ? '−' : '') + Math.abs(st.comp).toFixed(1).replace('.0', '') + ' stops';
    $('ppexpOut').textContent = (st.exp > 0 ? '+' : '') + st.exp.toFixed(1) + ' stops';
    $('pccYOut').textContent = (st.y > 0 ? '+' : '') + st.y; $('pccMOut').textContent = (st.m > 0 ? '+' : '') + st.m;
  };
  $('pcomp').addEventListener('input', () => { st.comp = Math.round(+$('pcomp').value * 3) / 3; upd(); });
  for (const [id, key] of [['ppexp', 'exp'], ['pccY', 'y'], ['pccM', 'm']]) {
    $(id).addEventListener('input', () => { st[key] = +$(id).value; upd(); });
    $(id).addEventListener('change', () => printIt());
  }
  upd();
  $('pgo').addEventListener('click', run);
  $('psave').addEventListener('click', () => save('print'));
  $('psaveNeg').addEventListener('click', () => save('negative'));
  $('pview').addEventListener('click', async (e) => {
    if (!st.have) return;
    const r = $('pview').getBoundingClientRect();
    const x = Math.round((e.clientX - r.left) / r.width * W), y = Math.round((e.clientY - r.top) / r.height * H);
    if (st.ref === 'tap') { st.refPt = [x, y]; await printIt(); return; }
    $('ploupeCap').textContent = 'Placing grains…';
    const L = await call('loupe', { x, y, view: 'dye' }, 'loupe');
    const lc = $('ploupe'); lc.width = L.N; lc.height = L.N; lc.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(L.img), L.N, L.N), 0, 0);
    $('ploupeCap').textContent = `${L.sizeUm} µm across · ${L.nGrains.toLocaleString()} crystals · ${L.nDev.toLocaleString()} developed`;
  });
}
