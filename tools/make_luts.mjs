// Bake the physical film model into fast filters.
// For each stock: a 33³ 3D LUT (sRGB in → print sRGB out) made by sending every grid colour
// through the same chain as the full simulation (smooth-spectrum uplift → emulsion grain
// populations → standard C-41 on a uniform patch → spectral print on colour paper,
// balanced on mid-grey), minus grain and halation; and a grain table measured from the
// full grain-level simulation (density noise turned into log-exposure noise).
// Writes luts/*.cube (for Photoshop, DaVinci, Final Cut, Affinity, LUT-capable phone apps)
// and data/filters.json for the in-browser filter.
// Usage: node tools/make_luts.mjs          (ONLY=gold100,e100vs: just those)
import fs from 'fs';
import * as S from '../js/spectra.js';
import { uplift, daylightFilter } from '../js/photo.js';
import { populations, expectedCoverage, exposeEmulsion, expectEmulsion, NS } from '../js/emulsion.js';
import { createDevelop } from '../js/develop.js';
import * as PR from '../js/print.js';

const root = new URL('..', import.meta.url).pathname;
const read = (f) => JSON.parse(fs.readFileSync(root + f));
const lutShared = Float32Array.from(read('data/lut.json').data);
// colour negatives print on the consumer paper they were made for (Ektacolor Edge); until 12 Dec 2026 it was Portra Endura, a softer portrait paper
const papers = { edge: S.prepareProfile(read('data/paper_ektacolor_edge.json')), p2383: S.prepareProfile(read('data/paper_2383.json')), vc: S.prepareProfile(read('data/paper_vc.json')) };
// Super ∞ (motion-picture negatives): printed on 2383 print film, a Super 8 frame (5.79 mm), the remjet backing
// keeps halation low; the tungsten stocks are previewed through the camera's daylight filter.
const SUPER = { paper: 'p2383', frameUm: 5790, texp: 1 / 36, halation: [0.009, 0.0024, 0.0006] };
function BW(h) { return { paper: 'vc', mono: true, halation: [h, h, h] }; }
const STOCKS = [
  { key: 'gold100', name: 'G 100', calib: 'data/calib_gold100.json', prof: 'data/film_gold100.json' },
  { key: 'gold200', name: 'G 200', calib: 'data/calib_gold200.json', prof: 'data/film_gold200.json' },
  { key: 'ultramax400', name: 'G 400', calib: 'data/calib_ultramax400.json', prof: 'data/film_ultramax400.json' },
  { key: 'ultramax800', name: 'G 800', calib: 'data/calib_ultramax800.json', prof: 'data/film_ultramax800.json' },
  { key: 'maxv400', name: 'GM 400', calib: 'data/calib_maxv400.json', prof: 'data/film_maxv400.json' },
  { key: 'maxzoom800', name: 'MZ 800', calib: 'data/calib_maxzoom800.json', prof: 'data/film_maxzoom800.json' },
  { key: 'hl145', name: 'HL-145', calib: 'data/calib_hl145.json', prof: 'data/film_ultramax400.json' },
  { key: 'hliie', name: 'HL-IIE', calib: 'data/calib_hliie.json', prof: 'data/film_ultramax400.json' },
  { key: 'hl968', name: 'HL-968', calib: 'data/calib_hl968.json', prof: 'data/film_hl968.json' },
  // the recipes with nothing fitted (tools/patent/build_raw_films.mjs): shown in the app only with Dev films on
  { key: 'raw_hl145', name: 'HL-145 raw', calib: 'data/calib_raw_hl145.json', prof: 'data/film_ultramax400.json', dev: true },
  { key: 'raw_gold200', name: 'G 200 raw', calib: 'data/calib_raw_gold200.json', prof: 'data/film_gold200.json', dev: true },
  { key: 'raw_p2000', name: 'P-2000 raw', calib: 'data/calib_raw_p2000.json', prof: 'data/film_maxv400.json', dev: true },
  { key: 'raw_p2003', name: 'P-2003 raw', calib: 'data/calib_raw_p2003.json', prof: 'data/film_ultramax400.json', dev: true },
  { key: 'raw_p2005', name: 'P-2005 raw', calib: 'data/calib_raw_p2005.json', prof: 'data/film_ultramax400.json', dev: true },
  { key: 'raw_p1999', name: 'P-1999 raw', calib: 'data/calib_raw_p1999.json', prof: 'data/film_ultramax800.json', dev: true },
  // black and white (tools/bw): one silver record, their own latent-image kinetics, printed on variable-contrast paper
  { key: 'trix400', name: 'X 400', calib: 'data/calib_trix400.json', prof: 'data/film_trix400.json', ...BW(0.016) },
  { key: 'plusx125', name: 'X 125', calib: 'data/calib_plusx125.json', prof: 'data/film_plusx125.json', ...BW(0.016) },
  { key: 'tmax400', name: 'T 400', calib: 'data/calib_tmax400.json', prof: 'data/film_tmax400.json', ...BW(0.011) },
  { key: 'techpan', name: 'TP 25', calib: 'data/calib_techpan.json', prof: 'data/film_techpan.json', ...BW(0.008) },
  { key: 'p3200', name: 'P 3200', calib: 'data/calib_p3200.json', prof: 'data/film_p3200.json', ...BW(0.011) },
  // slides (tools/slides): colour reversal films, seen on a light box; an antihalation layer or carbon backing keeps the halo low
  { key: 'kodachrome64', name: 'K 64', calib: 'data/calib_kodachrome64.json', prof: 'data/film_kodachrome64.json', slide: true, halation: [0.009, 0.0024, 0.0006] },
  { key: 'e100vs', name: 'E 100', calib: 'data/calib_e100vs.json', prof: 'data/film_e100vs.json', slide: true, halation: [0.009, 0.0024, 0.0006] },
  { key: 'vision3_50d', name: 'S 50D', calib: 'data/calib_vision3_50d.json', prof: 'data/film_vision3_50d.json', ...SUPER },
  { key: 'vision3_200t', name: 'S 200T', calib: 'data/calib_vision3_200t.json', prof: 'data/film_vision3_200t.json', ...SUPER, filter: true },
  { key: 'vision3_500t', name: 'S 500T', calib: 'data/calib_vision3_500t.json', prof: 'data/film_vision3_500t.json', ...SUPER, filter: true },
];
const N = 33, T = 5500, PX_REF = 36000 / 768;
fs.mkdirSync(root + 'luts', { recursive: true });
// ONLY=key,key: rebuild just those films into the existing data/filters.json (the rest keep theirs; order as STOCKS)
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const prev = ONLY ? read('data/filters.json').stocks : {};
const out = { size: N, pxRefUm: PX_REF, stocks: {} };

for (const s of STOCKS) {
  if (ONLY && !ONLY.includes(s.key)) { if (prev[s.key]) out.stocks[s.key] = prev[s.key]; continue; }
  const film = read(s.calib), prof = S.prepareProfile(read(s.prof));
  const lut = film.kinetics ? Float32Array.from(read('data/' + film.kinetics).data) : lutShared;   // a film's own latent-image kinetics
  const nf = film.fitted ? film.fitted[0].length : 0;
  const midI = film.logE ? film.logE.findIndex((x) => Math.abs(x) < 1e-6) : -1;
  const M = s.slide ? PR.prepSlideModel(prof, [0, 1, 2].map((k) => Math.max(0, film.fitted[k][nf - 1] - film.base)), [0, 1, 2].map((k) => film.fitted[k][midI] - film.base)) : PR.prepPrintModel(prof, papers[s.paper || 'edge']), pops = populations(film);
  const Mx = uplift(prof, T, s.filter ? daylightFilter() : null), Hmid = S.midgrayH(film.iso), texp = s.texp || 1 / 125;
  const lin = (v) => S.srgbDecode(v);
  const cells = N * N * N + 3, Sarr = new Float32Array(cells * 3 * NS), tmp = new Float64Array(NS);
  const fill = (idx, r, g, b) => { // r,g,b linear; 0.18 -> box-speed mid-grey
    for (let k = 0; k < 3; k++) {
      const A = Math.max(1e-3, Hmid / 0.18 * (Mx[k * 3] * r + Mx[k * 3 + 1] * g + Mx[k * 3 + 2] * b));
      expectedCoverage(pops[k], A, texp, lut, tmp);
      for (let q = 0; q < NS; q++) Sarr[(idx * 3 + k) * NS + q] = tmp[q];
    }
  };
  let idx = 0; // .cube order: red fastest, then green, then blue
  for (let ib = 0; ib < N; ib++) for (let ig = 0; ig < N; ig++) for (let ir = 0; ir < N; ir++) fill(idx++, lin(ir / (N - 1)), lin(ig / (N - 1)), lin(ib / (N - 1)));
  fill(idx, 0.18, 0.18, 0.18);
  fill(idx + 1, S.srgbDecode(0.92), S.srgbDecode(0.92), S.srgbDecode(0.92));   // a white and a deep shadow, for the black-and-white printer
  fill(idx + 2, S.srgbDecode(0.12), S.srgbDecode(0.12), S.srgbDecode(0.12));
  const dv = createDevelop({ W: cells, H: 1, S: Sarr, pxUm: 1000, film, cell: 1, diffusion: false, chem: film.chem || {} });
  while (dv.t < dv.P.timeS - 1e-9) dv.step(Math.min(1, dv.P.timeS - dv.t));
  const r = dv.render({});
  const g = (cells - 3) * 3, bal = PR.balancePrint(M, [r.dye[g], r.dye[g + 1], r.dye[g + 2]], 0);
  // black and white: the lab's printer (PR.autoPrintMono) holds the negative's highlights and chooses the grade that
  // brings its shadows to black; the viewfinder does the same for a typical scene, its 99th percentile a white (sRGB
  // 0.92) and its 5th a shadow (0.12, 3.7 stops under mid-grey), since it can't see a picture's own range the way the lab does
  if (s.mono) { const a = PR.autoPrintMono(M, bal.logG, PR.paperGrades(M), r.dye[(cells - 2) * 3], r.dye[(cells - 1) * 3]); bal.logG = bal.logG.map((v, k) => v + a.shift[k]); console.log('  printer: grade', a.grade.toFixed(1)); }
  const img = PR.renderPrint(M, r.dye, r.ag, cells, 1, { logG: bal.logG, float: true });
  let cube = `TITLE "GoldInfinity ${s.name}"\n# ${s.slide ? `Physically simulated colour reversal film (${s.name}), first developer, reversal and colour development, the slide seen on a 5000 K light box` : s.mono ? `Physically simulated black-and-white negative (${s.name}), developed in metol–hydroquinone, printed on variable-contrast paper at grade 2` : s.paper === 'p2383' ? `Physically simulated motion-picture colour negative (${s.name}), ECN-2, printed on print film and projected` : `Physically simulated Kodak ${s.name} colour negative, standard C-41, optical print on colour paper`}.\n# Input: sRGB-encoded image, 18% grey = box-speed exposure. Made by GoldInfinity (linglab.org/goldinfinity).\nLUT_3D_SIZE ${N}\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1\n`;
  const bytes = new Uint8Array(N * N * N * 4);
  for (let i = 0; i < N * N * N; i++) {
    cube += `${img[i * 4].toFixed(6)} ${img[i * 4 + 1].toFixed(6)} ${img[i * 4 + 2].toFixed(6)}\n`;
    for (let c = 0; c < 3; c++) bytes[i * 4 + c] = Math.round(255 * Math.min(1, Math.max(0, img[i * 4 + c])));
    bytes[i * 4 + 3] = 255;
  }
  fs.writeFileSync(root + `luts/GoldInfinity_${s.name.replace(' ', '').replace('-', '')}.cube`, cube);
  const grey = (v) => { const i = Math.round(v * (N - 1)); const o = ((i * N + i) * N + i) * 4; return [img[o], img[o + 1], img[o + 2]].map((x) => +(255 * x).toFixed(0)); };

  // ---- grain: simulate uniform patches grain by grain, measure density noise per record
  const LE = [-2.5, -2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2, 2.5, 3];
  const PW = 48, PH = 48, sig = [], mean = [];
  for (const le of LE) {
    const A = film.midA.map((m) => Float32Array.from({ length: PW * PH }, () => m * Math.pow(10, le)));
    const Sg = exposeEmulsion({ A, W: PW, H: PH, pxUm: PX_REF, T: texp, film, lut, seed: 7 + Math.round(le * 10) });
    const d2 = createDevelop({ W: PW, H: PH, S: Sg, E: expectEmulsion({ A, W: PW, H: PH, T: texp, film, lut }), pxUm: PX_REF, film, cell: 2, chem: film.chem || {} });
    while (d2.t < d2.P.timeS - 1e-9) d2.step(1);
    const rr = d2.render({});
    const m = [0, 0, 0], v = [0, 0, 0];
    for (let i = 0; i < PW * PH; i++) for (let k = 0; k < 3; k++) m[k] += rr.dye[i * 3 + k];
    for (let k = 0; k < 3; k++) m[k] /= PW * PH;
    for (let i = 0; i < PW * PH; i++) for (let k = 0; k < 3; k++) v[k] += (rr.dye[i * 3 + k] - m[k]) ** 2;
    mean.push(m); sig.push(v.map((x) => Math.sqrt(x / (PW * PH))));
  }
  // σ in log10 exposure = σ_D / (dD/dlogE); capped where the curve is flat (toe)
  if (s.mono) for (let i = 0; i < LE.length; i++) { sig[i] = [sig[i][0], sig[i][0], sig[i][0]]; mean[i] = [mean[i][0], mean[i][0], mean[i][0]]; }   // one silver record
  const sigLogE = LE.map((_, i) => [0, 1, 2].map((k) => {
    const a = Math.max(0, i - 1), b = Math.min(LE.length - 1, i + 1);
    const slope = Math.max(0.12, Math.abs(mean[b][k] - mean[a][k]) / (LE[b] - LE[a]));   // (a slide's curve falls)
    return +(sig[i][k] / slope).toFixed(4);
  }));
  out.stocks[s.key] = { ...(s.dev ? { dev: true } : {}), name: s.name, iso: film.iso, source: film.source || '', lut: Buffer.from(bytes).toString('base64'), grain: { logE: LE, sigLogE, sigmaD: sig.map((x) => x.map((y) => +y.toFixed(4))) }, halation: s.halation || [0.045, 0.012, 0.003], ...(s.frameUm ? { frameUm: s.frameUm } : {}), ...(s.mono ? { mono: true } : {}), ...(s.slide ? { slide: true } : {}) };
  console.log(s.name, 'grey ramp', [0, 0.25, 0.5, 0.75, 1].map((v) => grey(v).join(',')).join(' | '));
  console.log('  grain σD at mid-grey', sig[5].map((x) => x.toFixed(4)).join(' '), ' σlogE', sigLogE[5].join(' '));
}
fs.writeFileSync(root + 'data/filters.json', JSON.stringify(out));
console.log('wrote luts/*.cube and data/filters.json');
