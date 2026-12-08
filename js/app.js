import * as S from './spectra.js';
import * as K from './kinetics.js';
import { createTracer, makeCamera, sunDirection, pixelRay, projectPoint, WEDGE } from './tracer.js';
import { DEFAULT_CHEM } from './develop.js';
import { raycast, collide, CHART, WEDGE_CARD } from './scene.js';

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
  gold200: { calib: 'data/calib_gold200.json', prof: 'data/film_gold200.json', note: 'Gold 200, ISO 200: calibrated to Kodak Gold 200 datasheet curves (E-7022).' },
  ultramax400: { calib: 'data/calib_ultramax400.json', prof: 'data/film_ultramax400.json', note: 'Gold 400 line, ISO 400: Kodak "GC", sold today as UltraMax 400; calibrated to its datasheet curves (E-7023).' },
  ultramax800: { calib: 'data/calib_ultramax800.json', prof: 'data/film_ultramax800.json', note: 'Gold 800 line, ISO 800: Kodak Ultra Max 800 (E-7024, 2007); curves taken from the datasheet\'s vector graphics.' },
};
const DEV_PRESETS = { pull: { temp: 37.8, time: 150 }, std: { temp: 37.8, time: 195 }, push1: { temp: 37.8, time: 255 }, push2: { temp: 37.8, time: 330 } };
const ROLL_LEN = 36;

const $ = (id) => document.getElementById(id);
const st = {
  stock: 'ultramax400', light: 'noon', fnumIdx: 5, focal: 0.05, comp: 0, mode: 'lab', shutterIdx: 6,
  pos: [0, 1.46, 1.48], yaw: 0, pitch: -24, focus: 1.62, focusLock: false, afUV: [0.5, 0.5],
  sppTarget: 192, kin: { ...K.DEFAULT_KIN }, chemX: {}, spread: { halation: [0.045, 0.012, 0.003], baseUm: 125, irradiationUm: [9, 6, 3.5] },
  sunElev: null, sunAz: null, turb: null,
  dev: { temp: 37.8, time: 195, agitation: 'rotary', dilution: 1, bleach: true },
  print: { ref: 'gray', exp: 0, y: 0, m: 0 },
  images: {}, step: 1, maxStep: 1, loupeView: 'dye', loupeAt: null,
  meterL: null, capturing: false, shot: null, roll: [], viewing: null,
};
const data = {};

// ---------------- worker plumbing ----------------
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let pending = null, quietJob = false;
worker.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === 'progress') { if (!quietJob) setBusy(true, m.p, m.what === 'expose' ? 'Absorbing photons, grain by grain…' : 'Simulating latent-image kinetics…'); return; }
  if (m.type === 'devFrame') { onDevFrame(m); return; }
  if (m.type === 'error') { console.error(m.message); showError(m.message); if (pending) { pending.reject(new Error(m.message)); pending = null; } setBusy(false); return; }
  if (pending && m.type === pending.want) { const p = pending; pending = null; p.resolve(m); }
};
function rawCall(type, payload, want, transfer) {
  return new Promise((resolve, reject) => { pending = { want, resolve, reject }; worker.postMessage({ type, ...payload }, transfer || []); });
}
// one job at a time in the darkroom: the lab and you share the worker
let jobs = Promise.resolve();
function enqueue(fn) { const p = jobs.then(fn); jobs = p.catch((e) => { console.error(e); }); return p; }
function call(type, payload, want, transfer) { return enqueue(() => rawCall(type, payload, want, transfer)); }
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

// ---------------- camera, light, viewfinder ----------------
let tracer = null;
function camera() { return makeCamera({ pos: st.pos, yawDeg: st.yaw, pitchDeg: st.pitch, focal: st.focal, fnum: FSTOPS[st.fnumIdx], focusM: st.focus }); }
function lightParams() {
  const L = LIGHTS[st.light];
  const elev = st.sunElev ?? L.elev, az = st.sunAz ?? L.az, turb = st.turb ?? L.turb;
  const day = S.daylight(elev, { turbidity: turb, overcast: L.overcast });
  return { sensP: data.film.sensP, sun: day.sun, sky: day.sky, sunDir: sunDirection(elev, az), sunOn: L.overcast < 1, skyA: L.overcast ? 0.6 : 1.5, elev, az, day };
}
let lastMove = 0;
function cameraChanged() { if (tracer) tracer.setCamera(camera()); lastMove = performance.now(); }
function resetTrace() {
  if (!tracer) return;
  tracer.setLight(lightParams()); tracer.setCamera(camera()); st.meterL = null;
}
function invalidateFrom(step) {
  if (st.maxStep >= step) { st.maxStep = step - 1 || 1; updateSteps(); }
}
// autofocus: distance along the optical axis to whatever is under the AF point
function autofocus() {
  const cam = makeCamera({ pos: st.pos, yawDeg: st.yaw, pitchDeg: st.pitch, focal: st.focal, fnum: 8, focusM: 3 });
  const d = pixelRay(cam, st.afUV[0], st.afUV[1]);
  const h = raycast(cam.pos, d, 200);
  const z = h ? h.t * (d[0] * cam.fwd[0] + d[1] * cam.fwd[1] + d[2] * cam.fwd[2]) : 60;
  st.focus = Math.max(0.35, Math.min(60, z));
  $('focusOut').textContent = (st.focus >= 30 ? '∞' : st.focus.toFixed(2) + ' m') + (st.focusLock ? ' · locked' : '');
  const af = $('af'); af.style.left = (100 * st.afUV[0]) + '%'; af.style.top = (100 * st.afUV[1]) + '%'; af.classList.toggle('locked', st.focusLock);
}

// movement input
const keys = new Set();
let joy = null, drag = null, lastT = performance.now(), meterTick = 0;
function moveStep(dt) {
  if (st.capturing || st.step !== 1 || st.viewing !== null) return false;
  let f = 0, r = 0, u = 0;
  if (keys.has('w') || keys.has('arrowup')) f += 1; if (keys.has('s') || keys.has('arrowdown')) f -= 1;
  if (keys.has('d') || keys.has('arrowright')) r += 1; if (keys.has('a') || keys.has('arrowleft')) r -= 1;
  if (keys.has('e')) u += 1; if (keys.has('q')) u -= 1;
  if (joy) { f += -joy.y; r += joy.x; }
  if (!f && !r && !u) return false;
  const sp = (keys.has('shift') ? 2.6 : 1.3) * dt, yaw = st.yaw * Math.PI / 180;
  st.pos[0] += (Math.sin(yaw) * f + Math.cos(yaw) * r) * sp;
  st.pos[2] += (-Math.cos(yaw) * f + Math.sin(yaw) * r) * sp;
  st.pos[1] = Math.max(0.25, Math.min(2.1, st.pos[1] + u * 0.8 * dt));
  collide(st.pos);
  return true;
}
function loop(now) {
  const dt = Math.min(0.1, (now - lastT) / 1000); lastT = now;
  if (tracer && st.step === 1 && st.viewing === null && !$('guided').hidden) {
    if (moveStep(dt)) { if (!st.focusLock) autofocus(); cameraChanged(); }
    const moving = now - lastMove < 120;
    if (st.capturing || tracer.spp < 512) tracer.render(moving ? 1 : 4);
    // light meter: read the accumulated scene every so often while still
    if (!moving && tracer.spp >= 16 && (++meterTick % 45 === 0 || st.meterL === null)) { const r = tracer.read(); st.meterL = meterLuminance(r.XYZ); updateLiveMeter(); }
    tracer.display(st.meterL ? 0.18 / st.meterL * 0.9 : 1e-3);
    if (st.capturing) {
      $('holdN').textContent = `${Math.min(tracer.spp, st.sppTarget)}/${st.sppTarget}`;
      if (tracer.spp >= st.sppTarget) finishCapture();
    }
  }
  requestAnimationFrame(loop);
}
function meterLuminance(XYZ) { // centre-weighted average luminance, cd/m²
  let s = 0, w = 0;
  for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
    const dx = (x - W / 2) / (W / 2), dy = (y - H / 2) / (H / 2), wt = Math.exp(-(dx * dx + dy * dy) * 1.6);
    s += wt * XYZ[(y * W + x) * 3 + 1]; w += wt;
  }
  return s / w;
}
function meteredShutter(L, cam) { // aperture priority, ISO 2720 K = 12.5, TTL so bellows counts
  const N = cam.fnum * cam.bellows; return N * N * 12.5 / (L * data.calib.iso) * Math.pow(2, st.comp);
}
function updateLiveMeter() {
  if (!st.meterL) return;
  const t = meteredShutter(st.meterL, camera()), ts = snapT(t);
  const clip = t < SHUTTERS[0] * 0.75 ? ' (fastest speed: overexposed)' : t > 30 * 1.4 ? ' (longest speed: underexposed)' : '';
  $('liveMeter').textContent = `EV ${Math.log2(st.meterL * 100 / 12.5).toFixed(1)} · ${fmtShutter(ts)} at f/${FSTOPS[st.fnumIdx]}${clip}`;
}

// ---------------- taking the picture ----------------
function startCapture() {
  if (st.capturing || !tracer) return;
  if (st.roll.length >= ROLL_LEN && st.mode === 'lab') { $('labStatus').textContent = 'Roll finished: load a new roll'; return; }
  st.capturing = true; tracer.setCamera(camera());
  $('hold').hidden = false; $('shutterBtn').disabled = true; $('shoot').disabled = true;
}
function finishCapture() {
  st.capturing = false; $('hold').hidden = true; $('shutterBtn').disabled = false; $('shoot').disabled = false;
  const read = tracer.read(); const cam = camera();
  const L = meterLuminance(read.XYZ); st.meterL = L;
  const t = meteredShutter(L, cam); const shutter = snapT(Math.max(SHUTTERS[0], Math.min(30, t)));
  st.shot = { read, cam, L, shutter, light: st.light, stock: st.stock, id: Date.now() };
  $('frame').classList.remove('flash'); void $('frame').offsetWidth; $('frame').classList.add('flash');
  // a clean scene picture for the darkroom's "Scene" view
  const img = new ImageData(W, H), d = img.data, k = 0.18 / L * 0.9;
  for (let i = 0; i < W * H; i++) {
    const rgb = S.xyzToLinSRGB([read.XYZ[i * 3] * k, read.XYZ[i * 3 + 1] * k, read.XYZ[i * 3 + 2] * k]);
    for (let c = 0; c < 3; c++) { const v = Math.max(0, rgb[c]); d[i * 4 + c] = 255 * S.srgbEncode(v / (1 + v * 0.25) * 1.25); }
    d[i * 4 + 3] = 255;
  }
  st.shot.sceneImg = img;
  if (st.mode === 'lab') { st.images = {}; st.maxStep = 1; updateSteps(); labProcess(st.shot); }
  else {
    st.images = { scene: img }; st.shutterIdx = SHUTTERS.indexOf(shutter); $('shutter').value = st.shutterIdx;
    st.maxStep = 2; goStep(2);
  }
}

// ---------------- the roll ----------------
let labCount = 0;
function toURL(imgData, w = W, h = H, scale = 1) {
  const c = document.createElement('canvas'); c.width = w * scale; c.height = h * scale;
  const tmp = document.createElement('canvas'); tmp.width = w; tmp.height = h; tmp.getContext('2d').putImageData(imgData, 0, 0);
  c.getContext('2d').drawImage(tmp, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob((b) => res(URL.createObjectURL(b)), 'image/jpeg', 0.92));
}
function labProcess(shot) {
  const n = st.roll.length + 1;
  const entry = { n, pending: true, shot: { cam: shot.cam, shutter: shot.shutter, light: shot.light, stock: shot.stock } };
  st.roll.push(entry); renderRoll();
  labCount++; updateLabStatus();
  const Q = shot.read.Q.map((q) => Float32Array.from(q));
  enqueue(async () => {
    quietJob = true;
    try {
      await rawCall('expose', { Q, W, H, pxUm: PX_UM, shutter: shot.shutter, fnum: shot.cam.fnum, bellows: shot.cam.bellows, spread: st.spread, seed: (Math.random() * 1e9) | 0 }, 'exposed');
      const chem = { ...st.chemX, tempC: 37.8, timeS: 195, agitation: 'rotary', dilution: 1 };
      const dv = await rawCall('develop', { chem, bleach: true, quiet: true }, 'developed');
      const gp = grayPatchPx(shot.cam);
      const pr = await rawCall('print', { ref: gp ? { kind: 'region', point: gp } : { kind: 'integral' }, exposureStops: 0, extraCC: { y: 0, m: 0, c: 0 } }, 'printed');
      entry.print = await toURL(new ImageData(new Uint8ClampedArray(pr.img), W, H));
      entry.neg = await toURL(new ImageData(new Uint8ClampedArray(dv.neg), W, H));
      entry.pending = false;
    } finally { quietJob = false; labCount--; updateLabStatus(); renderRoll(); }
  });
}
function addDarkroomToRoll() {
  if (!st.images.print || !st.shot) return;
  const prev = st.roll.find((e) => e.shotId === st.shot.id);
  const entry = prev || { n: st.roll.length + 1, shotId: st.shot.id, shot: { cam: st.shot.cam, shutter: SHUTTERS[st.shutterIdx], light: st.shot.light, stock: st.shot.stock } };
  if (!prev) st.roll.push(entry);
  Promise.all([toURL(st.images.print), toURL(st.images.negative)]).then(([p, n]) => { entry.print = p; entry.neg = n; entry.darkroom = true; renderRoll(); });
}
function updateLabStatus() { $('labStatus').textContent = labCount ? `in the lab: ${labCount} frame${labCount > 1 ? 's' : ''}…` : ''; }
function renderRoll() {
  const strip = $('strip'); strip.innerHTML = '';
  $('rollCount').textContent = st.roll.length ? `Roll · ${st.roll.length} of ${ROLL_LEN} · ${STOCKS[st.stock] ? data.calib.label : ''}` : 'Roll · no pictures yet';
  $('newRoll').hidden = !st.roll.length;
  for (const e of st.roll) {
    const f = document.createElement('figure'); f.className = (e.pending ? 'pending' : '') + (st.viewing === e.n ? ' on' : '');
    const img = document.createElement('img'); img.alt = 'Frame ' + e.n;
    img.src = e.print || (e === st.roll[st.roll.length - 1] && st.shot && st.shot.sceneImg ? '' : '');
    if (!e.print) { img.style.width = '108px'; img.style.background = '#1a120a'; }
    const cap = document.createElement('figcaption'); cap.textContent = e.pending ? `${e.n} · developing` : String(e.n);
    f.append(img, cap);
    if (!e.pending && e.print) f.addEventListener('click', () => openViewer(e.n));
    strip.appendChild(f);
  }
  strip.scrollLeft = strip.scrollWidth;
}
function openViewer(n, which = 'print') {
  const e = st.roll.find((x) => x.n === n); if (!e) return;
  st.viewing = n; st.viewWhich = which;
  if (st.step !== 1) goStep(1);
  $('gl').hidden = true; view.hidden = false; $('vf').hidden = true; $('viewer').hidden = false; $('viewtabs').hidden = false;
  for (const b of document.querySelectorAll('#viewtabs button')) { b.hidden = !['print', 'negative'].includes(b.dataset.view); b.classList.toggle('on', b.dataset.view === which); }
  const im = new Image(); im.onload = () => { view.width = W; view.height = H; vctx.drawImage(im, 0, 0, W, H); }; im.src = which === 'print' ? e.print : e.neg;
  const s = e.shot; const fl = Math.round(s.cam.focal * 1000);
  $('viewerInfo').textContent = `Frame ${e.n} · ${fl} mm · f/${s.cam.fnum} · ${fmtShutter(s.shutter)} · ${LIGHTS[s.light].label}${e.darkroom ? ' · darkroom print' : ''}`;
  $('caption').textContent = which === 'print' ? 'Optical print on colour paper, viewed under D50' : 'The processed negative on a light table (D50)';
  renderRoll();
}
function closeViewer() {
  st.viewing = null; $('viewer').hidden = true; $('viewtabs').hidden = true;
  for (const b of document.querySelectorAll('#viewtabs button')) b.hidden = false;
  goStep(1); renderRoll();
}

// ---------------- darkroom display ----------------
const view = $('view'), vctx = view.getContext('2d');
function showImage(img, w = W, h = H) {
  if (img instanceof ImageData) { if (view.width !== img.width) { view.width = img.width; view.height = img.height; } vctx.putImageData(img, 0, 0); }
  else { if (view.width !== w) { view.width = w; view.height = h; } vctx.putImageData(new ImageData(new Uint8ClampedArray(img), w, h), 0, 0); }
  drawOverlay();
}
function drawOverlay() {
  const o = $('overlay'); o.innerHTML = '';
  const gp = st.shot && grayPatchPx(st.shot.cam);
  if (st.step === 4 && st.print.ref === 'gray' && st.curView === 'print' && gp) marker(gp, 'balance');
  if (st.step === 5 && st.loupeAt) marker([...st.loupeAt, 3], '');
}
function marker([x, y, r], label) {
  const m = document.createElement('div');
  const rad = Math.max(8, r * 1.6);
  Object.assign(m.style, { position: 'absolute', left: (100 * x / W) + '%', top: (100 * y / H) + '%', width: rad * 2 + 'px', height: rad * 2 + 'px', marginLeft: -rad + 'px', marginTop: -rad + 'px', border: '1.5px solid #f3cf72', borderRadius: '50%', boxShadow: '0 0 0 1px rgba(0,0,0,.5)' });
  if (label) { const t = document.createElement('span'); t.textContent = label; Object.assign(t.style, { position: 'absolute', top: '100%', left: '50%', transform: 'translateX(-50%)', fontSize: '11px', color: '#f3cf72', textShadow: '0 1px 2px #000', whiteSpace: 'nowrap' }); m.appendChild(t); }
  $('overlay').appendChild(m);
}
// is a world point visible in this photograph? (in frame and not hidden behind something)
function visiblePx(cam, p, margin = 4) {
  const q = projectPoint(cam, p, W, H); if (!q) return null;
  if (q[0] < margin || q[0] > W - margin || q[1] < margin || q[1] > H - margin) return null;
  const d = [p[0] - cam.pos[0], p[1] - cam.pos[1], p[2] - cam.pos[2]], L = Math.hypot(...d);
  const h = raycast(cam.pos, d.map((x) => x / L), L - 0.01);
  if (h) return null;
  return [Math.round(q[0]), Math.round(q[1])];
}
function grayPatchPx(cam) {
  if (!cam) return null;
  const p = [CHART.x0 + 3.5 / 6 * (CHART.x1 - CHART.x0), CHART.y0 + (CHART.y1 - CHART.y0) * (1 - 3.5 / 4), CHART.z + 0.002];
  const q = visiblePx(cam, p); if (!q) return null;
  // patch must be big enough in the frame to average over
  const q2 = projectPoint(cam, [p[0] + 0.02, p[1], p[2]], W, H);
  const r = Math.floor(Math.abs(q2[0] - q[0]) * 0.8);
  return r >= 1 ? [q[0], q[1], Math.min(6, r)] : null;
}
function wedgePx(cam) {
  const pts = WEDGE.map((_, i) => visiblePx(cam, [WEDGE_CARD.x0 + (i + 0.5) * (WEDGE_CARD.x1 - WEDGE_CARD.x0) / 11, (WEDGE_CARD.py0 + WEDGE_CARD.py1) / 2, WEDGE_CARD.z + 0.002]));
  return pts.every(Boolean) ? pts.map((q) => [q[0], q[1], 1]) : null;
}

function setView(v) {
  st.curView = v;
  for (const b of document.querySelectorAll('#viewtabs button')) b.classList.toggle('on', b.dataset.view === v);
  if (st.viewing !== null) { openViewer(st.viewing, v); return; }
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
  const live = n === 1 && st.viewing === null;
  $('gl').hidden = !live; view.hidden = live; $('vf').hidden = !live;
  if (n !== 1 && st.viewing !== null) { st.viewing = null; $('viewer').hidden = true; for (const b of document.querySelectorAll('#viewtabs button')) b.hidden = false; }
  $('viewtabs').hidden = st.viewing === null && (n < 3 || !st.images.negative);
  $('overlay').innerHTML = '';
  if (live) { $('caption').textContent = 'Viewfinder: the spectral path tracer, live'; if (tracer) tracer.setCamera(camera()); }
  if (n === 2) { updateMeter(); if (st.images.latent) setView('latent'); else { st.curView = 'scene'; if (st.images.scene) showImage(st.images.scene); $('caption').textContent = 'Your framed picture, before any film is involved'; } }
  if (n === 3 && st.images.negative) setView('negative');
  if (n === 4) { if (st.images.print) setView('print'); else doPrint(); }
  if (n === 5) { setView(st.images.print ? 'print' : 'negative'); }
}

// ---------------- controls ----------------
function seg(id, attr, fn) {
  $(id).addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; for (const x of $(id).children) x.classList.toggle('on', x === b); fn(b.dataset[attr]); });
}
function setSegOn(id, attr, val) { for (const x of $(id).children) x.classList.toggle('on', x.dataset[attr] === String(val)); }
function fmtShutter(t) { return t >= 1 ? t + ' s' : '1/' + Math.round(1 / t); }

function updateMeter() {
  if (!st.shot) return;
  const L = st.shot.L, c = st.shot.cam;
  const N = c.fnum * c.bellows;
  st.meterT = N * N * 12.5 / (L * data.calib.iso);
  $('meterEV').textContent = `${L.toFixed(0)} cd/m² · EV ${(Math.log2(L * 100 / 12.5)).toFixed(1)} (ISO 100)`;
  $('meterSays').textContent = `${fmtShutter(snapT(st.meterT))} at f/${c.fnum}`;
  updateExpComp();
}
function snapT(t) { let best = 0; SHUTTERS.forEach((s, i) => { if (Math.abs(Math.log(s / t)) < Math.abs(Math.log(SHUTTERS[best] / t))) best = i; }); return SHUTTERS[best]; }
function updateExpComp() {
  const t = SHUTTERS[st.shutterIdx]; $('shutterOut').textContent = fmtShutter(t);
  if (st.meterT) { const ev = Math.log2(t / st.meterT); $('expComp').textContent = Math.abs(ev) < 0.17 ? 'As metered.' : `${ev > 0 ? '+' : '−'}${Math.abs(ev).toFixed(1)} stops ${ev > 0 ? 'over' : 'under'} the meter.`; }
}

// ---------------- Step 2: expose ----------------
async function doExpose() {
  const { Q } = st.shot.read; const c = st.shot.cam;
  $('doExpose').disabled = true; setBusy(true, 0, 'Absorbing photons, grain by grain…');
  const t0 = performance.now();
  const r = await call('expose', { Q: Q.map((q) => Float32Array.from(q)), W, H, pxUm: PX_UM, shutter: SHUTTERS[st.shutterIdx], fnum: c.fnum, bellows: c.bellows, spread: st.spread, seed: (Math.random() * 1e9) | 0 }, 'exposed');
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
  const wp = wedgePx(st.shot.cam), gp = grayPatchPx(st.shot.cam);
  const pts = [...(wp || []), ...(gp ? [gp] : []), [W >> 1, H >> 1, 6]];
  const s = await call('sample', { id: 'wedge', points: pts }, 'sampled');
  st.wedge = wp ? s.out.slice(0, WEDGE.length) : null;
  const row = (label, o) => `<tr><td>${label}</td>${o.dye.map((v) => `<td>${v.toFixed(2)}</td>`).join('')}</tr>`;
  let rows = row('centre of frame', s.out[s.out.length - 1]);
  if (gp) rows += row('grey patch', s.out[wp ? WEDGE.length : 0]);
  if (wp) rows += row('brightest wedge step', st.wedge[0]) + row('darkest wedge step', st.wedge[WEDGE.length - 1]);
  $('devReadout').hidden = false;
  $('devReadout').innerHTML = `<table><tr><td>Dye density</td><td>C</td><td>M</td><td>Y</td></tr>${rows}</table>
    <p class="note" style="margin:8px 0 0">Densities above the film base and mask. ${wp ? 'The Workshop plots the whole wedge against the datasheet curves.' : 'Frame the grey wedge on the table to measure a characteristic curve from your own negative.'}</p>`;
  $('toPrint').hidden = false;
  drawHD();
}

// ---------------- Step 4: print ----------------
async function doPrint() {
  if (!st.images.negative) return;
  $('doPrint').disabled = true; setBusy(true, 0.5, 'Exposing paper…');
  const gp = grayPatchPx(st.shot.cam);
  const ref = st.print.ref === 'gray' && gp ? { kind: 'region', point: gp } : { kind: 'integral' };
  const r = await call('print', { ref, exposureStops: st.print.exp, extraCC: { y: st.print.y, m: st.print.m, c: 0 } }, 'printed');
  setBusy(false); $('doPrint').disabled = false;
  st.images.print = new ImageData(new Uint8ClampedArray(r.img), W, H);
  $('packOut').textContent = `Y ${r.pack.y + st.print.y}  M ${r.pack.m + st.print.m}  C ${r.pack.c}`;
  st.maxStep = 5; updateSteps(); setView('print'); $('toLoupe').hidden = false;
  if (st.print.ref === 'gray' && !gp) $('caption').textContent = 'The grey patch is not in this frame, so the printer balanced on the whole frame.';
  addDarkroomToRoll();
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
  const per = (v, r) => (Array.isArray(v) ? v[r] : v), cap = (k, r) => per(c.dyeCap[k], r), yld = (k, r) => per(c.dyeYield[k], r);
  let h = '<table><tr><th>Sub-layer</th><th>median area µm²</th><th>size spread σ</th><th>absorption η</th><th>silver coverage</th><th>≈ g/m² Ag</th><th>coupler: most dye (D)</th><th>dye the silver could make (D)</th></tr>';
  c.pops.forEach((layer, k) => layer.forEach((p, j) => { h += `<tr><td>${rec[k]} ${names[p.rank ?? Math.min(2, j)]}</td><td>${(+p.area).toFixed(2)}</td><td>${p.sigma.toFixed(2)}</td><td>${p.eta.toFixed(3)}</td><td>${p.coverage.toFixed(2)}</td><td>${(p.coverage * 0.45).toFixed(2)}</td><td>${cap(k, p.rank ?? Math.min(2, j)).toFixed(2)}</td><td>${(yld(k, p.rank ?? Math.min(2, j)) * p.coverage).toFixed(2)}</td></tr>`; }));
  h += `</table><p class="note">${c.label} (ISO ${c.iso}). Mid-grey at box speed puts ${c.midA.map((v) => v.toFixed(0)).join(' / ')} photons per µm² (peak-equivalent) on the red / green / blue records. Coverage is µm² of crystal per µm² of film; silver weight assumes 0.12 µm thick tabular crystals. Each sub-layer has coupler for only so much dye: where its silver could make more, the layer is coupler-starved, which is what keeps the grain of the fast layers out of the mid-tones.</p>`;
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
    const md = b.dataset.mode; $('guided').hidden = md !== 'guided'; $('workshop').hidden = md !== 'workshop'; $('photo').hidden = md !== 'photo'; $('live').hidden = md !== 'live'; $('filter').hidden = md !== 'filter';
    if (md === 'filter' && !window.__filterMod) { window.__filterMod = import('./filter.js').then((m) => m.initFilter()).catch((e) => showError(e.message)); }
    const liveCfg = { STOCKS, DEV_PRESETS, lut: data.lutCalibrated, paper: data.paperRaw, spread: st.spread, chemX: st.chemX };
    if (md === 'live' && !window.__liveMod) { window.__liveMod = import('./live.js').then((m) => { m.initLive(liveCfg); return m; }).catch((e) => showError(e.message)); }
    if (window.__liveMod) window.__liveMod.then((m) => m && m.liveShown(md === 'live'));
    if (md === 'workshop') { drawHD(); drawRecip(); drawSpec(); }
    if (md === 'photo' && !window.__photoLoaded) { window.__photoLoaded = true; import('./photo.js').then((m) => m.initPhoto({ STOCKS, DEV_PRESETS, lut: data.lutCalibrated, paper: data.paperRaw, spread: st.spread, chemX: st.chemX })).catch((e) => showError(e.message)); }
  });
  for (const b of document.querySelectorAll('.steps button')) b.addEventListener('click', () => { if (st.viewing !== null && +b.dataset.step === 1) closeViewer(); else goStep(+b.dataset.step); });
  for (const b of document.querySelectorAll('#viewtabs button')) b.addEventListener('click', () => setView(b.dataset.view));

  // ---- step 1: walking and shooting
  seg('lightPreset', 'p', (p) => { st.light = p; st.sunElev = st.sunAz = st.turb = null; resetTrace(); buildWorkshop(); });
  seg('stock', 's', async (s) => { st.stock = s; await loadStock(s); resetTrace(); buildWorkshop(); drawHD(); drawSpec(); updateLiveMeter(); });
  seg('lens', 'f', (f) => { st.focal = +f; if (!st.focusLock) autofocus(); cameraChanged(); updateLiveMeter(); });
  seg('procMode', 'm', (m) => {
    st.mode = m;
    $('procNote').textContent = m === 'lab' ? 'Each frame is exposed at the meter reading, developed in standard C-41 and printed, while you keep walking.' : 'The shutter takes you into the darkroom: you choose the exposure, the development and the print.';
  });
  const upd1 = () => { $('fnumOut').textContent = 'f/' + FSTOPS[st.fnumIdx]; $('compOut').textContent = (st.comp > 0 ? '+' : st.comp < 0 ? '−' : '') + Math.abs(st.comp).toFixed(1).replace('.0', '') + ' stops'; };
  $('fnum').addEventListener('input', () => { st.fnumIdx = +$('fnum').value; upd1(); cameraChanged(); updateLiveMeter(); });
  $('comp').addEventListener('input', () => { st.comp = Math.round(+$('comp').value * 3) / 3; upd1(); updateLiveMeter(); });
  upd1();
  $('shoot').addEventListener('click', startCapture);
  $('shutterBtn').addEventListener('click', (e) => { e.stopPropagation(); startCapture(); });
  $('shutterBtn').addEventListener('pointerdown', (e) => e.stopPropagation());

  // look by dragging, tap to focus, joystick on touch screens
  const vf = $('vf'), coarse = matchMedia('(pointer: coarse)').matches;
  $('joy').hidden = !coarse;
  if (coarse) $('vfhint').textContent = 'drag to look · joystick to walk · tap to focus';
  vf.addEventListener('pointerdown', (e) => {
    if (st.capturing) return;
    vf.setPointerCapture(e.pointerId);
    const jr = $('joy').getBoundingClientRect();
    if (coarse && e.clientX >= jr.left && e.clientX <= jr.right && e.clientY >= jr.top && e.clientY <= jr.bottom) {
      joy = { id: e.pointerId, cx: jr.left + jr.width / 2, cy: jr.top + jr.height / 2, R: jr.width / 2, x: 0, y: 0 }; moveJoy(e); return;
    }
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0 };
  });
  function moveJoy(e) {
    let dx = (e.clientX - joy.cx) / joy.R, dy = (e.clientY - joy.cy) / joy.R; const l = Math.hypot(dx, dy); if (l > 1) { dx /= l; dy /= l; }
    joy.x = dx; joy.y = dy; $('joyKnob').style.transform = `translate(${dx * joy.R * 0.6}px, ${dy * joy.R * 0.6}px)`;
  }
  vf.addEventListener('pointermove', (e) => {
    if (joy && e.pointerId === joy.id) { moveJoy(e); return; }
    if (!drag || e.pointerId !== drag.id || st.capturing) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag.x = e.clientX; drag.y = e.clientY; drag.moved += Math.abs(dx) + Math.abs(dy);
    const rect = vf.getBoundingClientRect();
    // degrees per screen pixel follow the lens' field of view, so the scene stays under your finger
    const fov = 2 * Math.atan(0.018 / st.focal) * 180 / Math.PI;
    st.yaw += dx * fov / rect.width; st.pitch = Math.max(-85, Math.min(85, st.pitch - dy * fov / rect.width));
    if (drag.moved > 4) { if (st.focusLock) { st.focusLock = false; st.afUV = [0.5, 0.5]; } autofocus(); cameraChanged(); }
  });
  const end = (e) => {
    if (joy && e.pointerId === joy.id) { joy = null; $('joyKnob').style.transform = ''; return; }
    if (!drag || e.pointerId !== drag.id) return;
    if (drag.moved <= 4 && !st.capturing) { // tap: focus there
      const rect = vf.getBoundingClientRect();
      st.afUV = [(e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height]; st.focusLock = true; autofocus(); cameraChanged();
    }
    drag = null;
  };
  vf.addEventListener('pointerup', end); vf.addEventListener('pointercancel', end);
  vf.addEventListener('wheel', (e) => { e.preventDefault(); const f = [0.028, 0.035, 0.05, 0.085]; let i = f.indexOf(st.focal); i = Math.max(0, Math.min(3, i + (e.deltaY > 0 ? -1 : 1))); if (f[i] !== st.focal) { st.focal = f[i]; setSegOn('lens', 'f', f[i]); if (!st.focusLock) autofocus(); cameraChanged(); updateLiveMeter(); } }, { passive: false });
  addEventListener('keydown', (e) => {
    if (e.target.closest && e.target.closest('input, textarea, select')) return;
    const k = e.key.toLowerCase();
    if (st.step !== 1 || st.viewing !== null || $('guided').hidden) return;
    if (['w', 'a', 's', 'd', 'q', 'e', 'shift', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
      keys.add(k); if (st.focusLock && k !== 'shift') { st.focusLock = false; st.afUV = [0.5, 0.5]; } e.preventDefault();
    }
    if (k === ' ' || k === 'enter') { e.preventDefault(); startCapture(); }
  });
  addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
  addEventListener('blur', () => keys.clear());

  // ---- the roll
  $('closeViewer').addEventListener('click', closeViewer);
  $('viewerSave').addEventListener('click', () => { const e = st.roll.find((x) => x.n === st.viewing); if (!e) return; const a = document.createElement('a'); a.href = st.viewWhich === 'negative' ? e.neg : e.print; a.download = `goldinfinity-frame-${e.n}${st.viewWhich === 'negative' ? '-negative' : ''}.jpg`; a.click(); });
  $('newRoll').addEventListener('click', () => { if (labCount) return; st.roll = []; if (st.viewing !== null) closeViewer(); renderRoll(); });

  // ---- darkroom steps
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
  try {
    const [lutJ, paper] = await Promise.all([loadJSON('data/lut.json'), loadJSON('data/paper_portra_endura.json')]);
    data.lut = Float32Array.from(lutJ.data); data.lutCalibrated = data.lut; data.paperRaw = paper;
    await loadStock(st.stock);
    tracer = createTracer($('gl'), W, H);
  } catch (e) { showError(e.message); console.error(e); return; }
  wire(); buildWorkshop(); autofocus(); resetTrace(); goStep(1); renderRoll(); requestAnimationFrame(loop);
  window.__gi = { st, data, tracer };
}
main();
