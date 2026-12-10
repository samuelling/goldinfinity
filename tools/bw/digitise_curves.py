import pymupdf as fitz, json, numpy as np
def bez(it, n=16):
    P = [it[1], it[2], it[3], it[4]]
    return [tuple(((1-t)**3*P[0].x+3*(1-t)**2*t*P[1].x+3*(1-t)*t*t*P[2].x+t**3*P[3].x, (1-t)**3*P[0].y+3*(1-t)**2*t*P[1].y+3*(1-t)*t*t*P[2].y+t**3*P[3].y)) for t in [i/n for i in range(n+1)]]
# film: (pdf, page, frame, x map (logH0, pt0, logH1, pt1), y map (D0, pt0, D1, pt1), times (min) low→high, conditions)
SPEC = {
 'trix':  ('pdf/f4017.pdf', 8, (93, 66, 278, 251), (-4, 93.32, 0, 241.14), (0, 251.88, 4, 67.01), [6, 8, 10, 12], 'D-76, large tank, agitation every minute, 20 C'),
 'tmax':  ('pdf/f4043.pdf', 8, (98, 72, 282, 257), (-4, 94.0, 0, 244.0), (0, 257.0, 4, 72.0), [6, 8, 11], 'D-76, small tank, 20 C'),
 'plusx': ('pdf/f4018.pdf', 6, (370, 86, 554, 271), (-3.5, 370.0, 0, 513.0), (0, 271.0, 3, 86.0), [5, 7, 11], 'D-76, small tank, 20 C'),
}
# refine axis maps from the tick labels where the extractor found them
out = {}
for k, (f, pg, R, X, Y, times, cond) in SPEC.items():
    p = fitz.open(f)[pg]
    curves = []
    for g in p.get_drawings():
        if g['type'] != 's': continue
        r = g['rect']
        if not (r.x0 >= R[0]-1 and r.x1 <= R[2]+1 and r.y0 >= R[1]-1 and r.y1 <= R[3]+1): continue
        pts = []
        for it in g['items']:
            if it[0] == 'l': pts += [(it[1].x, it[1].y), (it[2].x, it[2].y)]
            elif it[0] == 'c': pts += bez(it)
        a = np.array(pts)
        if len(a) < 20 or (a[:, 0].max()-a[:, 0].min()) < 0.6*(R[2]-R[0]) or (a[:,1].max()-a[:,1].min()) < 20: continue
        le = X[0] + (a[:, 0]-X[1])*(X[2]-X[0])/(X[3]-X[1]); D = Y[0] + (a[:, 1]-Y[1])*(Y[2]-Y[0])/(Y[3]-Y[1])
        o = np.argsort(le); le, D = le[o], D[o]
        grid = np.round(np.arange(np.ceil(le[0]*20)/20, le[-1], 0.05), 3)
        Dg = np.interp(grid, le, D)
        curves.append({'dash': str(g.get('dashes')), 'n': len(a), 'logH': grid.tolist(), 'D': Dg.round(3).tolist()})
    curves.sort(key=lambda c: max(c['D']))
    print(k, cond)
    for c, t in zip(curves, times):
        print('  %2d min' % t, c['dash'][:14], c['n'], 'logH %.2f..%.2f' % (c['logH'][0], c['logH'][-1]), 'Dmin %.2f Dmax %.2f' % (min(c['D']), max(c['D'])))
    assert len(curves) == len(times), (k, len(curves))
    out[k] = {'conditions': cond, 'curves': [{'min': t, 'logH': c['logH'], 'D': c['D']} for c, t in zip(curves, times)]}
json.dump(out, open('digitised/char_raw.json', 'w'))
