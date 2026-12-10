// Camera RAW files, decoded in the browser by LibRaw (WebAssembly, loaded the first time a RAW is
// opened). LibRaw demosaics with the camera's white balance and colour matrix into linear sRGB
// primaries, 16 bits, with no brightening and no tone curve.

export const RAW_EXT = /\.(dng|cr2|cr3|crw|nef|nrw|arw|srf|sr2|raf|orf|rw2|rwl|pef|srw|3fr|fff|iiq|erf|mef|mos|mrw|x3f|kdc|dcr|raw)$/i;
export const isRaw = (f) => RAW_EXT.test(f.name) && !f.type.startsWith('image/jpeg');
export const isPhoto = (f) => f.type.startsWith('image/') || RAW_EXT.test(f.name);

let libraw = null;
export async function decodeRaw(f) {
  if (!libraw) { const { default: LibRaw } = await import('./vendor/libraw/index.js'); libraw = new LibRaw(); }
  await libraw.open(new Uint8Array(await f.arrayBuffer()),
    { outputBps: 16, gamm: [1, 1], noAutoBright: true, useCameraWb: true, outputColor: 1, userQual: 3, highlight: 0 });
  const img = await libraw.imageData();
  if (!img || img.colors !== 3 || img.bits !== 16) throw new Error('unexpected RAW output');
  return img; // { width, height, data: Uint16Array RGB }
}

// Box-average a decoded RAW down to at most `maxSide` pixels on its long side.
export function shrink(img, maxSide) {
  let { width: w, height: h, data: d } = img, k = 1;
  while (Math.max(w, h) / k > maxSide) k++;
  if (k === 1) return img;
  const W2 = Math.floor(w / k), H2 = Math.floor(h / k), out = new Uint16Array(W2 * H2 * 3), n = k * k;
  for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) for (let c = 0; c < 3; c++) {
    let a = 0; for (let j = 0; j < k; j++) { const r = ((y * k + j) * w + x * k) * 3 + c; for (let i = 0; i < k; i++) a += d[r + i * 3]; }
    out[(y * W2 + x) * 3 + c] = a / n;
  }
  return { width: W2, height: H2, data: out };
}

// Brightness the way dcraw sets it by default: 1 % of the picture reaches white. Nothing is clipped:
// the brightest 1 % (and anything the sensor held beyond it) stays above 1.0. Capped at 16×.
// Returns the gain from 16-bit codes to linear light (1.0 = white).
export function rawGain(d) {
  const hist = new Uint32Array(4096);
  for (let i = 0; i < d.length; i += 3) hist[Math.max(d[i], d[i + 1], d[i + 2]) >> 4]++;
  let acc = 0, b = 4095; const lim = 0.01 * (d.length / 3);
  for (; b > 0; b--) { acc += hist[b]; if (acc > lim) break; }
  return Math.min(16, 4095 / Math.max(b, 1)) / 65535;
}
