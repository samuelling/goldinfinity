// The front page: the instant lab (filter.js), one picture grain by grain (photo.js) and the live
// camera (live.js). The walk-and-shoot back yard and the workshop are on yard/ (app.js).

import { STOCKS, DEV_PRESETS, D } from './config.js';
import * as F from './filter.js';

const $ = (id) => document.getElementById(id);
const cfg = { STOCKS, DEV_PRESETS, spread: { halation: [0.045, 0.012, 0.003], baseUm: 125, irradiationUm: [9, 6, 3.5] }, chemX: {} };
let simData = null, photoMod = null, liveMod = null;

function showError(msg) { const d = document.createElement('div'); d.className = 'err'; d.textContent = String(msg).split('\n')[0]; document.querySelector('main:not([hidden]) .panel')?.prepend(d); }

// the grain-level simulation's shared tables, fetched the first time they are needed
function sim() {
  if (!simData) simData = Promise.all([fetch(D('data/lut.json')).then((r) => r.json()), fetch(D('data/paper_ektacolor_edge.json')).then((r) => r.json())])
    .then(([lut, paper]) => { cfg.lut = Float32Array.from(lut.data); cfg.paper = paper; return cfg; });
  return simData;
}
function photo() { if (!photoMod) photoMod = sim().then(() => import('./photo.js')).then((m) => { m.initPhoto(cfg); return m; }); return photoMod; }
function live() { if (!liveMod) liveMod = sim().then(() => import('./live.js')).then((m) => { m.initLive(cfg); return m; }); return liveMod; }

function setMode(md) {
  for (const b of document.querySelectorAll('.mode[data-mode]')) b.classList.toggle('on', b.dataset.mode === md);
  for (const id of ['filter', 'photo', 'live']) $(id).hidden = id !== md;
  if (md === 'photo') photo().catch((e) => showError(e.message));
  if (md === 'live') live().catch((e) => showError(e.message));
  if (liveMod) liveMod.then((m) => m.liveShown(md === 'live'));
  if (location.hash !== '#' + md) history.replaceState(null, '', md === 'filter' ? location.pathname : '#' + md);
}

for (const b of document.querySelectorAll('.mode[data-mode]')) b.addEventListener('click', () => setMode(b.dataset.mode));
$('fgrainbygrain').addEventListener('click', async () => {
  const f = F.currentFile(); if (!f) return;
  setMode('photo');
  try { const m = await photo(); await m.loadPhoto(f, F.currentStock()); } catch (e) { showError(e.message); }
});

F.initFilter().catch((e) => showError(e.message));
const start = location.hash.slice(1);
if (start === 'photo' || start === 'live') setMode(start);
