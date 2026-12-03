"""Build a film profile for Kodak Ultra Max 800 (the Gold 800 / Gold Max 800 line) from
the vector curves of Kodak publication E-7024 (Dec 2007), extracted with PyMuPDF into
tools/e7024_vectors.json. E-7024 gives characteristic curves, spectral sensitivities,
D-min and a midscale-neutral spectral density, but not the three dyes separately, so the
dye spectra are borrowed from the Ultra Max 400 profile (same Gold family) and checked
against the published midscale neutral."""
import json, numpy as np
from scipy.optimize import least_squares
from scipy.stats import norm
root = '/home/claude/goldinfinity/'
raw = json.load(open(root + 'tools/e7024_vectors.json'))
um4 = json.load(open(root + 'data/film_ultramax400.json'))
WL = np.arange(380, 781, 5.0)
LOGH_REF = -1.74   # E-7024 "Log H ref": normal exposure of a mid-grey at box speed

# characteristic curves: subpaths are B, G, then R in two pieces
ch = raw['char']
B = np.array(ch[0]); G = np.array(ch[1]); R = np.array(ch[2] + ch[3][1:])
LE = np.array(um4['log_exposure'])                     # -3 .. 4, relative to Log H ref
def curve(pts):
    x = pts[:, 0] - LOGH_REF; y = pts[:, 1]
    o = np.argsort(x); x, y = x[o], y[o]
    # straight-line extrapolation past the end of the published curve (last 0.6 log)
    m = x > x.max() - 0.6; slope = np.polyfit(x[m], y[m], 1)[0]
    out = np.interp(LE, x, y)
    hi = LE > x.max(); out[hi] = y[-1] + slope * (LE[hi] - x.max())
    return out - y.min()   # density over D-min, as in the other profiles
dc = np.stack([curve(R), curve(G), curve(B)], 1)

# 3-sub-layer CDF model of each record (initial guess for the grain calibration)
model = {'model_type': 'cdfs', 'centers': [], 'amplitudes': [], 'sigmas': []}
m = (LE > -2.8) & (LE < 2.3)   # where the sheet has data
for k in range(3):
    def f(p):
        c, a, s = p[0:3], p[3:6], p[6:9]
        return sum(a[j] * norm.cdf((LE[m] - c[j]) / s[j]) for j in range(3)) - dc[m, k]
    r = least_squares(f, [-1.2, 0.2, 1.6, 0.7, 0.7, 0.7, 0.5, 0.5, 0.5], bounds=([-4] * 3 + [0] * 3 + [0.15] * 3, [4] * 3 + [3] * 3 + [1.5] * 3))
    o = np.argsort(r.x[0:3])
    model['centers'].append(list(r.x[0:3][o])); model['amplitudes'].append(list(r.x[3:6][o])); model['sigmas'].append(list(r.x[6:9][o]))
    print('RGB'[k], 'cdf fit rms', np.sqrt(np.mean(r.fun ** 2)).round(4))

# spectral sensitivities (log): yellow-forming = 18 + 19a; magenta = 19b + 20 + 21a; cyan = 21b + 22 + 23 + 24
S = {k: [] for k in range(18, 25)}
for k, pts in raw['sens']: S[k].append(np.array(pts))
yel = np.vstack([S[18][0], S[19][0]]); mag = np.vstack([S[19][1], S[20][0], S[21][0]]); cya = np.vstack([S[21][1], S[22][0], S[23][0], S[24][0]])
def sens(pts):
    o = np.argsort(pts[:, 0]); x, y = pts[o, 0], pts[o, 1]
    out = np.interp(WL, x, y, left=np.nan, right=np.nan)
    return out - 3.0   # agx convention: log sensitivity with peaks near 0 (only relative values matter)
ls = np.stack([sens(cya), sens(mag), sens(yel)], 1)
ls -= np.nanmax(ls, 0)

# base (D-min) and midscale neutral
dye_pts = {k: np.vstack([np.array(p) for kk, p in raw['dye'] if kk == k]) for k in (18, 19)}
def spec(pts):
    o = np.argsort(pts[:, 0]); return np.interp(WL, pts[o, 0], pts[o, 1], left=np.nan, right=np.nan)
dmin = spec(dye_pts[18]); mid = spec(dye_pts[19])
cd = np.array([[np.nan if v is None else v for v in row] for row in um4['channel_density']])
ok = ~np.isnan(dmin) & ~np.isnan(mid) & ~np.isnan(cd).any(1)
amt, *_ = np.linalg.lstsq(cd[ok], (mid - dmin)[ok], rcond=None)
res = (cd[ok] @ amt) - (mid - dmin)[ok]
print('midscale neutral from Ultra Max 400 dyes: amounts', amt.round(3), 'rms residual', np.sqrt(np.mean(res ** 2)).round(3), 'max', np.abs(res).max().round(3))
base = np.where(np.isnan(dmin), np.nan, dmin)
tolist = lambda a: [None if (isinstance(v, float) and np.isnan(v)) else round(float(v), 5) for v in a]
prof = {
    'stock': 'kodak_ultramax_800', 'name': 'Kodak Ultra Max 800', 'type': 'negative', 'support': 'film', 'channel_order': 'RGB',
    'wavelengths': WL.tolist(),
    'log_sensitivity': [tolist(r) for r in ls], 'channel_density': um4['channel_density'],
    'base_density': tolist(base), 'log_exposure': LE.tolist(), 'density_curves': [tolist(r) for r in dc],
    'density_curves_model': model,
    'source': 'Curves extracted from the vector graphics of KODAK Publication E-7024 (KODAK ULTRA MAX 800 Film, Dec 2007): characteristic curves, spectral sensitivity, D-min. Dye spectra (channel_density) from the spektrafilm kodak_ultramax_400 profile by Andrea Volpato, CC BY-SA 4.0.',
    'license': 'CC BY-SA 4.0 (dye spectra); curve data digitised from Kodak E-7024',
}
json.dump(prof, open(root + 'data/film_ultramax800.json', 'w'))
print('wrote data/film_ultramax800.json; log sens peaks at', [int(WL[np.nanargmax(ls[:, k])]) for k in range(3)], 'nm')
