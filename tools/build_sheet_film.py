"""Build a film profile from an older Kodak consumer colour-negative data sheet, reading its curves straight out of
the PDF's vector graphics: characteristic curves (R, G, B), spectral sensitivities (the three dye-forming layers),
and D-min and midscale-neutral spectral densities. Like tools/build_ultramax800.py (E-7024), the sheets give the
neutral but not the three dyes on their own, so the dye spectra are the Ultra Max 400 profile's (same Gold/MAX
family), checked against the published midscale neutral.
Usage: python3 tools/build_sheet_film.py maxzoom800|maxv400|gold100   (the PDFs in tools/sheets/, from Kodak; not in the repo)"""
import json, os, sys, numpy as np
import pymupdf as fitz
from scipy.optimize import least_squares
from scipy.stats import norm
HERE = os.path.dirname(os.path.abspath(__file__)) + '/'
root = HERE + '../'

# per sheet: page and plot frame (PDF points) of each plot, and what the frame's edges stand for
SHEETS = {
    'maxzoom800': dict(pdf='e2452.pdf', pub='E-2452', title='KODAK MAX Zoom 800 Film (sheet titled MAX Versatility Plus, June 2001)', name='Kodak Max Zoom 800',
        logHref=-1.74,
        char=(4, (73.7, 78.6, 258.2, 269.6), (-4, 1), (0, 4)),
        sens=(4, (350.4, 82.5, 551.0, 234.0), (250, 750), (0, 4)),
        dye=(4, (212.0, 419.3, 396.4, 603.7), (250, 750), (0, 3.5))),
    'maxv400': dict(pdf='e2330.pdf', pub='E-2330', title='KODAK MAX Versatility Film (400), June 2001: the GOLD MAX 400 of 2000 under its next name', name='Kodak Gold Max 400',
        logHref=-1.44,
        char=(2, (362.7, 84.4, 547.2, 268.9), (-4, 2), (0, 4)),
        sens=(2, (362.7, 339.3, 563.2, 490.8), (250, 750), (0, 4)),
        dye=(3, (74.8, 111.4, 259.2, 295.7), (400, 750), (0, 2.5))),
    # Gold 100 (GA 100-6), the film's last emulsion; its own characteristic curves, the spectral plots shared with Gold 200.
    # The sheet prints Log H Ref as "0.84" with the sign lost to the bar notation: Gold 200, a stop faster, is -1.14.
    'gold100': dict(pdf='e7022_2007.pdf', pub='E-7022 (February 2007)', title='KODAK GOLD 100 and 200 Films: GOLD 100, film code GA', name='Kodak Gold 100',
        logHref=-0.84, dyes='film_gold200.json', tails='film_gold200.json',
        char=(3, (81.7, 83.4, 266.2, 267.9), (-3, 1), (0, 4)),
        sens=(3, (350.9, 54.4, 551.4, 205.9), (250, 750), (0, 4)), sens_strips=True,
        dye=(3, (357.1, 297.8, 541.4, 482.1), (400, 700), (0, 2.5))),
}
key = sys.argv[1]; cfg = SHEETS[key]
doc = fitz.open(HERE + 'sheets/' + cfg['pdf'])

def curves_in(spec, min_items=20):
    """Each stroked path inside the frame with enough segments, split into runs of joined segments; in data units."""
    pg, R, X, Y = spec
    out = []
    for g in doc[pg].get_drawings():
        if g['type'] != 's': continue
        r = g['rect']
        if not (r.x0 >= R[0] - 1 and r.x1 <= R[2] + 1 and r.y0 >= R[1] - 1 and r.y1 <= R[3] + 1): continue
        if len(g['items']) < min_items or any(it[0] == 're' for it in g['items']): continue
        runs, cur, last = [], [], None
        for it in g['items']:
            if it[0] == 'l': a, b = it[1], it[2]
            elif it[0] == 'c': a, b = it[1], it[4]
            else: continue
            if last is not None and (abs(a.x - last.x) > 0.6 or abs(a.y - last.y) > 0.6):
                if g.get('dashes', '[] 0').startswith('[]'): runs.append(cur); cur = []   # a new subpath (dashes: keep going)
            cur += [(a.x, a.y), (b.x, b.y)]; last = b
        runs.append(cur)
        for run in runs:
            if len(run) < 10: continue
            p = np.array(run)
            x = X[0] + (p[:, 0] - R[0]) / (R[2] - R[0]) * (X[1] - X[0])
            y = Y[0] + (R[3] - p[:, 1]) / (R[3] - R[1]) * (Y[1] - Y[0])
            o = np.argsort(x); out.append(np.stack([x[o], y[o]], 1))
    return out

# characteristic curves: join runs that continue one another, then B over G over R
runs = curves_in(cfg['char'])
chains = []
for r in sorted(runs, key=lambda r: r[0, 0]):
    for c in chains:
        if 0 <= r[0, 0] - c[-1, 0] < 0.08 and abs(r[0, 1] - c[-1, 1]) < 0.08: c_idx = chains.index(c); chains[c_idx] = np.vstack([c, r]); break
    else: chains.append(r)
chains = [c for c in chains if c[-1, 0] - c[0, 0] > 1.5]
assert len(chains) == 3, f'expected 3 characteristic curves, found {len(chains)}'
B, G, Rc = sorted(chains, key=lambda c: -np.mean(c[:, 1]))
um4 = json.load(open(root + 'data/film_ultramax400.json'))
dyes = json.load(open(root + 'data/' + cfg.get('dyes', 'film_ultramax400.json')))
LE = np.array(um4['log_exposure'])
def curve(pts):
    x = pts[:, 0] - cfg['logHref']; y = pts[:, 1]
    m = x > x.max() - 0.6; slope = np.polyfit(x[m], y[m], 1)[0]
    out = np.interp(LE, x, y); hi = LE > x.max(); out[hi] = y[-1] + slope * (LE[hi] - x.max())
    return out - y.min()
dc = np.stack([curve(Rc), curve(G), curve(B)], 1)
print('D-min R G B', [round(float(c[:, 1].min()), 3) for c in (Rc, G, B)], ' log H range', round(float(Rc[0, 0]), 2), round(float(Rc[-1, 0]), 2))
model = {'model_type': 'cdfs', 'centers': [], 'amplitudes': [], 'sigmas': []}
m = (LE > -2.8) & (LE < 2.3)
for k in range(3):
    def f(p):
        c, a, s = p[0:3], p[3:6], p[6:9]
        return sum(a[j] * norm.cdf((LE[m] - c[j]) / s[j]) for j in range(3)) - dc[m, k]
    r = least_squares(f, [-1.2, 0.2, 1.6, 0.7, 0.7, 0.7, 0.5, 0.5, 0.5], bounds=([-4] * 3 + [0] * 3 + [0.15] * 3, [4] * 3 + [3] * 3 + [1.5] * 3))
    o = np.argsort(r.x[0:3])
    model['centers'].append(list(r.x[0:3][o])); model['amplitudes'].append(list(r.x[3:6][o])); model['sigmas'].append(list(r.x[6:9][o]))

# spectral sensitivities: one path per layer, told apart by where it peaks
WL = np.arange(380, 781, 5.0)
def strip_curves(spec):
    """Curves drawn as outlined pieces a few points wide (E-7022, 2007): stitch the pieces back into curves, end to
    end, each piece's centre line taken as the mean of its outline. Pieces that pause on the plot floor break a
    curve; a short low piece (a layer's secondary blue response) joins the layer whose main curve starts next."""
    pg, R, X, Y = spec
    bits = []
    for g in doc[pg].get_drawings():
        r = g['rect']
        if 'f' not in g['type'] or r.width > 6 or not (r.x0 >= R[0] - 1 and r.x1 <= R[2] + 1 and r.y0 >= R[1] - 1 and r.y1 <= R[3] + 1): continue
        pts = np.array([(q.x, q.y) for it in g['items'] if it[0] == 'l' for q in (it[1], it[2])])
        yl = pts[np.abs(pts[:, 0] - r.x0) < 0.35, 1].mean(); yr = pts[np.abs(pts[:, 0] - r.x1) < 0.35, 1].mean()
        bits.append((r.x0, r.x1, yl, yr))
    chains = []
    for b in sorted(bits):
        best = min((c for c in chains if abs(c[-1][1] - b[0]) < 0.3 and abs(c[-1][3] - b[2]) < 2.0), key=lambda c: abs(c[-1][3] - b[2]), default=None)
        (best.append(b) if best is not None else chains.append([b]))
    out = []
    for c in chains:
        px = np.array([c[0][0]] + [b[1] for b in c]); py = np.array([c[0][2]] + [b[3] for b in c])
        x = X[0] + (px - R[0]) / (R[2] - R[0]) * (X[1] - X[0]); y = Y[0] + (R[3] - py) / (R[3] - R[1]) * (Y[1] - Y[0])
        out.append(np.stack([x, y], 1))
    main = sorted([c for c in out if c[:, 1].max() > 1.5], key=lambda c: c[np.argmax(c[:, 1]), 0])
    for c in out:
        if c[:, 1].max() > 1.5: continue
        after = [m for m in main if m[0, 0] >= c[-1, 0] - 1]
        if not after: continue
        m = min(after, key=lambda m: m[0, 0] - c[-1, 0]); i = next(i for i, mm in enumerate(main) if mm is m)
        main[i] = np.vstack([c, m])
    for c in main: c[c[:, 1] < 0.04, 1] = -1.0   # resting on the floor: below the plot, call it a decade under it
    return main
sc = strip_curves(cfg['sens']) if cfg.get('sens_strips') else sorted(curves_in(cfg['sens'], 40), key=lambda c: c[np.argmax(c[:, 1]), 0])
assert len(sc) == 3, f'expected 3 sensitivity curves, found {len(sc)}'
def sens(c):
    out = np.interp(WL, c[:, 0], c[:, 1], left=np.nan, right=np.nan); return out
ls = np.stack([sens(sc[2]), sens(sc[1]), sens(sc[0])], 1); ls -= np.nanmax(ls, 0)
for k in range(3):   # never leave a gap inside a curve: the engine reads an interior gap as full sensitivity
    v = ls[:, k]; ok = np.where(~np.isnan(v))[0]
    if len(ok): v[ok[0]:ok[-1] + 1] = np.interp(WL[ok[0]:ok[-1] + 1], WL[ok], v[ok])
if cfg.get('tails'):   # past the ends of the sheet's curves, follow the shape of a profile that shares the plot
    tl = np.array([[np.nan if v is None else v for v in r] for r in json.load(open(root + 'data/' + cfg['tails']))['log_sensitivity']])
    for k in range(3):
        v = ls[:, k]; ok = np.where(~np.isnan(v))[0]
        for i, j in ((range(0, ok[0]), ok[0]), (range(ok[-1] + 1, len(WL)), ok[-1])):
            for q in i:
                if not np.isnan(tl[q, k]): v[q] = max(v[j] + tl[q, k] - tl[j, k], -5)
print('sensitivity peaks', [int(WL[np.nanargmax(ls[:, k])]) for k in range(3)], 'nm (R G B layers)')

# D-min and midscale neutral
dd = sorted(curves_in(cfg['dye'], 40), key=lambda c: np.mean(c[:, 1]))
dmin = np.interp(WL, dd[0][:, 0], dd[0][:, 1], left=np.nan, right=np.nan); mid = np.interp(WL, dd[-1][:, 0], dd[-1][:, 1], left=np.nan, right=np.nan)
cd = np.array([[np.nan if v is None else v for v in row] for row in dyes['channel_density']])
ok = ~np.isnan(dmin) & ~np.isnan(mid) & ~np.isnan(cd).any(1)
amt, *_ = np.linalg.lstsq(cd[ok], (mid - dmin)[ok], rcond=None); res = cd[ok] @ amt - (mid - dmin)[ok]
print('midscale neutral from', cfg.get('dyes', 'film_ultramax400.json'), 'dyes: amounts', amt.round(3), 'rms residual', np.sqrt(np.mean(res ** 2)).round(3))
# where the sheet stops short of 380 nm or 750 nm, carry its D-min flat
base = dmin.copy(); base[WL < 400] = np.nan   # (below 400 nm the sheets' D-min climbs into the UV absorber; prints don't see it)
good = ~np.isnan(base); base[~good & (WL < WL[good][0])] = base[good][0]; base[~good & (WL > WL[good][-1])] = base[good][-1]
tolist = lambda a: [None if (isinstance(v, float) and np.isnan(v)) else round(float(v), 5) for v in a]
prof = {
    'stock': 'kodak_' + key, 'name': cfg['name'], 'type': 'negative', 'support': 'film', 'channel_order': 'RGB',
    'wavelengths': WL.tolist(), 'log_sensitivity': [tolist(r) for r in ls], 'channel_density': dyes['channel_density'],
    'base_density': tolist(base), 'log_exposure': LE.tolist(), 'density_curves': [tolist(r) for r in dc], 'density_curves_model': model,
    'source': f"Curves extracted from the vector graphics of KODAK Publication {cfg['pub']} ({cfg['title']}): characteristic curves, spectral sensitivity, D-min. Dye spectra (channel_density) from the spektrafilm " + ('kodak_gold_200' if cfg.get('dyes') == 'film_gold200.json' else 'kodak_ultramax_400') + " profile by Andrea Volpato, CC BY-SA 4.0.",
    'license': f"CC BY-SA 4.0 (dye spectra); curve data digitised from Kodak {cfg['pub']}",
}
json.dump(prof, open(root + f'data/film_{key}.json', 'w'))
print('wrote', f'data/film_{key}.json')
