import pymupdf as fitz, json, numpy as np
def bez(it, n=16):
    P = [it[1], it[2], it[3], it[4]]
    return [tuple(((1-t)**3*P[0].x+3*(1-t)**2*t*P[1].x+3*(1-t)*t*t*P[2].x+t**3*P[3].x, (1-t)**3*P[0].y+3*(1-t)**2*t*P[1].y+3*(1-t)*t*t*P[2].y+t**3*P[3].y)) for t in [i/n for i in range(n+1)]]
# (pdf, page, frame rect, x(nm)->pt mapping (nm0,pt0,nm1,pt1), y mapping (v0,pt0,v1,pt1))
SPEC = {
 'trix':  ('pdf/f4017.pdf', 7, (75, 292, 275, 443), (250, 75.58, 700, 256.32), (0, 442.50, 4, 293.17)),
 'plusx': ('pdf/f4018.pdf', 8, (86, 63, 286, 214), (250, 87, 750, 287), (0, 176, 3, 64)),
 'tmax':  ('pdf/f4043.pdf', 10, (86, 288, 286, 440), (250, 86, 750, 286), (0, 440, 4, 288)),
}
out = {}
for k, (f, pg, R, X, Y) in SPEC.items():
    p = fitz.open(f)[pg]
    cands = []
    for g in p.get_drawings():
        if g['type'] != 's': continue
        r = g['rect']
        if not (r.x0 >= R[0]-1 and r.x1 <= R[2]+1 and r.y0 >= R[1]-1 and r.y1 <= R[3]+1): continue
        segs = []
        for it in g['items']:
            if it[0] == 'l': segs.append((it[1], it[2]))
            elif it[0] == 'c':
                b = bez(it); segs += [(fitz.Point(*b[i]), fitz.Point(*b[i+1])) for i in range(len(b)-1)]
        # drop straight horizontal/vertical grid lines
        segs = [s for s in segs if not (abs(s[0].x-s[1].x) < 0.01 or abs(s[0].y-s[1].y) < 0.01) or (abs(s[0].x-s[1].x) < 3 and abs(s[0].y-s[1].y) < 3)]
        pts = [(q.x, q.y) for s in segs for q in s]
        if len(pts) > 20: cands.append((g.get('dashes'), pts))
    curves = []
    for dash, pts in cands:
        a = np.array(pts)
        nm = X[0] + (a[:, 0]-X[1]) * (X[2]-X[0])/(X[3]-X[1])
        v = Y[0] + (a[:, 1]-Y[1]) * (Y[2]-Y[0])/(Y[3]-Y[1])
        o = np.argsort(nm); curves.append({'dash': str(dash), 'nm': nm[o].round(1).tolist(), 'logS': v[o].round(3).tolist()})
    curves.sort(key=lambda c: -np.mean(c['logS']))
    for c in curves: print(k, c['dash'][:16], len(c['nm']), 'nm', c['nm'][0], c['nm'][-1], 'logS', min(c['logS']), max(c['logS']))
    out[k] = curves
json.dump(out, open('digitised/spectral_raw.json', 'w'))
