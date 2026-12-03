// Live camera: shoot real scenes through your phone or webcam onto the simulated film.
// The viewfinder shows a grain-free preview of what the film and print will do (a table
// computed from the same emulsion, development and paper models); the shutter grabs a
// 3:2 frame and sends it through the full grain-by-grain simulation, onto a roll.
// Video only: the microphone is never requested, and the camera stops whenever this tab
// or the page is hidden.

import * as S from './spectra.js';
import { uplift } from './photo.js';

const $ = (id) => document.getElementById(id);
const ROLL_LEN = 36;
let cfg = null, worker = null, pending = null, stream = null, raf = 0;
const st = { stock: 'ultramax400', T: 5500, comp: 0, dev: 'std', res: 1152, facing: 'environment', preview: true, roll: [], viewing: null, viewWhich: 'print', lab: 0, lutKey: '' };
const data = { stocks: {} };
let lutTab = null; // { lut: Uint8Array, n, lo, hi }
let jobs = Promise.resolve();
const enqueue = (fn) => { const p = jobs.then(fn); jobs = p.catch((e) => console.error(e)); return p; };
const lin = new Float32Array(256); for (let i = 0; i < 256; i++) lin[i] = S.srgbDecode(i / 255);

function call(type, payload, want, transfer) { return new Promise((res, rej) => { pending = { want, res, rej }; worker.postMessage({ type, ...payload }, transfer || []); }); }

async function stock(s) {
  if (!data.stocks[s]) {
    const d = cfg.STOCKS[s];
    const [calib, prof] = await Promise.all([fetch(d.calib).then((r) => r.json()), fetch(d.prof).then((r) => r.json())]);
    data.stocks[s] = { calib, profRaw: prof, prof: S.prepareProfile(prof) };
  }
  return data.stocks[s];
}
async function initFilm(s) { const x = await stock(s); await call('init', { film: x.calib, filmProfile: x.profRaw, paperProfile: cfg.paper, lut: Array.from(cfg.lut) }, 'ready'); return x; }
function chemFor(dev) { const pre = cfg.DEV_PRESETS[dev === 'bypass' ? 'std' : dev]; return { ...cfg.chemX, tempC: pre.temp, timeS: pre.time, agitation: 'rotary', dilution: 1 }; }

// ---------- the film-look viewfinder ----------
function refreshLUT() {
  const key = [st.stock, st.T, st.dev].join('|'); if (key === st.lutKey) return; st.lutKey = key;
  $('lstatus').textContent = 'Loading the film into the viewfinder…';
  enqueue(async () => {
    const film = await initFilm(st.stock);
    const Mx = uplift(film.prof, st.T), Hwhite = S.midgrayH(film.calib.iso) / 0.18;
    const r = await call('filmLUT', { n: 21, lo: -8, hi: 4, Mx, Hwhite, chem: chemFor(st.dev), bleach: st.dev !== 'bypass' }, 'filmLUT');
    if (key === st.lutKey) lutTab = { lut: r.lut, n: r.n, lo: r.lo, hi: r.hi };
    $('lstatus').textContent = labText();
  });
}
const pc = document.createElement('canvas'); const pctx = pc.getContext('2d', { willReadFrequently: true });
function frameLoop() {
  raf = requestAnimationFrame(frameLoop);
  const v = $('lvideo'); if (!v.videoWidth || st.viewing !== null) return;
  const out = $('lpreview'), crop = cropRect(v.videoWidth, v.videoHeight);
  const PW = crop.w >= crop.h ? 540 : 360, PH = Math.round(PW * crop.h / crop.w);
  if (out.width !== PW || out.height !== PH || pc.width !== PW || pc.height !== PH) { out.width = PW; out.height = PH; pc.width = PW; pc.height = PH; $('lframe').style.aspectRatio = `${crop.w} / ${crop.h}`; }
  pctx.drawImage(v, crop.x, crop.y, crop.w, crop.h, 0, 0, PW, PH);
  if (!st.preview || !lutTab) { out.getContext('2d').drawImage(pc, 0, 0); return; }
  const im = pctx.getImageData(0, 0, PW, PH), d = im.data, N = PW * PH;
  // meter: centre-weighted mean luminance, like the camera's
  let sY = 0, sw = 0;
  for (let y = 0; y < PH; y += 4) for (let x = 0; x < PW; x += 4) { const p = (y * PW + x) * 4; const dx = (x - PW / 2) / (PW / 2), dy = (y - PH / 2) / (PH / 2), w = Math.exp(-(dx * dx + dy * dy) * 1.6); sY += w * (0.2126 * lin[d[p]] + 0.7152 * lin[d[p + 1]] + 0.0722 * lin[d[p + 2]]); sw += w; }
  const scale = 0.18 / Math.max(1e-4, sY / sw) * Math.pow(2, st.comp);
  const { lut, n, lo, hi } = lutTab, f = (n - 1) / (hi - lo), n2 = n * n;
  const idx = (x) => { const t = (Math.log2(Math.max(1e-6, x * scale / 0.18)) - lo) * f; return t < 0 ? 0 : t > n - 1.001 ? n - 1.001 : t; };
  for (let i = 0; i < N; i++) {
    const p = i * 4, r = idx(lin[d[p]]), g = idx(lin[d[p + 1]]), b = idx(lin[d[p + 2]]);
    const r0 = r | 0, g0 = g | 0, b0 = b | 0, fr = r - r0, fg = g - g0, fb = b - b0;
    const o = (b0 * n2 + g0 * n + r0) * 3;
    for (let c = 0; c < 3; c++) {
      const c00 = lut[o + c] + (lut[o + 3 + c] - lut[o + c]) * fr, c01 = lut[o + n * 3 + c] + (lut[o + n * 3 + 3 + c] - lut[o + n * 3 + c]) * fr;
      const c10 = lut[o + n2 * 3 + c] + (lut[o + n2 * 3 + 3 + c] - lut[o + n2 * 3 + c]) * fr, c11 = lut[o + (n2 + n) * 3 + c] + (lut[o + (n2 + n) * 3 + 3 + c] - lut[o + (n2 + n) * 3 + c]) * fr;
      d[p + c] = (c00 + (c01 - c00) * fg) * (1 - fb) + (c10 + (c11 - c10) * fg) * fb;
    }
  }
  out.getContext('2d').putImageData(im, 0, 0);
}
function cropRect(w, h) { // centred 3:2 (or 2:3 in portrait), like a 35 mm frame
  const ar = w >= h ? 3 / 2 : 2 / 3;
  if (w / h > ar) { const cw = Math.round(h * ar); return { x: (w - cw) >> 1, y: 0, w: cw, h }; }
  const ch = Math.round(w / ar); return { x: 0, y: (h - ch) >> 1, w, h: ch };
}

async function startCamera() {
  stopCamera();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { $('lstatus').textContent = 'This browser has no camera access (it needs https and a recent browser).'; return; }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: st.facing }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
  } catch (e) { $('lstatus').textContent = 'Camera not available: ' + e.message; $('lstart').hidden = false; return; }
  const v = $('lvideo'); v.srcObject = stream; await v.play().catch(() => {});
  $('lstart').hidden = true; $('lshutter').disabled = false;
  const tr = stream.getVideoTracks()[0], s = tr.getSettings ? tr.getSettings() : {};
  $('lcam').textContent = s.width ? `${s.width} × ${s.height}` : '';
  cancelAnimationFrame(raf); raf = requestAnimationFrame(frameLoop);
}
function stopCamera() {
  cancelAnimationFrame(raf); raf = 0;
  if (stream) { for (const t of stream.getTracks()) t.stop(); stream = null; }
  $('lshutter').disabled = true;
}

// ---------- shooting ----------
function labText() { return st.lab ? `in the lab: ${st.lab} frame${st.lab > 1 ? 's' : ''}…` : ''; }
function shoot() {
  const v = $('lvideo'); if (!stream || !v.videoWidth) return;
  if (st.roll.length >= ROLL_LEN) { $('lstatus').textContent = 'Roll finished: load a new roll.'; return; }
  const crop = cropRect(v.videoWidth, v.videoHeight);
  const sc = Math.min(1, st.res / Math.max(crop.w, crop.h)), W = Math.round(crop.w * sc), H = Math.round(crop.h * sc);
  const c = document.createElement('canvas'); c.width = W; c.height = H; const ctx = c.getContext('2d'); ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(v, crop.x, crop.y, crop.w, crop.h, 0, 0, W, H);
  const orig = ctx.getImageData(0, 0, W, H);
  $('lframe').classList.remove('flash'); void $('lframe').offsetWidth; $('lframe').classList.add('flash');
  const entry = { n: st.roll.length + 1, pending: true, settings: { stock: st.stock, T: st.T, comp: st.comp, dev: st.dev } };
  st.roll.push(entry); st.lab++; $('lstatus').textContent = labText(); renderRoll();
  c.toBlob((b) => { entry.orig = URL.createObjectURL(b); renderRoll(); }, 'image/jpeg', 0.9);
  enqueue(async () => {
    try {
      const o = entry.settings, film = await initFilm(o.stock);
      const d = orig.data, N = W * H;
      let sY = 0, sw = 0;
      for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) { const p = (y * W + x) * 4; const dx = (x - W / 2) / (W / 2), dy = (y - H / 2) / (H / 2), w = Math.exp(-(dx * dx + dy * dy) * 1.6); sY += w * (0.2126 * lin[d[p]] + 0.7152 * lin[d[p + 1]] + 0.0722 * lin[d[p + 2]]); sw += w; }
      const Hwhite = S.midgrayH(film.calib.iso) * Math.pow(2, o.comp) / Math.max(1e-4, sY / sw);
      const Mx = uplift(film.prof, o.T), A = [new Float32Array(N), new Float32Array(N), new Float32Array(N)];
      for (let i = 0; i < N; i++) { const r = lin[d[i * 4]], g = lin[d[i * 4 + 1]], b = lin[d[i * 4 + 2]]; for (let k = 0; k < 3; k++) A[k][i] = Math.max(1e-3, Hwhite * (Mx[k * 3] * r + Mx[k * 3 + 1] * g + Mx[k * 3 + 2] * b)); }
      await call('expose', { A, W, H, pxUm: 36000 / Math.max(W, H), shutter: 1 / 125, fnum: 8, bellows: 1, spread: cfg.spread, seed: (Math.random() * 1e9) | 0 }, 'exposed');
      const dv = await call('develop', { chem: chemFor(o.dev), bleach: o.dev !== 'bypass', quiet: true }, 'developed');
      const pr = await call('print', { ref: { kind: 'integral' }, exposureStops: 0, extraCC: { y: 0, m: 0, c: 0 } }, 'printed');
      entry.print = await toURL(new ImageData(new Uint8ClampedArray(pr.img), W, H));
      entry.neg = await toURL(new ImageData(new Uint8ClampedArray(dv.neg), W, H));
      entry.pending = false;
    } catch (e) { entry.failed = e.message; console.error(e); }
    st.lab--; $('lstatus').textContent = labText(); renderRoll();
  });
}
function toURL(img) { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; c.getContext('2d').putImageData(img, 0, 0); return new Promise((r) => c.toBlob((b) => r(URL.createObjectURL(b)), 'image/jpeg', 0.92)); }

function renderRoll() {
  const strip = $('lstrip'); strip.innerHTML = '';
  $('lrollCount').textContent = st.roll.length ? `Roll · ${st.roll.length} of ${ROLL_LEN}` : 'Roll · no pictures yet';
  $('lnewRoll').hidden = !st.roll.length;
  for (const e of st.roll) {
    const f = document.createElement('figure'); f.className = (e.pending ? 'pending' : '') + (st.viewing === e.n ? ' on' : '');
    const img = document.createElement('img'); img.alt = 'Frame ' + e.n; if (e.print || e.orig) img.src = e.print || e.orig; else { img.style.width = '108px'; img.style.background = '#1a120a'; }
    const cap = document.createElement('figcaption'); cap.textContent = e.failed ? `${e.n} · failed` : e.pending ? `${e.n} · developing` : String(e.n);
    f.append(img, cap); if (!e.pending && e.print) f.addEventListener('click', () => openViewer(e.n)); strip.appendChild(f);
  }
  strip.scrollLeft = strip.scrollWidth;
}
function openViewer(n, which = 'print') {
  const e = st.roll.find((x) => x.n === n); if (!e) return;
  st.viewing = n; st.viewWhich = which;
  $('lpreview').hidden = true; $('lshot').hidden = false; $('lshot').src = which === 'print' ? e.print : which === 'negative' ? e.neg : e.orig;
  $('lviewer').hidden = false; $('lshutter').hidden = true;
  for (const b of document.querySelectorAll('#lviewtabs button')) b.classList.toggle('on', b.dataset.lv === which);
  const s = e.settings; $('lviewerInfo').textContent = `Frame ${e.n} · ${data.stocks[s.stock].calib.label} · ${s.dev === 'std' ? 'standard C-41' : s.dev}`;
  renderRoll();
}
function closeViewer() { st.viewing = null; $('lpreview').hidden = false; $('lshot').hidden = true; $('lviewer').hidden = true; $('lshutter').hidden = false; renderRoll(); }

function seg(id, attr, fn) { $(id).addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; for (const x of $(id).children) x.classList.toggle('on', x === b); fn(b.dataset[attr]); }); }

export function initLive(c) {
  cfg = c;
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (ev) => {
    const m = ev.data;
    if (m.type === 'progress' || m.type === 'devFrame') return;
    if (m.type === 'error') { if (pending) { pending.rej(new Error(m.message.split('\n')[0])); pending = null; } return; }
    if (pending && m.type === pending.want) { const p = pending; pending = null; p.res(m); }
  };
  $('lstockNote').textContent = cfg.STOCKS[st.stock].note;
  seg('lstock', 's', (s) => { st.stock = s; $('lstockNote').textContent = cfg.STOCKS[s].note; refreshLUT(); });
  seg('llight', 't', (t) => { st.T = +t; refreshLUT(); });
  seg('ldev', 'd', (d) => { st.dev = d; refreshLUT(); });
  seg('lres', 'r', (r) => { st.res = +r; });
  seg('lfacing', 'f', (f) => { st.facing = f; if (stream) startCamera(); });
  seg('lpreviewMode', 'p', (p) => { st.preview = p === 'film'; });
  const upd = () => { $('lcompOut').textContent = (st.comp > 0 ? '+' : st.comp < 0 ? '−' : '') + Math.abs(st.comp).toFixed(1).replace('.0', '') + ' stops'; };
  $('lcomp').addEventListener('input', () => { st.comp = Math.round(+$('lcomp').value * 3) / 3; upd(); }); upd();
  $('lstart').addEventListener('click', startCamera);
  $('lshutter').addEventListener('click', shoot);
  for (const b of document.querySelectorAll('#lviewtabs button')) b.addEventListener('click', () => openViewer(st.viewing, b.dataset.lv));
  $('lclose').addEventListener('click', closeViewer);
  $('lsave').addEventListener('click', () => { const e = st.roll.find((x) => x.n === st.viewing); if (!e) return; const a = document.createElement('a'); a.href = st.viewWhich === 'negative' ? e.neg : st.viewWhich === 'original' ? e.orig : e.print; a.download = `goldinfinity-live-${e.n}-${st.viewWhich}.jpg`; a.click(); });
  $('lnewRoll').addEventListener('click', () => { if (st.lab) return; st.roll = []; closeViewer(); });
  addEventListener('keydown', (e) => { if (!$('live').hidden && (e.key === ' ' || e.key === 'Enter') && !e.target.closest('input')) { e.preventDefault(); shoot(); } });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopCamera(); });
  refreshLUT();
}
export function liveShown(on) { if (!on) stopCamera(); else if (!stream) $('lstart').hidden = false; }
