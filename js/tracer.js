// Spectral path tracer (WebGL2). Each sample follows four wavelengths ("hero wavelength"
// sampling) from the film through a thin lens into the scene. Light sources are physical:
// the Sun as a 5778 K black body behind a Rayleigh + aerosol atmosphere, and the scattered
// sky. Output, accumulated per pixel:
//   target 0: ∫ L(λ) λ s_k(λ) dλ for the three colour records k (R, G, B) of the film
//   target 1: CIE XYZ luminance (cd/m²) for the viewfinder and the light meter
// Radiance L is in W m⁻² sr⁻¹ nm⁻¹, so photons per µm² follow from the exposure equation.

import * as S from './spectra.js';
import * as SC from './scene.js';

const NT = (S.TR1 - S.TR0) / 5 + 1; // spectral texture width

const VS = `#version 300 es
in vec2 p; void main(){ gl_Position = vec4(p,0.,1.); }`;

const CH = SC.CHART, WC = SC.WEDGE_CARD;
const FS = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
layout(location=0) out vec4 o0; layout(location=1) out vec4 o1;
uniform sampler2D uAccA, uAccB, uSpec;
uniform vec2 uRes; uniform int uFrame; uniform int uSpp;
uniform vec3 uCamPos, uCamR, uCamU, uCamF; uniform float uImgDist, uApR, uFocus; uniform vec2 uFilm;
uniform vec3 uSunDir; uniform float uSunCos, uSkyA, uSunOn;
uniform sampler2D uScene; uniform int uNS, uNB; uniform float uWedge[11];
const float L0 = ${S.TR0}.0, LR = ${S.TR1 - S.TR0}.0; const int NT = ${NT};
const float PI = 3.14159265359;

uint seed;
uint pcg(uint v){ uint s = v*747796405u+2891336453u; uint w = ((s>>((s>>28u)+4u))^s)*277803737u; return (w>>22u)^w; }
float rnd(){ seed = pcg(seed); return float(seed)/4294967296.0; }

vec4 specRow(int row, float lam){ float x = (lam-L0)/5.0; int i = int(clamp(floor(x),0.0,float(NT-2))); float f = clamp(x-float(i),0.0,1.0);
  return mix(texelFetch(uSpec, ivec2(i,row),0), texelFetch(uSpec, ivec2(i+1,row),0), f); }
vec4 sigm(vec3 c, vec4 lam){ vec4 x=(lam-555.0)/150.0; vec4 z=c.x*x*x+c.y*x+c.z; return 0.5+z/(2.0*sqrt(1.0+z*z)); }

// ---------------- scene (geometry and materials live in uScene) -----------------
struct Hit { float t; vec3 n; int mat; vec3 p; };
bool hitSphere(vec3 ro, vec3 rd, vec4 s, inout Hit h, int m){
  vec3 oc = ro - s.xyz; float b = dot(oc,rd); float c = dot(oc,oc)-s.w*s.w; float d = b*b-c; if(d<0.0) return false;
  float sq = sqrt(d); float t = -b-sq; if(t<1e-4) t = -b+sq; if(t<1e-4||t>h.t) return false;
  h.t=t; h.p=ro+rd*t; h.n=(h.p-s.xyz)/s.w; h.mat=m; return true; }
bool hitBox(vec3 ro, vec3 rd, vec3 bmin, vec3 bmax, inout Hit h, int m){
  vec3 inv = 1.0/rd; vec3 t0=(bmin-ro)*inv, t1=(bmax-ro)*inv; vec3 tmin=min(t0,t1), tmax=max(t0,t1);
  float tn = max(max(tmin.x,tmin.y),tmin.z), tf = min(min(tmax.x,tmax.y),tmax.z);
  if(tn>tf||tf<1e-4) return false; float t = tn>1e-4?tn:tf; if(t>h.t) return false;
  h.t=t; h.p=ro+rd*t; vec3 c=(bmin+bmax)*0.5, e=(bmax-bmin)*0.5; vec3 d=(h.p-c)/e; vec3 a=abs(d);
  h.n = a.x>a.y&&a.x>a.z? vec3(sign(d.x),0,0) : a.y>a.z? vec3(0,sign(d.y),0) : vec3(0,0,sign(d.z));
  h.mat=m; return true; }
bool scene(vec3 ro, vec3 rd, out Hit h, bool shadow){
  h.t=1e9; h.mat=-1;
  if(rd.y<0.0){ float t=-ro.y/rd.y; if(t>1e-4){ h.t=t; h.p=ro+rd*t; h.n=vec3(0,1,0); h.mat=0; } }
  for(int i=0;i<32;i++){ if(i>=uNB) break; vec4 a=texelFetch(uScene,ivec2(i,2),0), b=texelFetch(uScene,ivec2(i,3),0); hitBox(ro,rd,a.xyz,b.xyz,h,int(a.w+0.5)); }
  for(int i=0;i<32;i++){ if(i>=uNS) break; int m=int(texelFetch(uScene,ivec2(i,1),0).x+0.5); if(shadow && m==10) continue; hitSphere(ro,rd,texelFetch(uScene,ivec2(i,0),0),h,m); }
  return h.mat>=0; }

float hash2(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
float hash3(vec3 p){ return fract(sin(dot(p,vec3(127.1,311.7,74.7)))*43758.5453); }
vec3 matA(int m){ return texelFetch(uScene,ivec2(m,4),0).xyz; }
vec3 matB(int m){ return texelFetch(uScene,ivec2(m,5),0).xyz; }
// spectral albedo and type: 0 diffuse, 1 plastic, 2 metal, 3 glass
vec4 albedo(Hit h, vec4 lam, out int type){
  int m = h.mat; vec4 A = texelFetch(uScene,ivec2(m,4),0), Bm = texelFetch(uScene,ivec2(m,5),0);
  type = int(A.w+0.5); int pat = int(Bm.w+0.5); vec3 p = h.p;
  if(pat==1){
    if(abs(p.x)<1.75 && p.z>-2.2 && p.z<1.35){ // flagstone patio
      vec2 q = p.xz*vec2(2.1,2.5); q.x += 0.5*floor(q.y); vec2 c=floor(q), f=fract(q);
      float edge = min(min(f.x,1.0-f.x)/2.1, min(f.y,1.0-f.y)/2.5);
      vec4 st = mix(sigm(matA(1),lam), sigm(matB(1),lam), hash2(c)) * (0.85+0.15*hash2(floor(p.xz*40.0)));
      return edge<0.012? sigm(matB(1),lam)*0.45 : st; }
    float n = hash2(floor(p.xz*60.0))*0.6 + hash2(floor(p.xz*7.0))*0.4; return mix(sigm(A.xyz,lam), sigm(Bm.xyz,lam), n); }
  if(pat==2){ float g = 0.75+0.25*sin(p.z*55.0+sin(p.x*7.0)*2.0) + 0.1*hash2(floor(vec2(p.x*3.0,p.z*12.0))); return sigm(A.xyz,lam)*g; }
  if(pat==3){ float lap = fract(p.y/0.13); return sigm(A.xyz,lam)*(lap<0.08?0.55:1.0); }
  if(pat==4){ // colour chart front face (n = +z)
    if(h.n.z<0.5) return vec4(0.04);
    float x=(p.x-(${CH.x0}))/(${CH.x1 - CH.x0}), y=(p.y-(${CH.y0}))/(${CH.y1 - CH.y0}); float px=x*6.0, py=(1.0-y)*4.0; vec2 f=fract(vec2(px,py)); int ix=int(px), iy=int(py);
    if(f.x<0.09||f.x>0.91||f.y<0.09||f.y>0.91||ix<0||ix>5||iy<0||iy>3) return vec4(0.035);
    return sigm(texelFetch(uScene,ivec2(iy*6+ix,6),0).xyz,lam); }
  if(pat==5){ if(h.n.z<0.5) return vec4(0.8); float x=(p.x-(${WC.x0}))/(${WC.x1 - WC.x0}); int i=int(clamp(x*11.0,0.0,10.0));
    float r = uWedge[i]; if(p.y>${WC.py1}||p.y<${WC.py0}) r=0.85; return vec4(r); }
  if(pat==6){ float n = hash3(floor(p*16.0)); float n2 = hash3(floor(p*4.0)); return mix(sigm(A.xyz,lam), sigm(Bm.xyz,lam), n*0.7+n2*0.3) * (0.55+0.45*n); }
  if(pat==7){ return sigm(A.xyz,lam)*(0.6+0.7*hash2(floor(p.xz*35.0))); }
  if(pat==8){ float u = (abs(h.n.x)>0.5? p.z : p.x)/0.145; float f = fract(u); float tint = 0.8+0.35*hash2(vec2(floor(u),3.0));
    return sigm(A.xyz,lam)*(f<0.05?0.3:tint)*(0.9+0.1*sin(p.y*90.0+floor(u))); }
  if(pat==9){ return sigm(A.xyz,lam)*(0.65+0.35*abs(sin(p.y*23.0+hash2(floor(vec2(p.x*20.0,p.z*20.0)))*6.0))); }
  if(type==3) return vec4(1.0);
  return sigm(A.xyz,lam); }

vec4 skyRad(vec3 d, vec4 lam, bool withSun){
  vec4 sky = vec4(specRow(1,lam.x).w, specRow(1,lam.y).w, specRow(1,lam.z).w, specRow(1,lam.w).w);
  float y = max(d.y,0.0); vec4 L = sky * (1.0+uSkyA*(1.0-y))/(1.0+uSkyA/3.0);
  if(withSun && uSunOn>0.5 && dot(d,uSunDir)>uSunCos){ float om = 2.0*PI*(1.0-uSunCos);
    vec4 sun = vec4(specRow(1,lam.x).z, specRow(1,lam.y).z, specRow(1,lam.z).z, specRow(1,lam.w).z); L += sun/om; }
  return L; }
vec3 cosHemi(vec3 n){ float r1=rnd(), r2=rnd(); float phi=2.0*PI*r1; float r=sqrt(r2);
  vec3 t = normalize(abs(n.x)>0.5? cross(n,vec3(0,1,0)) : cross(n,vec3(1,0,0))); vec3 b = cross(n,t);
  return normalize(t*cos(phi)*r + b*sin(phi)*r + n*sqrt(1.0-r2)); }
vec4 sunNEE(vec3 p, vec3 n, vec4 lam){
  if(uSunOn<0.5) return vec4(0);
  // sample a direction in the solar cone
  float ct = 1.0 - rnd()*(1.0-uSunCos); float st = sqrt(1.0-ct*ct); float ph=2.0*PI*rnd();
  vec3 w=uSunDir; vec3 t=normalize(abs(w.x)>0.5? cross(w,vec3(0,1,0)):cross(w,vec3(1,0,0))); vec3 b=cross(w,t);
  vec3 d = normalize(t*cos(ph)*st + b*sin(ph)*st + w*ct); float c = dot(n,d); if(c<=0.0) return vec4(0);
  Hit sh; if(scene(p+n*1e-4, d, sh, true)) return vec4(0);
  // glass lets light through (crudely, without focusing)
  vec4 sun = vec4(specRow(1,lam.x).z, specRow(1,lam.y).z, specRow(1,lam.z).z, specRow(1,lam.w).z);
  return sun * c / PI; }

vec4 radiance(vec3 ro, vec3 rd, inout vec4 lam, inout bool collapsed){
  vec4 L = vec4(0), beta = vec4(1); bool spec = true; bool hadDiffuse = false;
  for(int b=0;b<7;b++){
    Hit h; if(!scene(ro,rd,h,false)){ L += beta*skyRad(rd,lam, spec && !hadDiffuse); break; }
    int type; vec4 a = albedo(h,lam,type);
    vec3 n = h.n; bool inside = dot(n,rd)>0.0; vec3 nf = inside? -n : n;
    if(type==0){
      L += beta*a*sunNEE(h.p,nf,lam);
      beta *= a; ro = h.p+nf*1e-4; rd = cosHemi(nf); spec=false; hadDiffuse=true;
    } else if(type==1){
      float c = clamp(dot(-rd,nf),0.0,1.0); float F = 0.04+0.96*pow(1.0-c,5.0);
      if(rnd()<F){ ro=h.p+nf*1e-4; rd=reflect(rd,nf); spec=true; }
      else { L += beta*a*sunNEE(h.p,nf,lam); beta*=a; ro=h.p+nf*1e-4; rd=cosHemi(nf); spec=false; hadDiffuse=true; }
    } else if(type==2){
      beta*=a; ro=h.p+nf*1e-4; rd=reflect(rd,nf); spec=true;
    } else {
      if(!collapsed){ beta = vec4(beta.x*4.0,0,0,0); collapsed=true; }
      float ior = 1.5046 + 4200.0/(lam.x*lam.x); float eta = inside? ior : 1.0/ior;
      float c = clamp(dot(-rd,nf),0.0,1.0); float s2 = eta*eta*(1.0-c*c);
      float F; if(s2>1.0) F=1.0; else { float ct=sqrt(1.0-s2); float rs=(eta*c-ct)/(eta*c+ct), rp=(c-eta*ct)/(c+eta*ct); F=0.5*(rs*rs+rp*rp); }
      if(rnd()<F){ ro=h.p+nf*1e-4; rd=reflect(rd,nf); } else { rd=normalize(refract(rd,nf,eta)); ro=h.p-nf*1e-4; }
      spec=true;
    }
    if(b>=3){ float q = clamp(max(max(beta.x,beta.y),max(beta.z,beta.w)),0.05,0.95); if(rnd()>q) break; beta/=q; }
  }
  return L; }

void main(){
  ivec2 ip = ivec2(gl_FragCoord.xy);
  seed = pcg(uint(ip.x) + pcg(uint(ip.y) + pcg(uint(uFrame)*9781u)));
  vec4 accQ = vec4(0), accX = vec4(0);
  for(int s=0;s<uSpp;s++){
    vec2 px = (gl_FragCoord.xy + vec2(rnd(),rnd()))/uRes;
    // film coordinates (image is inverted on the film; we keep it upright for viewing)
    vec2 f = (px-0.5)*uFilm;
    vec3 d = normalize(uCamR*f.x + uCamU*f.y + uCamF*uImgDist);
    float cosT = dot(d,uCamF);
    vec3 pf = uCamPos + d*(uFocus/cosT);
    float r = uApR*sqrt(rnd()), ph = 2.0*PI*rnd();
    vec3 ro = uCamPos + uCamR*(r*cos(ph)) + uCamU*(r*sin(ph));
    vec3 rd = normalize(pf-ro);
    float l0 = L0 + LR*rnd();
    vec4 lam = vec4(l0, L0+mod(l0-L0+LR*0.25,LR), L0+mod(l0-L0+LR*0.5,LR), L0+mod(l0-L0+LR*0.75,LR));
    bool collapsed = false;
    vec4 Lr = radiance(ro,rd,lam,collapsed);
    float c4 = cosT*cosT*cosT*cosT;
    float w = LR*0.25*c4;
    for(int i=0;i<4;i++){
      float l = lam[i]; float Li = Lr[i];
      if(Li==0.0) continue;
      vec4 s0 = specRow(0,l), s1 = specRow(1,l);
      accQ.xyz += Li*l*s0.xyz*w;
      accX.xyz += 683.0*Li*vec3(s1.x,s0.w,s1.y)*LR*0.25;
    }
  }
  vec4 pa = texelFetch(uAccA, ip, 0), pb = texelFetch(uAccB, ip, 0);
  o0 = pa + vec4(accQ.xyz, float(uSpp)); o1 = pb + vec4(accX.xyz, 0.0);
}`;

// Classic 24-patch colour chart (approximate sRGB 8-bit values)
export const CHECKER = [[115, 82, 68], [194, 150, 130], [98, 122, 157], [87, 108, 67], [133, 128, 177], [103, 189, 170],
  [214, 126, 44], [80, 91, 166], [193, 90, 99], [94, 60, 108], [157, 188, 64], [224, 163, 46],
  [56, 61, 150], [70, 148, 73], [175, 54, 60], [231, 199, 31], [187, 86, 149], [8, 133, 161],
  [243, 243, 242], [200, 200, 200], [160, 160, 160], [122, 122, 121], [85, 85, 85], [52, 52, 52]];
// Step wedge: reflectances spaced 1/3 stop... 11 steps over ~5 stops
export const WEDGE = Array.from({ length: 11 }, (_, i) => 0.9 * Math.pow(2, -i * 0.5));

export function createTracer(canvas, W, H) {
  const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: false });
  if (!gl) throw new Error('WebGL2 is not available in this browser.');
  if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('This browser cannot render to floating-point targets (EXT_color_buffer_float).');
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const vao = gl.createVertexArray(); gl.bindVertexArray(vao); const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = (n) => gl.getUniformLocation(prog, n);

  const mkTex = (w, h, data) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, data || null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); return t; };
  const targets = [0, 1].map(() => { const a = mkTex(W, H), b = mkTex(W, H); const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, a, 0); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, b, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]); return { a, b, fb }; });
  let cur = 0, frame = 0, spp = 0;
  let specTex = null;

  // the world, packed into a float texture
  const sc = SC.packScene(S.fitSigmoid, S.srgbDecode, CHECKER);
  const sceneTex = mkTex(sc.W, sc.H, sc.data);
  let gframe = 0; // never reset: decorrelates noise between successive accumulations

  // viewfinder pass: tone-map the accumulated XYZ straight onto the canvas
  const FSD = `#version 300 es
precision highp float; uniform sampler2D uAccA, uAccB; uniform float uExp; out vec4 o;
float enc(float x){ x=clamp(x,0.0,1.0); return x<=0.0031308? 12.92*x : 1.055*pow(x,1.0/2.4)-0.055; }
void main(){ ivec2 ip=ivec2(gl_FragCoord.xy); float n=max(texelFetch(uAccA,ip,0).w,1.0); vec3 X=texelFetch(uAccB,ip,0).xyz/n*uExp;
  vec3 c = mat3(3.2404542,-0.9692660,0.0556434, -1.5371385,1.8760108,-0.2040259, -0.4985314,0.0415560,1.0572252)*X;
  c = max(c,0.0); c = c/(1.0+c*0.25)*1.25; o = vec4(enc(c.r),enc(c.g),enc(c.b),1.0); }`;
  const progD = gl.createProgram(); gl.attachShader(progD, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(progD, sh(gl.FRAGMENT_SHADER, FSD)); gl.linkProgram(progD);
  if (!gl.getProgramParameter(progD, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(progD));
  function display(exposure) {
    gl.useProgram(progD); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H); gl.bindVertexArray(vao);
    const t = targets[cur];
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.a); gl.uniform1i(gl.getUniformLocation(progD, 'uAccA'), 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, t.b); gl.uniform1i(gl.getUniformLocation(progD, 'uAccB'), 1);
    gl.uniform1f(gl.getUniformLocation(progD, 'uExp'), exposure);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function setSpectra({ sensP, sun, sky }) {
    // rows: 0 = (sR, sG, sB, ybar), 1 = (xbar, zbar, sunIrr, skyRad); sampled 380..740 every 5 nm
    const d = new Float32Array(NT * 2 * 4);
    for (let i = 0; i < NT; i++) {
      const l = S.TR0 + 5 * i, j = (l - S.L0) / S.DL;
      d[i * 4] = sensP[0][j]; d[i * 4 + 1] = sensP[1][j]; d[i * 4 + 2] = sensP[2][j]; d[i * 4 + 3] = S.ybar(l);
      const o = (NT + i) * 4; d[o] = S.xbar(l); d[o + 1] = S.zbar(l); d[o + 2] = sun[j]; d[o + 3] = sky[j];
    }
    if (specTex) gl.deleteTexture(specTex);
    specTex = mkTex(NT, 2, d);
  }
  let cam = null, light = null;
  function setCamera(c) { cam = c; reset(); }
  function setLight(l) { light = l; setSpectra(l); reset(); }
  function reset() {
    frame = 0; spp = 0;
    for (const t of targets) { gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb); gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]); gl.clearBufferfv(gl.COLOR, 1, [0, 0, 0, 0]); }
  }
  function render(samples = 2) {
    gl.useProgram(prog); gl.viewport(0, 0, W, H); gl.bindVertexArray(vao);
    const src = targets[cur], dst = targets[1 - cur];
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src.a); gl.uniform1i(U('uAccA'), 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, src.b); gl.uniform1i(U('uAccB'), 1);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, specTex); gl.uniform1i(U('uSpec'), 2);
    gl.uniform2f(U('uRes'), W, H); gl.uniform1i(U('uFrame'), gframe++); gl.uniform1i(U('uSpp'), samples);
    gl.uniform3fv(U('uCamPos'), cam.pos); gl.uniform3fv(U('uCamR'), cam.right); gl.uniform3fv(U('uCamU'), cam.up); gl.uniform3fv(U('uCamF'), cam.fwd);
    gl.uniform1f(U('uImgDist'), cam.imgDist); gl.uniform1f(U('uApR'), cam.apR); gl.uniform1f(U('uFocus'), cam.focus); gl.uniform2f(U('uFilm'), cam.film[0], cam.film[1]);
    gl.uniform3fv(U('uSunDir'), light.sunDir); gl.uniform1f(U('uSunCos'), Math.cos(0.00465)); gl.uniform1f(U('uSkyA'), light.skyA ?? 1.5); gl.uniform1f(U('uSunOn'), light.sunOn ? 1 : 0);
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, sceneTex); gl.uniform1i(U('uScene'), 3);
    gl.uniform1i(U('uNS'), sc.nS); gl.uniform1i(U('uNB'), sc.nB); gl.uniform1fv(U('uWedge'), WEDGE);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    cur = 1 - cur; frame++; spp += samples;
    return spp;
  }
  function read() {
    const t = targets[cur]; gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    const qa = new Float32Array(W * H * 4), qb = new Float32Array(W * H * 4);
    gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, qa);
    gl.readBuffer(gl.COLOR_ATTACHMENT1); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, qb);
    // flip rows so y=0 is the top of the picture
    const Q = [0, 1, 2].map(() => new Float32Array(W * H)), XYZ = new Float32Array(W * H * 3);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const si = ((H - 1 - y) * W + x) * 4, di = y * W + x, n = qa[si + 3] || 1;
      Q[0][di] = qa[si] / n; Q[1][di] = qa[si + 1] / n; Q[2][di] = qa[si + 2] / n;
      XYZ[di * 3] = qb[si] / n; XYZ[di * 3 + 1] = qb[si + 1] / n; XYZ[di * 3 + 2] = qb[si + 2] / n;
    }
    return { Q, XYZ, spp };
  }
  return { gl, W, H, setCamera, setLight, render, read, reset, display, get spp() { return spp; }, get camera() { return cam; } };
}

// Camera model: thin lens on a 36 x 24 mm frame, free position and orientation
export function makeCamera({ pos = [0, 1.46, 1.48], yawDeg = 0, pitchDeg = -24, focal = 0.05, fnum = 11, focusM = 1.62 } = {}) {
  const yaw = yawDeg * Math.PI / 180, pitch = pitchDeg * Math.PI / 180;
  const fwd = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
  const norm = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
  const right = norm([-fwd[2], 0, fwd[0]]);
  const up = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
  const f = Math.max(focusM, focal * 1.5);
  const imgDist = focal * f / (f - focal); // thin lens
  return { pos: pos.slice(), yawDeg, pitchDeg, fwd, right, up, imgDist, focal, fnum, apR: focal / (2 * fnum), focus: f, film: [0.036, 0.024], bellows: imgDist / focal };
}
// direction through a point of the picture (u, v in 0..1, v down)
export function pixelRay(cam, u, v) {
  const fx = (u - 0.5) * cam.film[0], fy = (0.5 - v) * cam.film[1];
  const d = [0, 1, 2].map((k) => cam.right[k] * fx + cam.up[k] * fy + cam.fwd[k] * cam.imgDist);
  const l = Math.hypot(...d); return d.map((x) => x / l);
}
// where a world point lands in the picture, in pixels (null if behind the camera)
export function projectPoint(cam, p, W, H) {
  const d = [p[0] - cam.pos[0], p[1] - cam.pos[1], p[2] - cam.pos[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const z = dot(d, cam.fwd); if (z <= 0.05) return null;
  const fx = dot(d, cam.right) / z * cam.imgDist, fy = dot(d, cam.up) / z * cam.imgDist;
  return [(fx / cam.film[0] + 0.5) * W, (0.5 - fy / cam.film[1]) * H, z];
}

export function sunDirection(elevDeg, azDeg) {
  const e = elevDeg * Math.PI / 180, a = azDeg * Math.PI / 180;
  return [Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)];
}
