"""Film profiles for two Kodak colour reversal (slide) films, read straight out of the vector graphics of their data
sheets: characteristic curves (Status A, falling: a slide is a positive), spectral sensitivity of the three layers,
the three dyes' spectral densities and the modulation transfer curve.

  kodachrome64   KODACHROME 64 Professional Film, Process K-14 (E-55, June 2009, page 4)
  e100vs         EKTACHROME E100VS Professional Film, Process E-6 (E-163, 2001, page 5)

Unlike the colour-negative sheets, these give each dye on its own (normalised to a visual neutral of 1.0), so the
dye spectra are the films' own. The log exposure axis is taken relative to the mid-grey exposure the engine uses for
the film's ISO speed (spectra.js midgrayH). Usage: python3 tools/slides/build_slide_film.py kodachrome64|e100vs
(the PDFs in tools/sheets/, from Kodak; not in the repo)"""
import json, os, sys, numpy as np
import pymupdf as fitz
HERE = os.path.dirname(os.path.abspath(__file__)) + '/'
root = HERE + '../../'

# page (0-based) and plot frames in PDF points, with what the frame's edges stand for: (frame, x range, y range)
SHEETS = {
    'kodachrome64': dict(pdf='e55.pdf', pub='E-55 (June 2009)', name='Kodachrome 64', iso=64, page=3, rms=10, process='K-14',
        order='RGB',   # at the top of the curves (D-max) red is densest, then green, then blue
        char=((72.1, 117.5, 256.6, 302.0), (-3, 1), (0, 4)),
        sens=((74.7, 386.8, 275.2, 538.3), (250, 750), (-2, 2)),
        dye=((350.8, 119.6, 535.1, 304.0), (400, 700), (-0.0062, 1.4448)),   # from the tick labels: 0.0 at 305.1 pt, 1.0 at 176.7 pt
        mtf=((350.6, 385.5, 553.1, 538.5), (1, 600), (1, 150))),
    'e100vs': dict(pdf='e163-1.pdf', pub='E-163 (2001)', name='Ektachrome E100VS', iso=100, page=4, rms=11, process='E-6',
        order='BGR',   # blue densest at D-max, red the least
        char=((86.7, 128.0, 271.2, 312.5), (-3, 1), (0, 4)),
        sens=((362.8, 92.5, 563.3, 244.0), (250, 750), (-2, 2)),
        dye=((86.9, 385.9, 271.2, 570.3), (400, 700), (-0.0033, 2.0)),       # 0.0 at 570.6 pt, 2.0 at 386.3 pt
        mtf=((362.7, 359.4, 565.2, 512.4), (1, 600), (1, 200))),
}
key = sys.argv[1]; cfg = SHEETS[key]
page = fitz.open(HERE + '../sheets/' + cfg['pdf'])[cfg['page']]

def bez(it, n=12):
    P = [it[1], it[2], it[3], it[4]]
    return [((1-t)**3*P[0].x+3*(1-t)**2*t*P[1].x+3*(1-t)*t*t*P[2].x+t**3*P[3].x, (1-t)**3*P[0].y+3*(1-t)**2*t*P[1].y+3*(1-t)*t*t*P[2].y+t**3*P[3].y) for t in [i/n for i in range(n+1)]]

def paths(spec, logx=False, logy=False, min_pts=12):
    """Stroked paths inside the frame, split into runs of joined segments, in data units; grid lines dropped."""
    R, X, Y = spec
    tx = (lambda p: 10 ** (np.log10(X[0]) + (p - R[0]) / (R[2] - R[0]) * (np.log10(X[1]) - np.log10(X[0])))) if logx else (lambda p: X[0] + (p - R[0]) / (R[2] - R[0]) * (X[1] - X[0]))
    ty = (lambda p: 10 ** (np.log10(Y[0]) + (R[3] - p) / (R[3] - R[1]) * (np.log10(Y[1]) - np.log10(Y[0])))) if logy else (lambda p: Y[0] + (R[3] - p) / (R[3] - R[1]) * (Y[1] - Y[0]))
    out = []
    for g in page.get_drawings():
        if g['type'] != 's': continue
        r = g['rect']
        if not (r.x0 >= R[0] - 1 and r.x1 <= R[2] + 1 and r.y0 >= R[1] - 1 and r.y1 <= R[3] + 1): continue
        if any(it[0] == 're' for it in g['items']): continue
        runs, cur, last = [], [], None
        for it in g['items']:
            if it[0] == 'l': pts = [(it[1].x, it[1].y), (it[2].x, it[2].y)]
            elif it[0] == 'c': pts = bez(it)
            else: continue
            a = pts[0]
            straight = it[0] == 'l' and (abs(pts[0][0] - pts[1][0]) < 0.05 or abs(pts[0][1] - pts[1][1]) < 0.05) and (abs(pts[0][0] - pts[1][0]) > 4 or abs(pts[0][1] - pts[1][1]) > 4)
            if straight or (last is not None and (abs(a[0] - last[0]) > 0.6 or abs(a[1] - last[1]) > 0.6)):
                if len(cur) >= min_pts: runs.append(cur)
                cur = []
                if straight: last = None; continue
            cur += pts; last = pts[-1]
        if len(cur) >= min_pts: runs.append(cur)
        for run in runs:
            p = np.array(run); x, y = tx(p[:, 0]), ty(p[:, 1])
            o = np.argsort(x); out.append(np.stack([x[o], y[o]], 1))
    return out

def chain(runs, gap=0.1, minspan=0):
    """join runs that continue one another (left to right)"""
    chains = []
    for r in sorted(runs, key=lambda r: r[0, 0]):
        for i, c in enumerate(chains):
            if -0.02 <= r[0, 0] - c[-1, 0] < gap and abs(r[0, 1] - c[-1, 1]) < gap * 2: chains[i] = np.vstack([c, r]); break
        else: chains.append(r)
    return [c for c in chains if c[-1, 0] - c[0, 0] > minspan]

# ---- characteristic curves: three falling curves; which is which from their order at D-max
ch = chain(paths(cfg['char']), 0.08, 1.5)
print('char curves', len(ch), [(round(c[0, 0], 2), round(c[-1, 0], 2), round(c[:, 1].max(), 2), round(c[:, 1].min(), 2)) for c in ch])
assert len(ch) == 3, 'expected 3 characteristic curves'
top = sorted(ch, key=lambda c: -c[:, 1].max())
byname = dict(zip(cfg['order'], top))
mid = np.log10(0.65 * 12.5 / cfg['iso'])   # spectra.js midgrayH: the engine's mid-grey exposure for this ISO
LE = np.round(np.arange(-3.2, 3.61, 0.05), 3)
def curve(c):
    x = c[:, 0] - mid; y = c[:, 1]
    xs, idx = np.unique(np.round(x, 3), return_index=True); ys = y[idx]
    out = np.interp(LE, xs, ys)
    lo = LE < xs[0]; out[lo] = ys[0]                       # under-exposed: the film's D-max (all dye stays)
    hi = LE > xs[-1]; out[hi] = ys[-1]                     # over-exposed: D-min
    return out
dc = np.stack([curve(byname['R']), curve(byname['G']), curve(byname['B'])], 1)
print('D-max R G B', dc[0].round(2), ' D-min', dc[-1].round(2), ' at mid-grey', dc[np.argmin(np.abs(LE))].round(2))

# ---- spectral sensitivity: three humps, told apart by where they peak
WL = np.arange(380, 781, 5.0)
sc = sorted(chain(paths(cfg['sens'], min_pts=6), 6, 30), key=lambda c: c[np.argmax(c[:, 1]), 0])
print('sensitivity curves', [(round(c[0, 0]), round(c[-1, 0]), round(c[np.argmax(c[:, 1]), 0])) for c in sc])
# keep the three biggest, one per peak region
picks = []
for lo_, hi_ in ((380, 500), (500, 590), (590, 720)):
    cand = [c for c in sc if lo_ <= c[np.argmax(c[:, 1]), 0] < hi_]
    picks.append(max(cand, key=lambda c: c[-1, 0] - c[0, 0]))
def sens(c):
    xs, idx = np.unique(np.round(c[:, 0], 1), return_index=True); ys = c[idx, 1]
    v = np.interp(WL, xs, ys, left=np.nan, right=np.nan)
    # beyond the sheet's curve: falling a decade per 8 nm from its last point (the sheets stop at about 2 decades down)
    for i in np.where(np.isnan(v))[0]:
        v[i] = (ys[0] - (xs[0] - WL[i]) / 8) if WL[i] < xs[0] else (ys[-1] - (WL[i] - xs[-1]) / 8)
    return np.maximum(v, -6)
ls = np.stack([sens(picks[2]), sens(picks[1]), sens(picks[0])], 1); ls -= ls.max(0)
print('sensitivity peaks R G B', [int(WL[np.argmax(ls[:, k])]) for k in range(3)])

# ---- dyes: yellow (blue-absorbing), magenta, cyan, and the visual neutral (their sum)
dd = chain(paths(cfg['dye'], min_pts=8), 15, 60)
print('dye curves', [(round(c[0, 0]), round(c[-1, 0]), round(c[np.argmax(c[:, 1]), 0]), round(c[:, 1].max(), 2)) for c in dd])
neutral = max(dd, key=lambda c: np.mean(c[:, 1]))
rest = [c for c in dd if c is not neutral and c[-1, 0] - c[0, 0] > 150]
def peak(c): return c[np.argmax(c[:, 1]), 0]
yel = max([c for c in rest if peak(c) < 500], key=lambda c: c[:, 1].max())
mag = max([c for c in rest if 500 <= peak(c) < 590], key=lambda c: c[:, 1].max())
cya = max([c for c in rest if peak(c) >= 590], key=lambda c: c[:, 1].max())
def spec(c):
    xs, idx = np.unique(np.round(c[:, 0], 1), return_index=True); ys = c[idx, 1]
    v = np.interp(WL, xs, ys, left=np.nan, right=np.nan)
    # the sheets plot 400–700 nm: carry the ends out with a gentle fall (cyan's red tail, yellow's violet tail)
    for i in np.where(np.isnan(v))[0]:
        v[i] = ys[0] * np.exp(-(xs[0] - WL[i]) / 40) if WL[i] < xs[0] else ys[-1] * np.exp(-(WL[i] - xs[-1]) / 40)
    return np.maximum(v, 0)
dyes = np.stack([spec(cya), spec(mag), spec(yel)], 1)
vn = spec(neutral); s = dyes.sum(1); ok = (WL >= 420) & (WL <= 680)
print('neutral = sum of dyes? rms', np.sqrt(np.mean((s[ok] - vn[ok]) ** 2)).round(3), ' peaks C M Y', [int(WL[np.argmax(dyes[:, k])]) for k in range(3)])

# ---- MTF (log–log): the high-frequency end gives the Gaussian spread of light in the emulsion
mt = paths(cfg['mtf'], logx=True, logy=True, min_pts=6)
mt = [c for c in mt if c[-1, 0] / c[0, 0] > 5]
sig = []
for c in mt:
    f, r = c[:, 0], c[:, 1] / 100
    m = (r < 0.8) & (r > 0.05)
    if m.sum() < 3: continue
    # r = exp(-2 π² σ² f²): ln r = −2π² σ² f²  (σ in mm, f in cycles/mm)
    s2 = -np.sum(np.log(r[m]) * f[m] ** 2) / np.sum(2 * np.pi ** 2 * f[m] ** 4)
    sig.append(1000 * np.sqrt(s2))
print('MTF curves', len(mt), ' Gaussian σ (µm)', np.round(sig, 2))

tolist = lambda a: [None if (isinstance(v, float) and np.isnan(v)) else round(float(v), 5) for v in a]
dmin = dc[-1]
base = np.full(len(WL), float(np.min(dmin)) * 0.6)   # the clear film: a little of D-min is base, the rest dye and stain that the curves already hold
prof = {
    'stock': 'kodak_' + key, 'name': cfg['name'], 'type': 'reversal', 'support': 'film', 'channel_order': 'RGB', 'reversal': True,
    'process': cfg['process'], 'iso': cfg['iso'], 'rms': cfg['rms'],
    'wavelengths': WL.tolist(), 'log_sensitivity': [tolist(r) for r in ls], 'channel_density': [tolist(r) for r in dyes],
    'visual_neutral': tolist(vn),
    'base_density': tolist(base), 'log_exposure': LE.tolist(), 'density_curves': [tolist(r) for r in dc],
    'mtf_sigma_um': [round(float(v), 2) for v in sig],
    'source': f"Curves extracted from the vector graphics of KODAK Publication {cfg['pub']} ({cfg['name']}, Process {cfg['process']}): characteristic curves (Status A), spectral sensitivity, spectral dye density, modulation transfer. Log exposure relative to the mid-grey exposure for ISO {cfg['iso']}.",
}
json.dump(prof, open(root + f'data/film_{key}.json', 'w'))
print('wrote', f'data/film_{key}.json')
