// HL-968: G 400 with the red-sensitive layers sensitized as in US 5,853,968 (English, Link & Ling, 1998), sample 1-3:
// the red sensitivity peak moved from about 655 nm to 630 nm (the patent's invention: closer to the eye's red peak
// near 610 nm, so better colour and less change between lights). The band keeps G 400's shape, moved 25 nm to the
// blue, which leaves 650 nm at about a fifth of the peak (the patent asks for at most 35%, preferably 25%).
// Its speed is kept: the red record catches as many daylight photons as G 400's.
import fs from 'fs';
import * as S from '../js/spectra.js';
const root = new URL('..', import.meta.url).pathname;
const a = JSON.parse(fs.readFileSync(root + 'data/film_ultramax400.json'));
const L = a.wavelengths, SHIFT = 25;
const old = a.log_sensitivity.map((r) => r[0]);
const at = (l) => { const i = (l - L[0]) / (L[1] - L[0]); const i0 = Math.floor(i), f = i - i0; const v0 = old[i0], v1 = old[i0 + 1];
  if (v0 == null || v1 == null || i0 < 0 || i0 + 1 >= L.length) return null; return v0 * (1 - f) + v1 * f; };
const shifted = L.map((l) => at(l + SHIFT));
// keep the daylight red speed: equal sum of 10^logS × D55 photons
const d55 = L.map((l) => S.planck(l, 5500) * l);
const sum = (arr) => arr.reduce((t, v, i) => t + (v == null ? 0 : Math.pow(10, v) * d55[i]), 0);
const k = Math.log10(sum(old) / sum(shifted));
const out = JSON.parse(JSON.stringify(a));
out.stock = 'hl968'; out.name = 'HL-968';
out.source = 'kodak_ultramax_400 (spektrafilm) with the red sensitivity moved 25 nm to the blue, as US 5,853,968 sample 1-3 (peak 630 nm)';
out.log_sensitivity = a.log_sensitivity.map((r, i) => [shifted[i] == null ? null : +(shifted[i] + k).toFixed(5), r[1], r[2]]);
fs.writeFileSync(root + 'data/film_hl968.json', JSON.stringify(out));
const pk = out.log_sensitivity.reduce((b, r, i) => (r[0] != null && r[0] > b.v ? { v: r[0], l: L[i] } : b), { v: -9, l: 0 });
console.log('peak', pk.l, 'nm; 650 nm at', (Math.pow(10, out.log_sensitivity[L.indexOf(650)][0] - pk.v) * 100).toFixed(0), '% of peak; speed shift', k.toFixed(3));
const c = JSON.parse(fs.readFileSync(root + 'data/calib_ultramax400.json'));
c.stock = 'hl968'; c.label = 'HL-968'; c.profile = 'film_hl968.json';
const prof = S.prepareProfile(out), spd = Float64Array.from(S.LAMBDA, (l) => S.planck(l, 5500));
c.midA = S.layerFluence(S.photonFluenceForExposure(spd, S.midgrayH(c.iso)), prof);
fs.writeFileSync(root + 'data/calib_hl968.json', JSON.stringify(c));
console.log('midA', c.midA.map((v) => v.toFixed(1)).join(' '));
