// Kodak's contrast index, on its own (tools/bw/calibrate_bw.mjs has the same, inside a script that runs a fit when imported)
import * as S from '../../js/spectra.js';
export function contrastIndex(logH, D) {
  const bf = D[0]; let i = 1; while (i < D.length && D[i] < bf + 0.1) i++;
  if (i >= D.length) return 0;
  const x0 = logH[i - 1] + (bf + 0.1 - D[i - 1]) / Math.max(1e-9, D[i] - D[i - 1]) * (logH[i] - logH[i - 1]), y0 = bf + 0.1;
  let p1 = null, p2 = null;
  for (let x = x0; x <= logH[logH.length - 1]; x += 0.002) {
    const y = S.interpCurve(logH, D, x), r = Math.hypot(x - x0, y - y0);
    if (!p1 && r >= 0.2) p1 = [x, y]; if (r >= 2.2) { p2 = [x, y]; break; }
  }
  if (!p2) { const x = logH[logH.length - 1]; p2 = [x, S.interpCurve(logH, D, x)]; }
  return (p2[1] - p1[1]) / (p2[0] - p1[0]);
}
