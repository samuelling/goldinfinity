# Black-and-white film profiles and a variable-contrast paper, in the engine's profile format (the fields
# js/spectra.js prepareProfile reads). Films: spectral sensitivity digitised from each Kodak data sheet
# (D = 0.3 above D-min curve), neutral silver, base density from the sheet's curves; the D-76 curve family
# goes in too (bw: {...}) for tools/bw/calibrate_bw.mjs. Paper: two emulsions as in variable-contrast paper.
import json, os, numpy as np
HERE = os.path.dirname(os.path.abspath(__file__)) + '/'
L = np.arange(380, 781, 5.0)
spec = json.load(open(HERE + 'digitised/spectral_raw.json')); char = json.load(open(HERE + 'digitised/char_raw.json'))
out = HERE + '../../data/'
FILMS = {
  # key: (spectral key, base density, silver colour slope per 100 nm toward blue, name, sheet)
  'trix400': ('trix', 0.25, 0.05, 'Tri-X 400 (400TX)', 'Kodak F-4017'),
  'plusx125': ('plusx', 0.23, 0.05, 'Plus-X 125 (125PX)', 'Kodak F-4018'),
  'tmax400': ('tmax', 0.19, 0.02, 'T-MAX 400 (400TMY)', 'Kodak F-4043'),
  'techpan': ('techpan', 0.11, 0.03, 'Technical Pan (TP)', 'Kodak P-255 (2003)'),   # ESTAR-AH base with its 0.1 neutral density built in
  'p3200': ('p3200', 0.2, 0.02, 'T-MAX P3200 (P3200TMZ)', 'Kodak F-4001 (2018)'),
}
def sens(key):
    cs = [c for c in spec[key] if c['nm'][-1] - c['nm'][0] > 150]
    c = max(cs, key=lambda c: np.mean(c['logS']))           # the D = 0.3 curve (needs least light)
    nm, v = np.array(c['nm']), np.array(c['logS'])
    o = np.argsort(nm); nm, v = nm[o], v[o]
    s = np.interp(L, nm, v)
    s[L > nm[-1]] = v[-1] - (L[L > nm[-1]] - nm[-1]) * 0.25  # beyond the plotted red edge: falling a decade per 4 nm
    s[L < nm[0]] = v[0]
    return s - s.max()                                     # relative: the calibration sets the speed
for k, (sk, base, warm, name, sheet) in FILMS.items():
    s = sens(sk)
    ag = 1 + warm * (555 - L) / 100                        # developed silver: nearly neutral, a little denser in the blue
    ref = char[sk]['curves']
    le = np.linspace(-4, 1, 101)
    mid = min(ref, key=lambda c: abs(c['min'] - {'trix': 8, 'tmax': 8, 'plusx': 5, 'techpan': 6, 'p3200': 10}[sk]))
    D = np.interp(le, mid['logH'], mid['D'], left=np.nan, right=np.nan)
    prof = {
        'stock': k, 'name': name, 'type': 'negative', 'support': 'film', 'channel_order': 'RGB', 'mono': True,
        'wavelengths': L.tolist(),
        'log_sensitivity': [[round(v, 4)] * 3 for v in s],
        'channel_density': [[round(a, 4), 0, 0] for a in ag],
        'base_density': [base] * len(L),
        'log_exposure': le.round(3).tolist(),
        'density_curves': [[None if np.isnan(d) else round(d, 4)] * 3 for d in D],
        'bw': {'reference': char[sk]['conditions'], 'curves': ref},
        'source': f'Spectral sensitivity and D-76 characteristic curves digitised from the vector graphics of {sheet} (Eastman Kodak / Kodak Alaris). Silver taken as neutral; base density read from the curves.',
    }
    json.dump(prof, open(out + f'film_{k}.json', 'w'))
    print(k, 'peak sens at', L[np.argmax(s)], 'nm; at 650 nm', round(s[L == 650][0], 2), ' base', base)

# ---- variable-contrast paper: a hard emulsion sensitive to blue only, and a soft one sensitised to green, in one coat.
# The soft one rises from a short toe at a steady gradient of 1.25 until its silver runs out; the hard one rises as a
# narrow cumulative normal in log exposure (about 4 at its steepest) and is ten times slower in white light, so with
# no filter the soft emulsion draws the highlights and the hard one joins in the mid-tones: a mid-tone gradient of
# about 2 (grade 2). Densities are the silver's, double pass; what the eye sees is that light plus the 0.45 % the
# glossy surface reflects before it reaches the silver, which caps the black near 2.3.
from scipy.stats import norm
SG, ST, SC, HS, DMX, SURF = 1.45, 0.05, -0.7, 0.25, 3.6, 0.0045
x = np.linspace(-3, 4, 256)
def soft_e():
    u = SG * ST * np.logaddexp(0, (x - SC) / ST)
    return DMX * (1 - np.exp(-u / DMX))
hard_e = lambda: DMX * norm.cdf(x / HS)
blue = np.exp(-0.5 * ((L - 425) / 28) ** 2) * (L < 520) + 1e-6
green = np.exp(-0.5 * ((L - 545) / 18) ** 2) * (L < 590) + 1e-6
paper = {
    'stock': 'vc_paper', 'name': 'Variable-contrast paper', 'type': 'paper', 'support': 'paper', 'channel_order': 'RGB', 'mono': True, 'surface': SURF,
    'wavelengths': L.tolist(),
    'log_sensitivity': [[-8, round(float(np.log10(g)), 4), round(float(np.log10(b)), 4)] for g, b in zip(green, blue)],
    'channel_density': [[1, 1, 1] for _ in L],
    'base_density': [round(0.035 + 0.02 * max(0, (450 - l) / 70), 4) for l in L],    # white paper, a little less white in the violet
    'log_exposure': x.round(4).tolist(),
    'density_curves': [[0, round(float(s_), 5), round(float(h), 5)] for s_, h in zip(soft_e(), hard_e())],
    'design': {'softGradient': SG, 'softToe': ST, 'softOffset': SC, 'hardSigma': HS, 'silverMax': DMX, 'surface': SURF},
    'source': 'GOLD ∞ model of a variable-contrast black-and-white paper: two silver emulsions, blue-sensitive high contrast and green-sensitised low contrast; the filtration between them sets the grade.',
}
json.dump(paper, open(out + 'paper_vc.json', 'w'))
print('paper written')
