import * as S from './spectra.js';
import * as K from './kinetics.js';
import { createTracer, makeCamera, sunDirection, WEDGE } from './tracer.js';
import { DEFAULT_CHEM } from './develop.js';

const W = 768, H = 512, PX_UM = 36000 / W;
const FSTOPS = [2, 2.8, 4, 5.6, 8, 11, 16, 22];
const SHUTTERS = [1 / 4000, 1 / 2000, 1 / 1000, 1 / 500, 1 / 250, 1 / 125, 1 / 60, 1 / 30, 1 / 15, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 8, 15, 30];
const LIGHTS = {
  noon: { elev: 62, az: 30, overcast: 0, turb: 1, label: 'Noon sun' },
  afternoon: { elev: 30, az: 50, overcast: 0, turb: 1.2, label: 'Afternoon' },
  golden: { elev: 5, az: 68, overcast: 0, turb: 1.6, label: 'Golden hour' },
  overcast: { elev: 40, az: 30, overcast: 1, turb: 1, label: 'Overcast' },
};
const STOCKS = {
  ultramax400: { calib: 'data/calib_ultramax400.json', prof: 'data/film_ultramax400.json', note: 'ISO 400, calibrated to Kodak UltraMax 400 datasheet curves.' },
  gold200: { calib: 'data/calib_gold200.json', prof: 'data/film_gold200.json', note: 'ISO 200, calibrated to Kodak Gold 200 datasheet curves.' },
};
const DEV_PRESETS = { pull: { temp: 37.8, time: 150 }, std: { temp: 37.8, time: 195 }, push1: { temp: 37.8, time: 255 }, push2: { temp: 37.8, time: 330 } };

const $ = (id) => document.getElementById(id);
const st = {
  stock: 'ultramax400', light: 'noon', fnumIdx: 5, focus: 1.62, yaw: 0, shutterIdx: 6,
  sppTarget: 160, kin: { ...K.DEFAULT_KIN }, chemX: {}, spread: { halation: [0.045, 0.012, 0.003], baseUm: 125, irradiationUm: [9, 6, 3.5] },
  sunElev: null, sunAz: null, turb: null,
  dev: { temp: 37.8, time: 195, agitation: 'rotary', dilution: 1, bleach: true },
  print: { ref: 'gray', exp: 0, y: 0, m: 0 },
  images: {}, step: 1, maxStep: 1, loupeView: 'dye', loupeAt: null,
};
const data = {};

// ---------------- worker plumbing ----------------
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let pending = null;
worker.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === 'progress') { setBusy(true, m.p, m.what === 'expose' ? 'Absorbing photons, grain by grain…' : 'Simulating latent-image kinetics…'); return; }
  if (m.type === 'devFrame') { onDevFrame(m); return; }
  if (m.type === 'error') { console.error(m.message); showError(m.message); if (pending) { pending.reject(new Error(m.message)); pending = null; } setBusy(false); return; }
  if (pending && m.type === pending.want) { const p = pending; pending = null; p.resolve(m); }
};
function call(type, payload, want, transfer) {
  return new Promise((resolve, reject) => { pending = { want, resolve, reject }; worker.postMessage({ type, ...payload }, transfer || []); });
}
function setBusy(on, p = 0, text = '') {
  $('busy').hidden = !on; $('busyBar').style.width = Math.round(100 * p) + '%'; if (text) $('busyText').textContent = text;
}
function showError(msg) { const d = document.createElement('div'); d.className = 'err'; d.textContent = msg.split('\n')[0]; document.querySelector('.panel').prepend(d); }

// ---------------- data ----------------
async function loadJSON(u) { const r = await fetch(u); if (!r.ok) throw new Error('Could not load ' + u); return r.json(); }
async function loadStock(stock) {
  const s = STOCKS[stock];
  const [calib, prof] = await Promise.all([loadJSON(s.calib), loadJSON(s.prof)]);
  data.calib = calib; data.filmRaw = prof; data.film = S.prepareProfile(prof);
  await call('init', { film: calib, filmProfile: prof, paperProfile: data.paperRaw, lut: Array.from(data.lut) }, 'ready');
  $('stockNote').textContent = s.note;
}

// ---------------- tracer & viewfinder ----------------
let tracer = null, frameCount = 0, traceDirty = true;
function camera() { return makeCamera({ yawDeg: st.yaw, fnum: FSTOPS[st.fnumIdx], focusM: st.focus }); }
function lightParams() {
  const L = LIGHTS[st.light];
  const elev = st.sunElev ?? L.elev, az = st.sunAz ?? L.az, turb = st.turb ?? L.turb;
  const day = S.daylight(elev, { turbidity: turb, overcast: L.overcast });
  return { sensP: data.film.sensP, sun: day.sun, sky: day.sky, sunDir: sunDirection(elev, az), sunOn: L.overcast < 1, skyA: L.overcast ? 0.6 : 1.5, elev, az, day };
}
function resetTrace() {
  if (!tracer) return;
  tracer.setCamera(camera()); tracer.setLight(lightParams()); frameCount = 0; traceDirty = true;
  invalidateFrom(2);
}
function invalidateFrom(step) {
  if (st.maxStep >= step) { st.maxStep = step - 1 || 1; if (step <= 2) { st.images = {}; } updateSteps(); }
}
function loop() {
  if (tracer && st.step === 1 && tracer.spp < st.sppTarget) {
    tracer.render(4); frameCount++;
    if (frameCount % 5 === 1 || tracer.spp >= st.sppTarget) drawViewfinder();
    $('sppOut').textContent = tracer.spp;
    $('sppHint').textContent = tracer.spp >= st.sppTarget ? '· converged enough' : '· light still arriving…';
  }
  requestAnimationFrame(loop);
}
let lastRead = null;
function drawViewfinder() {
  lastRead = tracer.read();
  const { XYZ } = lastRead;
  const Lm = meterLuminance(XYZ);
  const img = new ImageData(W, H), d = img.data, k = 0.18 / Math.max(1e-6, Lm) * 0.9;
  for (let i = 0; i < W * H; i++) {
    const rgb = S.xyzToLinSRGB([XYZ[i * 3] * k, XYZ[i * 3 + 1] * k, XYZ[i * 3 + 2] * k]);
    for (let c = 0; c < 3; c++) { const v = Math.max(0, rgb[c]); d[i * 4 + c] = 255 * S.srgbEncode(v / (1 + v * 0.25) * 1.25); }
    d[i * 4 + 3] = 255;
  }
  st.images.scene = img;
  showImage(img);
}
function meterLuminance(XYZ) { // centre-weighted average luminance, cd/m²
  let s = 0, w = 0;
  for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
    const dx = (x - W / 2) / (W / 2), dy = (y - H / 2) / (H / 2), wt = Math.exp(-(dx * dx + dy * dy) * 1.6);
    s += wt * XYZ[(y * W + x) * 3 + 1]; w += wt;
  }
  return s / w;
}

// ---------------- display ----------------
const view = $('view'), vctx = view.getContext('2d');
function showImage(img, w = W, h = H) {
  if (img instanceof ImageData) { if (view.width !== img.width) { view.width = img.width; view.height = img.height; } vctx.putImageData(img, 0, 0); }
  else { if (view.width !== w) { view.width = w; view.height = h; } vctx.putImageData(new ImageData(new Uint8ClampedArray(img), w, h), 0, 0); }
  drawOverlay();
}
function drawOverlay() {
  const o = $('overlay'); o.innerHTML = '';
  if (st.step === 4 && st.print.ref === 'gray' && st.curView === 'print') marker(grayPatchPx(), 'balance');
  if (st.step === 5 && st.loupeAt) marker([...st.loupeAt, 3], '');
}
function marker([x, y, r], label) {
  const m = document.createElement('div');
  const rad = Math.max(8, r * 1.6);
  Object.assign(m.style, { position: 'absolute', left: (100 * x / W) + '%', top: (100 * y / H) + '%', width: rad * 2 + 'px', height: rad * 2 + 'px', marginLeft: -rad + 'px', marginTop: -rad + 'px', border: '1.5px solid #f3cf72', borderRadius: '50%', boxShadow: '0 0 0 1px rgba(0,0,0,.5)' });
  if (label) { const t = document.createElement('span'); t.textContent = label; Object.assign(t.style, { position: 'absolute', top: '100%', left: '50%', transform: 'translateX(-50%)', fontSize: '11px', color: '#f3cf72', textShadow: '0 1px 2px #000', whiteSpace: 'nowrap' }); m.appendChild(t); }
  $('overlay').appendChild(m);
}
function project(p) {
  const c = camera(); const d = [p[0] - c.pos[0], p[1] - c.pos[1], p[2] - c.pos[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const z = dot(d, c.fwd), fx = dot(d, c.right) / z * c.imgDist, fy = dot(d, c.up) / z * c.imgDist;
  return [Math.round((fx / 0.036 + 0.5) * W), Math.round((0.5 - fy / 0.024) * H)];
}
function grayPatchPx() { const [x, y] = project([-0.26, 0.78125, -0.144]); return [x, y, 3]; }
function wedgePx() { return WEDGE.map((_, i) => { const [x, y] = project([0.03 + (i + 0.5) * 0.5 / 11, 0.795, -0.304]); return [x, y, 2]; }); }

function setView(v) {
  st.curView = v;
  for (const b of document.querySelectorAll('#viewtabs button')) b.classList.toggle('on', b.dataset.view === v);
  const img = st.images[v]; if (img) showImage(img);
  const caps = { print: 'Optical print on colour paper, viewed under D50', negative: 'The processed negative on a light table (D50)', latent: 'Latent image: share of grain area carrying a developable silver speck (R, G, B records)', scene: 'Scene luminance through the viewfinder (no film)' };
  $('caption').textContent = caps[v] || '';
}

// ---------------- steps ----------------
function updateSteps() {
  for (const b of document.querySelectorAll('.steps button')) {
    const n = +b.dataset.step; b.disabled = n > st.maxStep; b.classList.toggle('on', n === st.step); b.classList.toggle('done', n < st.maxStep && n !== st.step);
  }
}
function goStep(n) {
  st.step = n; st.maxStep = Math.max(st.maxStep, n);
  for (const s of document.querySelectorAll('.step')) s.hidden = +s.dataset.step !== n;
  updateSteps();
  $('viewtabs').hidden = n < 3 || !st.images.negative;
  if (n === 1) { st.curView = 'scene'; if (st.images.scene) showImage(st.images.scene); $('caption').textContent = 'Viewfinder: spectral render of the scene'; }
  if (n === 2) { updateMeter(); if (st.images.latent) setView('latent'); else { st.curView = 'scene'; if (st.images.scene) showImage(st.images.scene); } }
  if (n === 3 && st.images.negative) setView('negative');
  if (n === 4) { if (st.images.print) setView('print'); else doPrint(); }
  if (n === 5) { setView(st.images.print ? 'print' : 'negative'); }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ---------------- Step 1 controls ----------------
function seg(id, attr, fn) {
  $(id).addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; for (const x of $(id).children) x.classList.toggle('on', x === b); fn(b.dataset[attr]); });
}
function setSegOn(id, attr, val) { for (const x of $(id).children) x.classList.toggle('on', x.dataset[attr] === String(val)); }
function fmtShutter(t) { return t >= 1 ? t + ' s' : '1/' + Math.round(1 / t); }

function updateMeter() {
  if (!lastRead) return;
  const L = meterLuminance(lastRead.XYZ); const iso = data.calib.iso;
  const c = camera(); const N = FSTOPS[st.fnumIdx] * c.bellows;
  const t = N * N * 12.5 / (L * iso);
  st.meterT = t;
  $('meterEV').textContent = `${L.toFixed(0)} cd/m² · EV ${(Math.log2(L * 100 / 12.5)).toFixed(1)} (ISO 100)`;
  $('meterSays').textContent = `${fmtShutter(snapT(t))} at f/${FSTOPS[st.fnumIdx]}`;
  updateExpComp();
}
function snapT(t) { let best = 0; SHUTTERS.forEach((s, i) => { if (Math.abs(Math.log(s / t)) < Math.abs(Math.log(SHUTTERS[best] / t))) best = i; }); return SHUTTERS[best]; }
function updateExpComp() {
  const t = SHUTTERS[st.shutterIdx]; $('shutterOut').textContent = fmtShutter(t);
  if (st.meterT) { const ev = Math.log2(t / st.meterT); $('expComp').textContent = Math.abs(ev) < 0.17 ? 'As metered.' : `${ev > 0 ? '+' : '−'}${Math.abs(ev).toFixed(1)} stops ${ev > 0 ? 'over' : 'under'} the meter.`; }
}

// ---------------- Step 2: expose ----------------
async function doExpose() {
  if (!lastRead || tracer.spp > lastRead.spp) drawViewfinder();
  const { Q } = lastRead; const c = camera();
  $('doExpose').disabled = true; setBusy(true, 0, 'Absorbing photons, grain by grain…');
  const t0 = performance.now();
  const r = await call('expose', { Q: Q.map((q) => Float32Array.from(q)), W, H, pxUm: PX_UM, shutter: SHUTTERS[st.shutterIdx], fnum: FSTOPS[st.fnumIdx], bellows: c.bellows, spread: st.spread, seed: (Math.random() * 1e9) | 0 }, 'exposed');
  setBusy(false); $('doExpose').disabled = false;
  st.images.latent = new ImageData(new Uint8ClampedArray(r.latent), W, H);
  delete st.images.negative; delete st.images.print;
  st.maxStep = 3; updateSteps(); setView('latent'); $('viewtabs').hidden = true;
  const fmt = (v) => v >= 100 ? v.toFixed(0) : v.toFixed(1);
  $('exposeReadout').hidden = false;
  $('exposeReadout').innerHTML = `<table>
    <tr><td></td><td>red</td><td>green</td><td>blue</td></tr>
    <tr><td>photons/µm² (median)</td>${r.stats.medianA.map((v) => `<td>${fmt(v)}</td>`).join('')}</tr>
    <tr><td>absorbed by a fast grain</td>${r.stats.fastPhotons.map((v) => `<td>${fmt(v)}</td>`).join('')}</tr></table>
    <p class="note" style="margin:8px 0 0">The picture above is invisible on real film: only a few silver atoms per grain. It took ${((performance.now() - t0) / 1000).toFixed(1)} s to decide the fate of every grain.</p>`;
  $('toDevelop').hidden = false;
}

// ---------------- Step 3: develop ----------------
function onDevFrame(m) {
  showImage(m.img, m.w, m.h);
  const mm = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
  $('caption').textContent = `In the developer: ${mm(m.t)} of ${mm(m.total)} at ${st.dev.temp.toFixed(1)} °C. Silver and dye are forming; undeveloped halide is still in the film.`;
  setBusy(true, m.t / m.total, 'Developing…');
}
async function doDevelop() {
  $('doDevelop').disabled = true; $('viewtabs').hidden = true;
  const chem = { ...st.chemX, tempC: st.dev.temp, timeS: st.dev.time, agitation: st.dev.agitation, dilution: st.dev.dilution };
  const r = await call('develop', { chem, bleach: st.dev.bleach }, 'developed');
  setBusy(false); $('doDevelop').disabled = false;
  st.images.negative = new ImageData(new Uint8ClampedArray(r.neg), W, H); delete st.images.print;
  st.maxStep = 4; updateSteps(); $('viewtabs').hidden = false; setView('negative');
  // densitometry of the step wedge and grey patch
  const pts = [...wedgePx(), grayPatchPx()];
  const s = await call('sample', { id: 'wedge', points: pts }, 'sampled');
  st.wedge = s.out.slice(0, WEDGE.length); const g = s.out[WEDGE.length];
  $('devReadout').hidden = false;
  $('devReadout').innerHTML = `<table><tr><td>Status density</td><td>C</td><td>M</td><td>Y</td></tr>
    <tr><td>grey patch</td>${g.dye.map((v) => `<td>${v.toFixed(2)}</td>`).join('')}</tr>
    <tr><td>brightest wedge step</td>${st.wedge[0].dye.map((v) => `<td>${v.toFixed(2)}</td>`).join('')}</tr>
    <tr><td>darkest wedge step</td>${st.wedge[WEDGE.length - 1].dye.map((v) => `<td>${v.toFixed(2)}</td>`).join('')}</tr></table>
    <p class="note" style="margin:8px 0 0">Dye densities above the film base and mask. The Workshop plots the whole wedge against the datasheet curves.</p>`;
  $('toPrint').hidden = false;
  drawHD();
}

// ---------------- Step 4: print ----------------
async function doPrint() {
  if (!st.images.negative) return;
  $('doPrint').disabled = true; setBusy(true, 0.5, 'Exposing paper…');
  const ref = st.print.ref === 'gray' ? { kind: 'region', point: grayPatchPx() } : { kind: 'integral' };
  const r = await call('print', { ref, exposureStops: st.print.exp, extraCC: { y: st.print.y, m: st.print.m, c: 0 } }, 'printed');
  setBusy(false); $('doPrint').disabled = false;
  st.images.print = new ImageData(new Uint8ClampedArray(r.img), W, H);
  $('packOut').textContent = `Y ${r.pack.y + st.print.y}  M ${r.pack.m + st.print.m}  C ${r.pack.c}`;
  st.maxStep = 5; updateSteps(); setView('print'); $('toLoupe').hidden = false;
}

// ---------------- Step 5: loupe ----------------
async function doLoupe(x, y) {
  st.loupeAt = [x, y]; drawOverlay();
  $('loupeCap').textContent = 'Placing grains…';
  const r = await call('loupe', { x, y, view: st.loupeView }, 'loupe');
  const lc = $('loupe'); lc.width = r.N; lc.height = r.N;
  lc.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(r.img), r.N, r.N), 0, 0);
  $('loupeCap').textContent = `${r.sizeUm} µm across · ${r.nGrains.toLocaleString()} crystals ${r.layers === 1 ? 'in the green-sensitive layer' : 'in three layers'} · ${r.nDev.toLocaleString()} developed`;
}
view.addEventListener('click', (e) => {
  if (st.step !== 5) return;
  const rect = view.getBoundingClientRect();
  doLoupe(Math.round((e.clientX - rect.left) / rect.width * W), Math.round((e.clientY - rect.top) / rect.height * H));
});

// ---------------- Workshop ----------------
function slider(container, { key, label, min, max, step, value, fmt = (v) => v, log = false, onChange }) {
  const f = document.createElement('div'); f.className = 'field';
  const id = 'ws_' + key;
  f.innerHTML = `<label for="${id}">${label} <output></output></label><input type="range" id="${id}" min="${min}" max="${max}" step="${step}">`;
  const inp = f.querySelector('input'), out = f.querySelector('output');
  const toV = (x) => log ? Math.pow(10, +x) : +x;
  inp.value = log ? Math.log10(value) : value; out.textContent = fmt(toV(inp.value));
  inp.addEventListener('input', () => { out.textContent = fmt(toV(inp.value)); onChange(toV(inp.value)); });
  container.appendChild(f);
  return { set(v) { inp.value = log ? Math.log10(v) : v; out.textContent = fmt(v); } };
}
const kinSliders = {};
function buildWorkshop() {
  const kc = $('kinCtl'); kc.innerHTML = '';
  const K0 = K.DEFAULT_KIN;
  const kdefs = [
    { key: 'holeTrap', label: 'Hole trapping', min: 0, max: 0.95, step: 0.01, fmt: (v) => v.toFixed(2) },
    { key: 'recomb', label: 'Recombination', min: 0, max: 0.95, step: 0.01, fmt: (v) => v.toFixed(2) },
    { key: 'tau1', label: 'Single-atom lifetime', min: -2.5, max: 1, step: 0.05, log: true, fmt: (v) => v < 1 ? (v * 1000).toFixed(0) + ' ms' : v.toFixed(1) + ' s' },
    { key: 'tauIon', label: 'Ionic step', min: -8, max: -4, step: 0.1, log: true, fmt: (v) => (v * 1e6).toFixed(2) + ' µs' },
    { key: 'dispersity', label: 'Dispersity', min: 0, max: 1, step: 0.01, fmt: (v) => v.toFixed(2) },
    { key: 'nc', label: 'Atoms for latent image', min: 2, max: 7, step: 1, fmt: (v) => v.toFixed(0) },
  ];
  for (const d of kdefs) kinSliders[d.key] = slider(kc, { ...d, value: st.kin[d.key] ?? K0[d.key], onChange: (v) => { st.kin[d.key] = v; } });

  const cc = $('chemCtl'); cc.innerHTML = '';
  const C0 = DEFAULT_CHEM;
  const cdefs = [
    { key: 'Ea', label: 'Activation energy', min: 30e3, max: 90e3, step: 1e3, fmt: (v) => (v / 1000).toFixed(0) + ' kJ/mol' },
    { key: 'diffM2s', label: 'Diffusion', min: -10.5, max: -8.5, step: 0.05, log: true, fmt: (v) => v.toExponential(1) + ' m²/s' },
    { key: 'alphaD', label: 'Developer use', min: 0, max: 1.2, step: 0.02, fmt: (v) => v.toFixed(2) },
    { key: 'alphaB', label: 'Bromide release', min: 0, max: 3, step: 0.05, fmt: (v) => v.toFixed(2) },
    { key: 'dirRelease', label: 'DIR inhibitor', min: 0, max: 1.5, step: 0.02, fmt: (v) => v.toFixed(2) },
    { key: 'dragPxPerS', label: 'Bromide drag', min: 0, max: 3, step: 0.1, fmt: (v) => v.toFixed(1) },
  ];
  for (const d of cdefs) slider(cc, { ...d, value: st.chemX[d.key] ?? C0[d.key], onChange: (v) => { st.chemX[d.key] = v; } });

  const sc = $('spreadCtl'); sc.innerHTML = '';
  slider(sc, { key: 'hal', label: 'Halation (red)', min: 0, max: 0.25, step: 0.005, value: st.spread.halation[0], fmt: (v) => (v * 100).toFixed(1) + ' %', onChange: (v) => { st.spread.halation = [v, v * 0.27, v * 0.07]; } });
  slider(sc, { key: 'base', label: 'Base thickness', min: 60, max: 250, step: 5, value: st.spread.baseUm, fmt: (v) => v + ' µm', onChange: (v) => { st.spread.baseUm = v; } });
  slider(sc, { key: 'irr', label: 'Irradiation', min: 0, max: 3, step: 0.1, value: 1, fmt: (v) => '×' + v.toFixed(1), onChange: (v) => { st.spread.irradiationUm = [9 * v, 6 * v, 3.5 * v]; } });

  const sn = $('sceneCtl'); sn.innerHTML = '';
  const L = LIGHTS[st.light];
  slider(sn, { key: 'elev', label: 'Sun elevation', min: 1, max: 85, step: 1, value: st.sunElev ?? L.elev, fmt: (v) => v + '°', onChange: (v) => { st.sunElev = v; resetTrace(); drawSpec(); } });
  slider(sn, { key: 'az', label: 'Sun azimuth', min: -90, max: 120, step: 1, value: st.sunAz ?? L.az, fmt: (v) => v + '°', onChange: (v) => { st.sunAz = v; resetTrace(); } });
  slider(sn, { key: 'turb', label: 'Haze', min: 0.2, max: 4, step: 0.1, value: st.turb ?? L.turb, fmt: (v) => v.toFixed(1), onChange: (v) => { st.turb = v; resetTrace(); drawSpec(); } });
  slider(sn, { key: 'spp', label: 'Samples per pixel', min: 32, max: 1024, step: 32, value: st.sppTarget, fmt: (v) => v, onChange: (v) => { st.sppTarget = v; } });
  popTable();
}
function popTable() {
  const c = data.calib; const names = ['fast', 'medium', 'slow'], rec = ['Red', 'Green', 'Blue'];
  let h = '<table><tr><th>Sub-layer</th><th>median area µm²</th><th>size spread σ</th><th>absorption η</th><th>silver coverage</th><th>≈ g/m² Ag</th><th>coupler level</th></tr>';
  c.pops.forEach((layer, k) => layer.forEach((p, j) => { h += `<tr><td>${rec[k]} ${names[j]}</td><td>${p.area}</td><td>${p.sigma.toFixed(2)}</td><td>${p.eta.toFixed(3)}</td><td>${p.coverage.toFixed(2)}</td><td>${(p.coverage * 0.45).toFixed(2)}</td><td>${p.yf}</td></tr>`; }));
  h += `</table><p class="note">${c.label} (ISO ${c.iso}). Mid-grey at box speed puts ${c.midA.map((v) => v.toFixed(0)).join(' / ')} photons per µm² (peak-equivalent) on the red / green / blue records. Coverage is µm² of crystal per µm² of film; silver weight assumes 0.12 µm thick tabular crystals.</p>`;
  $('popTable').innerHTML = h;
}

// charts
function chartFrame(cv, { x0, x1, y0, y1, xl, yl, xlog = false, ylog = false, xticks, yticks }) {
  const ctx = cv.getContext('2d'), Wc = cv.width, Hc = cv.height, m = { l: 52, r: 14, t: 12, b: 36 };
  ctx.clearRect(0, 0, Wc, Hc); ctx.font = '12px system-ui'; ctx.fillStyle = '#9b958a'; ctx.strokeStyle = '#34312b';
  const tx = (x) => m.l + ((xlog ? Math.log10(x) : x) - x0) / (x1 - x0) * (Wc - m.l - m.r);
  const ty = (y) => Hc - m.b - ((ylog ? Math.log10(y) : y) - y0) / (y1 - y0) * (Hc - m.t - m.b);
  for (const v of xticks) { const X = m.l + (v - x0) / (x1 - x0) * (Wc - m.l - m.r); ctx.beginPath(); ctx.moveTo(X, m.t); ctx.lineTo(X, Hc - m.b); ctx.stroke(); ctx.textAlign = 'center'; ctx.fillText(xlog ? fmtLog(v) : String(+v.toFixed(2)), X, Hc - m.b + 15); }
  for (const v of yticks) { const Y = Hc - m.b - (v - y0) / (y1 - y0) * (Hc - m.t - m.b); ctx.beginPath(); ctx.moveTo(m.l, Y); ctx.lineTo(Wc - m.r, Y); ctx.stroke(); ctx.textAlign = 'right'; ctx.fillText(ylog ? fmtLog(v) : String(+v.toFixed(2)), m.l - 6, Y + 4); }
  ctx.textAlign = 'center'; ctx.fillText(xl, (m.l + Wc - m.r) / 2, Hc - 6);
  ctx.save(); ctx.translate(13, (m.t + Hc - m.b) / 2); ctx.rotate(-Math.PI / 2); ctx.fillText(yl, 0, 0); ctx.restore();
  return { ctx, tx, ty };
}
function fmtLog(v) { const x = Math.pow(10, v); return x >= 1 ? (x >= 1000 ? x.toExponential(0) : String(+x.toPrecision(2))) : (x >= 0.01 ? String(+x.toPrecision(2)) : x.toExponential(0)); }
const REC = ['#e0584a', '#62b85f', '#5b8fe0'];
function drawHD() {
  const c = data.calib; if (!c) return;
  const { ctx, tx, ty } = chartFrame($('chartHD'), { x0: -2.6, x1: 3.6, y0: 0, y1: 2.2, xl: 'log exposure relative to box-speed mid-grey', yl: 'density over base', xticks: [-2, -1, 0, 1, 2, 3], yticks: [0, 0.5, 1, 1.5, 2] });
  for (let k = 0; k < 3; k++) {
    ctx.strokeStyle = REC[k]; ctx.lineWidth = 1.2; ctx.setLineDash([]); ctx.beginPath();
    c.logE.forEach((x, i) => { const p = [tx(x), ty(c.target[k][i])]; i ? ctx.lineTo(...p) : ctx.moveTo(...p); }); ctx.stroke();
    ctx.setLineDash([5, 4]); ctx.lineWidth = 2; ctx.beginPath();
    c.logE.forEach((x, i) => { const p = [tx(x), ty(c.fitted[k][i])]; i ? ctx.lineTo(...p) : ctx.moveTo(...p); }); ctx.stroke();
    ctx.setLineDash([]);
    if (st.wedge) { ctx.fillStyle = REC[k]; for (const w of st.wedge) { ctx.beginPath(); ctx.arc(tx(w.logE[k]), ty(w.dye[k]), 3.5, 0, 7); ctx.fill(); } }
  }
}
function drawRecip() {
  const rc = K.reciprocityCurve(data.lut);
  const { ctx, tx, ty } = chartFrame($('chartRecip'), { x0: -6, x1: 2, y0: 0, y1: 2, xl: 'exposure time (s)', yl: 'photons for 50% latent', xlog: true, ylog: true, xticks: [-6, -4, -2, 0, 2], yticks: [0, 0.5, 1, 1.5, 2] });
  ctx.strokeStyle = '#e2b03c'; ctx.lineWidth = 2; ctx.beginPath();
  rc.forEach(([T, m], i) => { const p = [tx(T), ty(Math.min(99, m))]; i ? ctx.lineTo(...p) : ctx.moveTo(...p); }); ctx.stroke();
  const t = SHUTTERS[st.shutterIdx]; ctx.strokeStyle = '#ece7dc'; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(tx(t), ty(1)); ctx.lineTo(tx(t), ty(99)); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = '#ece7dc'; ctx.fillText('your shutter', tx(t), ty(80));
}
function drawSpec() {
  if (!data.film) return;
  const { ctx, tx, ty } = chartFrame($('chartSpec'), { x0: 380, x1: 740, y0: 0, y1: 1.6, xl: 'wavelength (nm)', yl: 'relative', xticks: [400, 450, 500, 550, 600, 650, 700], yticks: [0, 0.5, 1, 1.5] });
  const lp = lightParams(); const tot = S.LAMBDA.map((_, i) => lp.day.sun[i] * Math.sin(lp.elev * Math.PI / 180) + lp.day.sky[i] * Math.PI);
  const mx = Math.max(...tot);
  ctx.fillStyle = 'rgba(226,176,60,0.15)'; ctx.beginPath(); ctx.moveTo(tx(380), ty(0));
  S.LAMBDA.forEach((l, i) => { if (l <= 740) ctx.lineTo(tx(l), ty(tot[i] / mx)); }); ctx.lineTo(tx(740), ty(0)); ctx.fill();
  for (let k = 0; k < 3; k++) {
    ctx.strokeStyle = REC[k]; ctx.lineWidth = 2; ctx.beginPath();
    S.LAMBDA.forEach((l, i) => { if (l > 740) return; const p = [tx(l), ty(data.film.sensP[k][i])]; i ? ctx.lineTo(...p) : ctx.moveTo(...p); }); ctx.stroke();
    ctx.setLineDash([4, 3]); ctx.strokeStyle = ['#3fb6c6', '#c64fa0', '#d8c23c'][k]; ctx.beginPath();
    S.LAMBDA.forEach((l, i) => { if (l > 740) return; const p = [tx(l), ty(data.film.dye[k][i])]; i ? ctx.lineTo(...p) : ctx.moveTo(...p); }); ctx.stroke(); ctx.setLineDash([]);
  }
}

// ---------------- wiring ----------------
function wire() {
  for (const b of document.querySelectorAll('.mode')) b.addEventListener('click', () => {
    for (const x of document.querySelectorAll('.mode')) x.classList.toggle('on', x === b);
    const ws = b.dataset.mode === 'workshop'; $('guided').hidden = ws; $('workshop').hidden = !ws;
    if (ws) { drawHD(); drawRecip(); drawSpec(); }
  });
  for (const b of document.querySelectorAll('.steps button')) b.addEventListener('click', () => goStep(+b.dataset.step));
  for (const b of document.querySelectorAll('#viewtabs button')) b.addEventListener('click', () => setView(b.dataset.view));

  seg('lightPreset', 'p', (p) => { st.light = p; st.sunElev = st.sunAz = st.turb = null; resetTrace(); buildWorkshop(); });
  seg('stock', 's', async (s) => { st.stock = s; setBusy(true, 0.3, 'Loading emulsion…'); await loadStock(s); setBusy(false); resetTrace(); buildWorkshop(); drawHD(); drawSpec(); });
  const fnum = $('fnum'), focus = $('focus'), yaw = $('yaw');
  const upd1 = () => { $('fnumOut').textContent = 'f/' + FSTOPS[st.fnumIdx]; $('focusOut').textContent = st.focus.toFixed(2) + ' m'; $('yawOut').textContent = st.yaw + '°'; };
  fnum.addEventListener('input', () => { st.fnumIdx = +fnum.value; upd1(); resetTrace(); });
  focus.addEventListener('input', () => { st.focus = +focus.value; upd1(); resetTrace(); });
  yaw.addEventListener('input', () => { st.yaw = +yaw.value; upd1(); resetTrace(); });
  upd1();
  $('toExpose').addEventListener('click', () => { drawViewfinder(); updateMeter(); st.shutterIdx = SHUTTERS.indexOf(snapT(st.meterT)); $('shutter').value = st.shutterIdx; updateExpComp(); goStep(2); });
  $('shutter').addEventListener('input', () => { st.shutterIdx = +$('shutter').value; updateExpComp(); });
  $('doExpose').addEventListener('click', () => doExpose().catch((e) => { setBusy(false); $('doExpose').disabled = false; showError(e.message); }));
  $('toDevelop').addEventListener('click', () => goStep(3));

  const updDev = () => { $('tempOut').textContent = st.dev.temp.toFixed(1) + ' °C'; const t = st.dev.time; $('dtimeOut').textContent = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; $('temp').value = st.dev.temp; $('dtime').value = st.dev.time; };
  seg('devPreset', 'd', (d) => { Object.assign(st.dev, { temp: DEV_PRESETS[d].temp, time: DEV_PRESETS[d].time }); updDev(); });
  $('temp').addEventListener('input', () => { st.dev.temp = +$('temp').value; updDev(); setSegOn('devPreset', 'd', ''); });
  $('dtime').addEventListener('input', () => { st.dev.time = +$('dtime').value; updDev(); setSegOn('devPreset', 'd', ''); });
  seg('agit', 'a', (a) => { st.dev.agitation = a; });
  seg('dilution', 'v', (v) => { st.dev.dilution = +v; });
  seg('bleach', 'b', (b) => { st.dev.bleach = b === '1'; });
  updDev();
  $('doDevelop').addEventListener('click', () => doDevelop().catch((e) => { setBusy(false); $('doDevelop').disabled = false; showError(e.message); }));
  $('toPrint').addEventListener('click', () => goStep(4));

  const updP = () => { $('pexpOut').textContent = (st.print.exp > 0 ? '+' : '') + st.print.exp.toFixed(1) + ' stops'; $('ccYOut').textContent = (st.print.y > 0 ? '+' : '') + st.print.y; $('ccMOut').textContent = (st.print.m > 0 ? '+' : '') + st.print.m; };
  seg('printRef', 'r', (r) => { st.print.ref = r; doPrint(); });
  for (const [id, key] of [['pexp', 'exp'], ['ccY', 'y'], ['ccM', 'm']]) {
    $(id).addEventListener('input', () => { st.print[key] = +$(id).value; updP(); });
    $(id).addEventListener('change', () => doPrint());
  }
  updP();
  $('doPrint').addEventListener('click', () => doPrint());
  $('download').addEventListener('click', () => { const c = document.createElement('canvas'); c.width = W; c.height = H; c.getContext('2d').putImageData(st.images.print || st.images.negative, 0, 0); c.toBlob((b) => { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'goldinfinity-print.png'; a.click(); }); });
  $('toLoupe').addEventListener('click', () => goStep(5));
  seg('loupeView', 'l', (l) => { st.loupeView = l; if (st.loupeAt) doLoupe(...st.loupeAt); });

  $('rebuildLUT').addEventListener('click', async () => {
    $('rebuildLUT').disabled = true; setBusy(true, 0, 'Simulating latent-image kinetics…');
    const r = await call('buildLUT', { kin: st.kin, trials: 500 }, 'lutBuilt');
    data.lut = Float32Array.from(r.lut); await call('setLUT', { lut: r.lut }, 'lutSet');
    setBusy(false); $('rebuildLUT').disabled = false; drawRecip(); invalidateFrom(2);
  });
  $('resetLUT').addEventListener('click', async () => {
    st.kin = { ...K.DEFAULT_KIN }; data.lut = data.lutCalibrated; await call('setLUT', { lut: Array.from(data.lut) }, 'lutSet');
    buildWorkshop(); drawRecip(); invalidateFrom(2);
  });
}

async function main() {
  view.hidden = false; $('gl').hidden = true;
  try {
    const [lutJ, paper] = await Promise.all([loadJSON('data/lut.json'), loadJSON('data/paper_portra_endura.json')]);
    data.lut = Float32Array.from(lutJ.data); data.lutCalibrated = data.lut; data.paperRaw = paper;
    await loadStock(st.stock);
    tracer = createTracer($('gl'), W, H);
  } catch (e) { showError(e.message); console.error(e); return; }
  wire(); buildWorkshop(); resetTrace(); goStep(1); requestAnimationFrame(loop);
  window.__gi = { st, data, tracer };
}
main();
