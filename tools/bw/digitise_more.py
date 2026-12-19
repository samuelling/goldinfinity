"""Technical Pan (P-255, 2003) and T-MAX P3200 (F-4001, 2018): their D-76 curve families, spectral sensitivity and MTF,
read out of the sheets' vector graphics and added to digitised/*.json beside Tri-X, Plus-X and T-MAX 400
(digitise_curves.py, digitise_spectral.py). PDFs in tools/bw/pdf/ (from Kodak; not in the repo).
Usage: python3 tools/bw/digitise_more.py"""
import pymupdf as fitz, json, os, numpy as np
HERE = os.path.dirname(os.path.abspath(__file__)) + '/'
def bez(it, n=16):
    P = [it[1], it[2], it[3], it[4]]
    return [((1-t)**3*P[0].x+3*(1-t)**2*t*P[1].x+3*(1-t)*t*t*P[2].x+t**3*P[3].x, (1-t)**3*P[0].y+3*(1-t)**2*t*P[1].y+3*(1-t)*t*t*P[2].y+t**3*P[3].y) for t in [i/n for i in range(n+1)]]
# per film: pdf; characteristic curves (page, frame, log H range, D range, development times low → high, conditions);
# spectral sensitivity (page, frame, nm range, log S range); MTF (page, frame, cycles/mm range, % range), log–log
SPEC = {
  'techpan': dict(pdf='pdf/p255.pdf',
    char=(10, (86.6, 260.8, 271.1, 445.3), (-3, 1), (0, 4), [6, 8, 10, 12], 'D-76, small tank, agitation at 30-second intervals, 20 C (tungsten, 1/25 s)'),
    spec=(8, (362.7, 66.8, 563.2, 218.3), (250, 750), (-1, 3)),
    mtf=(8, (362.6, 311.3, 565.1, 464.3), (1, 600), (1, 200))),
  'p3200': dict(pdf='pdf/f4001.pdf',
    char=(7, (73.0, 73.3, 247.2, 247.5), (-4, 1), (0, 4), [6, 7.5, 10], 'D-76, small tank, 20 C (daylight); log H moved one decade lower, see shift'),
    # The 2018 sheet's curves sit a decade to the right of the same film's curves in F-4016 (2002, page 26: T-MAX Developer,
    # net 0.1 above fog at log H −3.05 to −3.25, against −2.15 to −2.33 for the 2018 sheet's T-MAX Developer curves), which
    # would make it slower than T-MAX 400. Kodak's nominal speed is EI 1000, as the 2002 placement gives: so one decade lower.
    shift=-1.0,
    spec=(6, (365.6, 318.2, 557.8, 463.4), (250, 750), (-2, 2)),
    mtf=(6, (360.8, 77.8, 563.3, 230.8), (1, 600), (1, 200))),
}
def runs_in(page, R, minpts=10):
    """stroked paths inside the frame, as runs of joined segments (pdf points); dashed curves come back whole"""
    out = []
    for g in page.get_drawings():
        if g['type'] != 's': continue
        r = g['rect']
        if not (r.x0 >= R[0] - 1 and r.x1 <= R[2] + 1 and r.y0 >= R[1] - 1 and r.y1 <= R[3] + 1): continue
        if any(it[0] == 're' for it in g['items']): continue
        dashed = not str(g.get('dashes')).startswith('[]')
        pts, last = [], None
        for it in g['items']:
            if it[0] == 'l':
                a, b = it[1], it[2]
                if (abs(a.x - b.x) < 0.05 or abs(a.y - b.y) < 0.05) and (abs(a.x - b.x) > 5 or abs(a.y - b.y) > 5): continue   # grid line
                seg = [(a.x, a.y), (b.x, b.y)]
            elif it[0] == 'c': seg = bez(it)
            else: continue
            # a jump starts a new subpath (several curves can share one path); dashes are one curve with gaps
            if not dashed and last is not None and (abs(seg[0][0] - last[0]) > 0.6 or abs(seg[0][1] - last[1]) > 0.6):
                if len(pts) >= minpts: out.append((str(g.get('dashes')), np.array(pts)))
                pts = []
            pts += seg; last = seg[-1]
        if len(pts) >= minpts: out.append((str(g.get('dashes')), np.array(pts)))
    return out
lin = lambda v, R0, R1, a, b: a + (v - R0) / (R1 - R0) * (b - a)
char = json.load(open(HERE + 'digitised/char_raw.json')); spec = json.load(open(HERE + 'digitised/spectral_raw.json')); mtf = json.load(open(HERE + 'digitised/mtf_raw.json'))
for k, c in SPEC.items():
    doc = fitz.open(HERE + c['pdf'])
    pg, R, X, Y, times, cond = c['char']
    cs = []
    for dash, a in runs_in(doc[pg], R, 20):
        le = lin(a[:, 0], R[0], R[2], *X) + c.get('shift', 0); D = lin(a[:, 1], R[3], R[1], *Y)
        if le.max() - le.min() < 0.5 * (X[1] - X[0]) or D.max() - D.min() < 0.5: continue
        o = np.argsort(le); le, D = le[o], D[o]
        grid = np.round(np.arange(np.ceil(le[0] * 20) / 20, le[-1], 0.05), 3)
        cs.append({'dash': dash, 'logH': grid.tolist(), 'D': np.interp(grid, le, D).round(3).tolist()})
    cs.sort(key=lambda q: max(q['D']))
    for q, t in zip(cs, times): print(k, '%4.1f min' % t, q['dash'][:12], 'logH %.2f..%.2f' % (q['logH'][0], q['logH'][-1]), 'D %.2f..%.2f' % (min(q['D']), max(q['D'])))
    assert len(cs) == len(times), (k, len(cs))
    char[k] = {'conditions': cond, 'curves': [{'min': t, 'logH': q['logH'], 'D': q['D']} for q, t in zip(cs, times)]}
    pg, R, X, Y = c['spec']
    sc = []
    for dash, a in runs_in(doc[pg], R, 20):
        nm = lin(a[:, 0], R[0], R[2], *X); v = lin(a[:, 1], R[3], R[1], *Y)
        if nm.max() - nm.min() < 150: continue
        o = np.argsort(nm); sc.append({'dash': dash, 'nm': nm[o].round(1).tolist(), 'logS': v[o].round(3).tolist()})
    sc.sort(key=lambda q: -np.mean(q['logS']))
    for q in sc: print(k, 'sens', len(q['nm']), 'nm %.0f..%.0f' % (q['nm'][0], q['nm'][-1]), 'logS %.2f..%.2f' % (min(q['logS']), max(q['logS'])))
    spec[k] = sc
    pg, R, X, Y = c['mtf']
    best = None
    for dash, a in runs_in(doc[pg], R, 10):
        f = 10 ** lin(a[:, 0], R[0], R[2], np.log10(X[0]), np.log10(X[1])); r = 10 ** lin(a[:, 1], R[3], R[1], np.log10(Y[0]), np.log10(Y[1]))
        if f.max() / f.min() < 5: continue
        o = np.argsort(f)
        if best is None or len(f) > len(best[0]): best = (f[o], r[o])
    mtf[k] = {'cpmm': best[0].round(2).tolist(), 'pct': best[1].round(1).tolist()}
    m = (best[1] < 80) & (best[1] > 5)
    s2 = -np.sum(np.log(best[1][m] / 100) * best[0][m] ** 2) / np.sum(2 * np.pi ** 2 * best[0][m] ** 4)
    print(k, 'MTF', len(best[0]), 'points; Gaussian σ from the high-frequency end %.2f µm' % (1000 * np.sqrt(s2)))
json.dump(char, open(HERE + 'digitised/char_raw.json', 'w')); json.dump(spec, open(HERE + 'digitised/spectral_raw.json', 'w')); json.dump(mtf, open(HERE + 'digitised/mtf_raw.json', 'w'))
print('updated digitised/*.json')
