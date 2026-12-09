// Fast film filter: the physical model baked into a 33³ colour table per stock (see
// tools/make_luts.mjs), applied on the GPU at full resolution with grain and halation
// measured from the grain-level simulation. Instant, unlike the full simulation, and
// identical in colour and tone to it (minus development adjacency effects).
// Camera RAW files are decoded in the browser by LibRaw (WebAssembly, in a worker) to linear
// light, so highlights the camera kept above white stay above white until the film decides.

const $ = (id) => document.getElementById(id);
let gl = null, progs = {}, data = null, files = [], cur = -1;
const st = { stock: 'ultramax400', exp: 0, grain: 1, halation: true, strength: 1, seed: Math.random() * 1000, showOrig: false, split: 0.5 };
let srcTex = null, lutTexs = {}, haloTex = [null, null], haloFb = [null, null], W = 0, H = 0, HW = 0, HH = 0;
// the picture on the GPU: an sRGB photo (8-bit, display-encoded), or a RAW decoded to linear light (half float)
let srcLinear = false, srcClip = 1;
export const RAW_EXT = /\.(dng|cr2|cr3|crw|nef|nrw|arw|srf|sr2|raf|orf|rw2|rwl|pef|srw|3fr|fff|iiq|erf|mef|mos|mrw|x3f|kdc|dcr|raw)$/i;
const isPhoto = (f) => f.type.startsWith('image/') || RAW_EXT.test(f.name);

const VS = `#version 300 es
in vec2 p; out vec2 uv; void main(){ uv = p*0.5+0.5; gl_Position = vec4(p,0.,1.); }`;
const DEC = `float dec(float x){ return x<=0.04045? x/12.92 : pow((x+0.055)/1.055,2.4); }
vec3 dec3(vec3 c){ return vec3(dec(c.r),dec(c.g),dec(c.b)); }
float enc(float x){ x=clamp(x,0.,1.); return x<=0.0031308? 12.92*x : 1.055*pow(x,1./2.4)-0.055; }
vec3 enc3(vec3 c){ return vec3(enc(c.r),enc(c.g),enc(c.b)); }`;
// halation source (blurred below with σ = 250 µm, taps out to ±3σ): linear light, with clipped highlights assumed brighter than recorded
const FS_DOWN = `#version 300 es
precision highp float; in vec2 uv; uniform sampler2D src; uniform float expo, lin, clipL; out vec4 o; ${DEC}
void main(){ vec3 t = texture(src, vec2(uv.x,1.-uv.y)).rgb; vec3 l = lin>0.5 ? t : dec3(t);
  float m = max(l.r,max(l.g,l.b))/clipL;       // only what the sensor or the JPEG clipped is assumed brighter
  l *= expo*(1.0 + 7.0*smoothstep(0.82,1.0,m)); o = vec4(l,1.); }`;
const FS_BLUR = `#version 300 es
precision highp float; in vec2 uv; uniform sampler2D src; uniform vec2 dir; uniform float sigma; out vec4 o;
void main(){ vec3 s=vec3(0); float w=0.; for(int i=-24;i<=24;i++){ float x=float(i); float k=exp(-0.5*x*x/64.); s+=k*texture(src, uv+dir*x*sigma/8.).rgb; w+=k; } o=vec4(s/w,1.); }`;
const FS_MAIN = `#version 300 es
precision highp float; precision highp sampler3D; in vec2 uv; out vec4 o; ${DEC}
uniform sampler2D src, halo; uniform sampler3D lut; uniform float expo, strength, grainAmt, grainScale, seed, haloOn, lutN, showOrig, split, lin;
uniform vec2 res; uniform vec3 hal; uniform float sigT[36]; // 12 logE x 3 records
float h(vec3 p){ p = fract(p*vec3(443.897,441.423,437.195)); p += dot(p, p.yzx+19.19); return fract((p.x+p.y)*p.z); }
float gn(vec2 c, float ch){ return (h(vec3(c,ch+seed))+h(vec3(c+17.3,ch+seed*1.7))+h(vec3(c-9.1,ch+seed*2.3))-1.5)*2.0; } // ~N(0,1)
float vnoise(vec2 q, float ch){ vec2 i=floor(q), f=fract(q); f=f*f*(3.-2.*f);
  return mix(mix(gn(i,ch),gn(i+vec2(1,0),ch),f.x), mix(gn(i+vec2(0,1),ch),gn(i+vec2(1,1),ch),f.x), f.y)*1.6; }
float sig(int k, float le){ float x = clamp((le+2.5)/0.5, 0., 10.999); int i=int(x); float f=x-float(i); return mix(sigT[i*3+k], sigT[(i+1)*3+k], f); }
void main(){
  vec2 t = vec2(uv.x, 1.-uv.y);
  vec3 c = texture(src, t).rgb;
  vec3 c0 = lin>0.5 ? enc3(c) : c;               // the original as it would show on screen
  if(showOrig>0.5 || uv.x < split){ o = vec4(c0,1.); return; }
  vec3 l = (lin>0.5 ? c : dec3(c))*expo;
  if(haloOn>0.5) l += hal*texture(halo, uv).rgb;
  if(grainAmt>0.){
    vec2 q = t*res/grainScale;
    for(int k=0;k<3;k++){ float le = log(max(l[k],1e-4)/0.18)/log(10.); float s = sig(k,le)*grainAmt;
      l[k] *= pow(10., s*vnoise(q, float(k)*31.7)); }
  }
  vec3 e = enc3(l);
  vec3 f = texture(lut, (e*(lutN-1.)+0.5)/lutN).rgb;
  o = vec4(mix(c0, f, strength), 1.);
}`;

function compile(fs) {
  const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
  const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}
function tex2D(w, h, data, internal = gl.RGBA8, type = gl.UNSIGNED_BYTE) {
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, gl.RGBA, type, data);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  return t;
}
function lutTex(key) {
  if (lutTexs[key]) return lutTexs[key];
  const s = data.stocks[key], N = data.size, bytes = Uint8Array.from(atob(s.lut), (c) => c.charCodeAt(0));
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_3D, t);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, N, N, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_3D, k, v);
  return (lutTexs[key] = t);
}
let quad = null;
function draw(prog, fb, w, h, setup) {
  gl.useProgram(prog); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, w, h);
  gl.bindVertexArray(quad); setup(prog); gl.drawArrays(gl.TRIANGLES, 0, 3);
}
const U = (p, n) => gl.getUniformLocation(p, n);

function render() {
  if (!srcTex) return;
  const expo = Math.pow(2, st.exp), pxUm = 36000 / Math.max(W, H);
  // halation: light reflected off the film base returns as a halo ~2x the base thickness (125 µm)
  if (st.halation) {
    draw(progs.down, haloFb[0], HW, HH, (p) => { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, srcTex); gl.uniform1i(U(p, 'src'), 0); gl.uniform1f(U(p, 'expo'), expo); gl.uniform1f(U(p, 'lin'), srcLinear ? 1 : 0); gl.uniform1f(U(p, 'clipL'), srcClip); });
    const sigPx = 250 / (36000 / Math.max(HW, HH));
    for (const [from, to, dir] of [[0, 1, [1 / HW, 0]], [1, 0, [0, 1 / HH]]]) {
      draw(progs.blur, haloFb[to], HW, HH, (p) => { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, haloTex[from]); gl.uniform1i(U(p, 'src'), 0); gl.uniform2f(U(p, 'dir'), dir[0], dir[1]); gl.uniform1f(U(p, 'sigma'), sigPx); });
    }
  }
  const s = data.stocks[st.stock];
  draw(progs.main, null, W, H, (p) => {
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, srcTex); gl.uniform1i(U(p, 'src'), 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, haloTex[0]); gl.uniform1i(U(p, 'halo'), 1);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_3D, lutTex(st.stock)); gl.uniform1i(U(p, 'lut'), 2);
    gl.uniform1f(U(p, 'expo'), expo); gl.uniform1f(U(p, 'strength'), st.strength); gl.uniform1f(U(p, 'lutN'), data.size);
    gl.uniform1f(U(p, 'lin'), srcLinear ? 1 : 0);
    gl.uniform1f(U(p, 'haloOn'), st.halation ? 1 : 0); gl.uniform3fv(U(p, 'hal'), s.halation);
    // grain: the table is for a 47 µm pixel; finer pixels see fewer grains each (σ ∝ 1/size), down to
    // the size of a dye cloud (~9 µm), below which the noise is spatially smooth
    const cellUm = Math.max(pxUm, 9), scale = cellUm / pxUm;
    gl.uniform1f(U(p, 'grainAmt'), st.grain * data.pxRefUm / cellUm); gl.uniform1f(U(p, 'grainScale'), scale);
    gl.uniform1f(U(p, 'seed'), st.seed); gl.uniform2f(U(p, 'res'), W, H); gl.uniform1f(U(p, 'showOrig'), st.showOrig ? 1 : 0); gl.uniform1f(U(p, 'split'), st.split);
    gl.uniform1fv(U(p, 'sigT'), s.grain.sigLogE.flat());
  });
}

// RAW: LibRaw (loaded the first time a RAW is opened) demosaics with the camera's white balance and
// colour matrix into linear sRGB primaries, 16 bits, no brightening and no tone curve.
let libraw = null;
async function decodeRaw(f) {
  if (!libraw) { const { default: LibRaw } = await import('./vendor/libraw/index.js'); libraw = new LibRaw(); }
  await libraw.open(new Uint8Array(await f.arrayBuffer()),
    { outputBps: 16, gamm: [1, 1], noAutoBright: true, useCameraWb: true, outputColor: 1, userQual: 3, highlight: 0 });
  const img = await libraw.imageData();
  if (!img || img.colors !== 3 || img.bits !== 16) throw new Error('unexpected RAW output');
  return img; // { width, height, data: Uint16Array RGB }
}
// float → IEEE half bits
const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
function half(v) {
  f32[0] = v; const x = u32[0], s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 0xff) - 112, m = x & 0x7fffff;
  if (e <= 0) return s; if (e >= 31) return s | 0x7c00;
  return s | (e << 10) | ((m + 0x1000) >>> 13);
}
// Linear RAW onto the GPU as half floats. Brightness is set the way dcraw does by default, so that
// 1 % of the picture reaches white, but nothing is clipped: the brightest 1 % (and anything the sensor
// held beyond it) stays above 1.0, and lowering Exposure brings it back. The gain is capped at 16×.
function rawTexture(img, maxSide) {
  let { width: w, height: h, data: d } = img, k = 1;
  while (Math.max(w, h) / k > maxSide) k++;
  if (k > 1) { // box-average down to fit the GPU
    const W2 = Math.floor(w / k), H2 = Math.floor(h / k), out = new Uint16Array(W2 * H2 * 3), n = k * k;
    for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) for (let c = 0; c < 3; c++) {
      let a = 0; for (let j = 0; j < k; j++) { const r = ((y * k + j) * w + x * k) * 3 + c; for (let i = 0; i < k; i++) a += d[r + i * 3]; }
      out[(y * W2 + x) * 3 + c] = a / n;
    }
    d = out; w = W2; h = H2;
  }
  const hist = new Uint32Array(4096);
  for (let i = 0; i < d.length; i += 3) hist[Math.max(d[i], d[i + 1], d[i + 2]) >> 4]++;
  let acc = 0, b = 4095; const lim = 0.01 * (d.length / 3);
  for (; b > 0; b--) { acc += hist[b]; if (acc > lim) break; }
  const gain = Math.min(16, 4095 / Math.max(b, 1)), table = new Uint16Array(65536);
  for (let v = 0; v < 65536; v++) table[v] = half(v / 65535 * gain);
  const px = new Uint16Array(d.length);
  for (let i = 0; i < d.length; i++) px[i] = table[d[i]];
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB16F, w, h, 0, gl.RGB, gl.HALF_FLOAT, px);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  return { t, w, h, clip: gain };
}

async function openFile(i) {
  cur = i; const f = files[i], raw = RAW_EXT.test(f.name) && !f.type.startsWith('image/jpeg');
  const max = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 8192);
  let srcW, srcH, sc = 1;
  if (srcTex) { gl.deleteTexture(srcTex); srcTex = null; }
  if (raw) {
    $('finfo').textContent = `${f.name} · decoding the RAW…`;
    let img; try { img = await decodeRaw(f); } catch (e) { $('finfo').textContent = `Couldn't decode ${f.name} as a RAW (${e.message}).`; return false; }
    if (cur !== i) return false;
    const r = rawTexture(img, max);
    srcTex = r.t; W = r.w; H = r.h; srcW = img.width; srcH = img.height; sc = W / srcW;
    srcLinear = true; srcClip = r.clip;
  } else {
    let bmp; try { bmp = await createImageBitmap(f, { imageOrientation: 'from-image' }); } catch { $('finfo').textContent = 'This browser cannot open that file.'; return false; }
    sc = Math.min(1, max / Math.max(bmp.width, bmp.height));
    W = Math.round(bmp.width * sc); H = Math.round(bmp.height * sc); srcW = bmp.width; srcH = bmp.height;
    srcTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
    if (sc < 1) { const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(bmp, 0, 0, W, H); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, c); }
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    srcLinear = false; srcClip = 1;
  }
  gl.bindTexture(gl.TEXTURE_2D, srcTex);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  const cv = $('fcanvas'); cv.width = W; cv.height = H;
  const hs = Math.min(1, 512 / Math.max(W, H)); HW = Math.max(8, Math.round(W * hs)); HH = Math.max(8, Math.round(H * hs));
  for (let k = 0; k < 2; k++) {
    if (haloTex[k]) gl.deleteTexture(haloTex[k]);
    haloTex[k] = tex2D(HW, HH, null, gl.RGBA16F, gl.HALF_FLOAT);
    if (!haloFb[k]) haloFb[k] = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, haloFb[k]); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, haloTex[k], 0);
  }
  $('fdrop').hidden = true; $('fsave').disabled = false; $('fsaveall').hidden = files.length < 2; placeSplit();
  $('finfo').textContent = `${f.name}${raw ? ' · RAW' : ''} · ${srcW} × ${srcH}${sc < 1 ? ` (filtered at ${W} × ${H})` : ''}`;
  renderThumbs(); render();
  return true;
}
function renderThumbs() {
  const s = $('fthumbs'); s.innerHTML = ''; s.hidden = files.length < 2;
  files.forEach((f, i) => { const b = document.createElement('button'); b.className = 'ghost sm' + (i === cur ? ' on' : ''); b.textContent = (i + 1) + ' · ' + f.name.slice(0, 18); b.onclick = () => openFile(i); s.appendChild(b); });
}
const outName = (f) => `${f.name.replace(/\.[^.]+$/, '')} GoldInfinity ${data.stocks[st.stock].name.replace(' ', '')}.jpg`;
const canvasJpeg = () => new Promise((res) => $('fcanvas').toBlob(res, 'image/jpeg', 0.95));
function download(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
async function save() {
  if (cur < 0) return;
  const keep = st.split; st.split = 0; render(); // always save the whole filtered picture
  download(await canvasJpeg(), outName(files[cur]));
  st.split = keep; render();
}
// Every photo loaded, through the same film and settings, into one zip (stored: JPEGs don't compress).
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function zip(entries) { // [{ name, data: Uint8Array }]
  const parts = [], dir = [], enc = new TextEncoder(); let off = 0;
  const now = new Date(), dosT = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1),
    dosD = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const hdr = (n) => new DataView(new ArrayBuffer(n));
  for (const e of entries) {
    const nm = enc.encode(e.name), crc = crc32(e.data), L = hdr(30);
    L.setUint32(0, 0x04034b50, true); L.setUint16(4, 20, true); L.setUint16(6, 0x0800, true); L.setUint16(10, dosT, true); L.setUint16(12, dosD, true); L.setUint32(14, crc, true);
    L.setUint32(18, e.data.length, true); L.setUint32(22, e.data.length, true); L.setUint16(26, nm.length, true);
    parts.push(L, nm, e.data);
    const C = hdr(46);
    C.setUint32(0, 0x02014b50, true); C.setUint16(4, 20, true); C.setUint16(6, 20, true); C.setUint16(8, 0x0800, true); C.setUint16(12, dosT, true); C.setUint16(14, dosD, true); C.setUint32(16, crc, true);
    C.setUint32(20, e.data.length, true); C.setUint32(24, e.data.length, true); C.setUint16(28, nm.length, true); C.setUint32(42, off, true);
    dir.push(C, nm); off += 30 + nm.length + e.data.length;
  }
  const size = dir.reduce((a, x) => a + x.byteLength, 0), E = hdr(22);
  E.setUint32(0, 0x06054b50, true); E.setUint16(8, entries.length, true); E.setUint16(10, entries.length, true); E.setUint32(12, size, true); E.setUint32(16, off, true);
  return new Blob([...parts, ...dir, E], { type: 'application/zip' });
}
let busy = false;
async function saveAll() {
  if (busy || !files.length) return;
  busy = true; const btn = $('fsaveall'), back = cur, keep = st.split; btn.disabled = $('fsave').disabled = true;
  const out = [], names = new Set();
  try {
    for (let i = 0; i < files.length; i++) {
      btn.textContent = `Saving ${i + 1} of ${files.length}…`;
      if (!(await openFile(i))) continue;
      st.split = 0; render();
      let name = outName(files[i]); for (let k = 2; names.has(name); k++) name = outName(files[i]).replace(/\.jpg$/, ` ${k}.jpg`);
      names.add(name);
      out.push({ name, data: new Uint8Array(await (await canvasJpeg()).arrayBuffer()) });
    }
    if (out.length) download(zip(out), `GoldInfinity ${data.stocks[st.stock].name.replace(' ', '')} ${out.length} photos.zip`);
  } finally {
    st.split = keep; busy = false;
    btn.textContent = 'Save all as zip'; btn.disabled = false;
    await openFile(Math.min(back, files.length - 1));
  }
}
function placeSplit() {
  const el = $('fsplit'); el.hidden = cur < 0 || st.split <= 0 || st.split >= 1;
  el.style.left = (100 * st.split) + '%';
  $('fsplitR').textContent = data ? data.stocks[st.stock].name : '';
}
function seg(id, attr, fn) { $(id).addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; for (const x of $(id).children) x.classList.toggle('on', x === b); fn(b.dataset[attr]); }); }

export async function initFilter() {
  gl = $('fcanvas').getContext('webgl2', { preserveDrawingBuffer: true, premultipliedAlpha: false });
  if (!gl) { $('finfo').textContent = 'This browser has no WebGL2.'; return; }
  gl.getExtension('EXT_color_buffer_half_float'); gl.getExtension('EXT_color_buffer_float');
  progs = { down: compile(FS_DOWN), blur: compile(FS_BLUR), main: compile(FS_MAIN) };
  quad = gl.createVertexArray(); gl.bindVertexArray(quad);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  for (const p of Object.values(progs)) { const l = gl.getAttribLocation(p, 'p'); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 2, gl.FLOAT, false, 0, 0); }
  data = await fetch('data/filters.json').then((r) => r.json());
  $('ffile').addEventListener('change', (e) => { files = [...e.target.files].filter(isPhoto); if (files.length) openFile(0); });
  const fr = $('fframe');
  fr.addEventListener('dragover', (e) => { e.preventDefault(); $('fdrop').classList.add('over'); });
  fr.addEventListener('dragleave', () => $('fdrop').classList.remove('over'));
  fr.addEventListener('drop', (e) => { e.preventDefault(); $('fdrop').classList.remove('over'); files = [...e.dataTransfer.files].filter(isPhoto); if (files.length) openFile(0); });
  seg('fstock', 's', (s) => { st.stock = s; placeSplit(); render(); });
  seg('fgrain', 'g', (g) => { st.grain = +g; render(); });
  seg('fhal', 'h', (h) => { st.halation = h === '1'; render(); });
  const upd = () => { $('fexpOut').textContent = (st.exp > 0 ? '+' : st.exp < 0 ? '−' : '') + Math.abs(st.exp).toFixed(1) + ' stops'; $('fstrOut').textContent = Math.round(st.strength * 100) + ' %'; };
  $('fexp').addEventListener('input', () => { st.exp = +$('fexp').value; upd(); render(); });
  $('fstr').addEventListener('input', () => { st.strength = +$('fstr').value; upd(); render(); });
  upd();
  $('fsave').addEventListener('click', save);
  $('fsaveall').addEventListener('click', saveAll);
  $('fnewgrain').addEventListener('click', () => { st.seed = Math.random() * 1000; render(); });
  // swipe across the picture: original on the left of the divider, film on the right
  const cv = $('fcanvas'); let dragging = false;
  const moveTo = (e) => { const r = cv.getBoundingClientRect(); st.split = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); for (const b of $('fview').children) b.classList.toggle('on', b.dataset.v === 'split'); placeSplit(); render(); };
  cv.addEventListener('pointerdown', (e) => { if (cur < 0) return; dragging = true; cv.setPointerCapture(e.pointerId); moveTo(e); });
  cv.addEventListener('pointermove', (e) => { if (dragging) moveTo(e); });
  const end = () => { dragging = false; }; cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  seg('fview', 'v', (v) => { st.split = v === 'split' ? 0.5 : v === 'orig' ? 1 : 0; placeSplit(); render(); });
}
