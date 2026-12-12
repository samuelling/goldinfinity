// Shared by the lab page (index.html) and the back yard (yard/index.html). Paths are resolved
// against this file, so either page can load them.

export const D = (p) => new URL('../' + p, import.meta.url).href;

// Films for the grain-level simulation. The homages share G 400's spectral data where the patent
// does not give its own (see tools/build_homages.mjs). `star` marks Hans G. Ling's films.
export const STOCKS = {
  gold100: { name: 'G 100', star: true, calib: D('data/calib_gold100.json'), prof: D('data/film_gold100.json'), note: 'G 100, ISO 100: the 100-speed Gold film (Kodak "GA"), last emulsion, curves taken from the vector graphics of data sheet E-7022 (2007).' },
  gold200: { name: 'G 200', star: true, calib: D('data/calib_gold200.json'), prof: D('data/film_gold200.json'), note: 'G 200, ISO 200: built on a multilayer film from a 1999 Kodak patent (US 6,319,660): every emulsion\'s grain size and silver, layer by layer, and each layer\'s coupler. How well each emulsion uses light and how much dye it makes are set so the curves and grain come out at Kodak\'s Gold 200 data sheet (E-7022), within 0.008 density.' },
  ultramax400: { name: 'G 400', star: true, calib: D('data/calib_ultramax400.json'), prof: D('data/film_ultramax400.json'), note: 'G 400, ISO 400: the Gold 400 line (Kodak "GC", sold today as UltraMax 400), fitted to its data sheet curves (E-7023).' },
  ultramax800: { name: 'G 800', star: true, calib: D('data/calib_ultramax800.json'), prof: D('data/film_ultramax800.json'), note: 'G 800, ISO 800: the 800-speed Gold line, curves taken from the vector graphics of data sheet E-7024 (2007).' },
  maxv400: { name: 'GM 400', star: true, calib: D('data/calib_maxv400.json'), prof: D('data/film_maxv400.json'), note: 'GM 400, ISO 400: the 400-speed GOLD MAX film of 2000, curves taken from the vector graphics of data sheet E-2330 (2001, by then sold as MAX Versatility).' },
  maxzoom800: { name: 'MZ 800', star: true, calib: D('data/calib_maxzoom800.json'), prof: D('data/film_maxzoom800.json'), note: 'MZ 800, ISO 800: the 800-speed MAX film of 2000, made for zoom compacts, curves taken from the vector graphics of data sheet E-2452 (2001).' },
  hl145: { name: 'HL-145', star: true, calib: D('data/calib_hl145.json'), prof: D('data/film_ultramax400.json'), note: 'HL-145, ISO 400: the multilayer film of US 5,763,145 (H. G. Ling, Eastman Kodak, 1998), emulsion by emulsion, with each layer\'s dye from its own couplers. Fitted to the curves and grain of the G 400 data sheet: red grain about a sixth coarser.' },
  hliie: { name: 'HL-IIE', star: true, calib: D('data/calib_hliie.json'), prof: D('data/film_ultramax400.json'), note: 'HL-IIE, ISO 400: G 400 with the stronger interimage effect of US 5,286,613 (Begley & Ling, Eastman Kodak, 1994). More saturated colour.' },
  hl968: { name: 'HL-968', star: true, calib: D('data/calib_hl968.json'), prof: D('data/film_hl968.json'), note: 'HL-968, ISO 400: G 400 with the red sensitivity of US 5,853,968 (English, Link & Ling, Eastman Kodak, 1998), peaking at 630 nm.' },
};

export const DEV_PRESETS = { pull: { temp: 37.8, time: 150 }, std: { temp: 37.8, time: 195 }, push1: { temp: 37.8, time: 255 }, push2: { temp: 37.8, time: 330 } };
