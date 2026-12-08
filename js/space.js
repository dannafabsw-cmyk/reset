/* The backdrop: sunrise seen from orbit. The night side of the Earth fills the bottom of the window, its air a thin
   blue and orange line along the edge, with a faint teal glow above it; the sun is just coming up over that edge, and
   stars fill the rest. It's drawn the way light really behaves (sunlight scattered by the air on its way to you), so
   it looks like a photo, not a picture. Reset: a new day, every ninety minutes.
   As you scroll down the page the Earth rises and the sun climbs; the pointer turns the view a touch; the planet turns
   slowly under the clouds and its city lights. One WebGL canvas fixed behind the page, made once and kept as you move
   between pages (js/nav.js). Decoration only: it reads nothing and sends nothing. With "reduce motion" on it holds
   still (but still follows the scroll); without WebGL the page keeps its plain dark gradient. */
const still = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
const coarse = () => !!(window.matchMedia && matchMedia('(pointer: coarse)').matches);

let made = false;
export function backdrop() {
  if (made || !document.body) return;
  made = true;
  if (!space()) document.documentElement.classList.add('no-gl');
}

const VERT = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }';
const FRAG = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes;      // canvas pixels
uniform float uT;       // seconds
uniform float uPitch;   // how far the camera looks down, radians
uniform float uYaw;     // a little turn with the pointer, radians
uniform float uSunEl;   // the sun's height above the camera's level, radians
uniform float uSunAz;   // and how far right
uniform float uTanY;    // tan of half the vertical field of view
uniform float uQ;       // 1 on desktops, less on phones (fewer steps)

const float RP = 6360., RA = 6420., ALT = 1150.;      // km: the planet, the top of its air, our orbit
const vec3 BR = vec3(5.8e-3, 13.5e-3, 33.1e-3);       // air scattering per km (blue most)
const float BM = 21e-3, HR = 8., HM = 1.2, SUN = 24.;

float hash(vec3 p) { p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float hash2(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p), u = f * f * (3. - 2. * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), u.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), u.x), u.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), u.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), u.x), u.y), u.z);
}
float fbm(vec3 p) { float v = 0., a = .5; for (int i = 0; i < 6; i++) { v += a * noise(p); p = p * 2.03 + 7.7; a *= .5; } return v; }

vec2 sphere(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd), c = dot(ro, ro) - r * r, d = b * b - c;
  if (d < 0.) return vec2(-1e9, -1e9);                // a miss: both behind
  d = sqrt(d);
  return vec2(-b - d, -b + d);
}
/* optical depth from p toward the sun (air, haze); -1 when the planet is in the way */
vec2 toSun(vec3 p, vec3 L) {
  vec2 pl = sphere(p, L, RP);
  if (pl.x > 0.) return vec2(-1.);
  float t1 = sphere(p, L, RA).y, ds = t1 / 6.;
  vec2 od = vec2(0.);
  for (int j = 0; j < 6; j++) {
    float h = length(p + L * ds * (float(j) + .5)) - RP;
    od += vec2(exp(-h / HR), exp(-h / HM)) * ds;
  }
  return od;
}

void main() {
  vec2 uv = (gl_FragCoord.xy * 2. - uRes) / uRes.y;
  vec3 ro = vec3(0., RP + ALT, 0.);
  // camera: pitched down at the planet, turned a touch with the pointer
  float cp = cos(uPitch), spt = sin(uPitch), cy = cos(uYaw), sy = sin(uYaw);
  vec3 fw = vec3(sy * cp, -spt, cy * cp), rt = normalize(vec3(cy, 0., -sy)), up = cross(fw, rt);
  vec3 rd = normalize(fw + (rt * uv.x + up * uv.y) * uTanY);
  vec3 L = normalize(vec3(sin(uSunAz) * cos(uSunEl), sin(uSunEl), cos(uSunAz) * cos(uSunEl)));

  vec2 at = sphere(ro, rd, RA), pl = sphere(ro, rd, RP);
  bool ground = pl.x > 0.;                              // (a miss is behind, at -1e9)
  float t0 = max(at.x, 0.), t1 = ground ? pl.x : at.y;
  vec3 inR = vec3(0.), inM = vec3(0.);
  vec2 odV = vec2(0.);
  if (at.y > 0.) {
    int n = uQ > .5 ? 16 : 10;
    float ds = (t1 - t0) / float(n);
    for (int i = 0; i < 16; i++) {
      if (i >= n) break;
      vec3 p = ro + rd * (t0 + ds * (float(i) + .5));
      float h = length(p) - RP;
      vec2 d = vec2(exp(-h / HR), exp(-h / HM)) * ds;
      odV += d;
      vec2 odL = toSun(p, L);
      if (odL.x < 0.) continue;
      vec3 tau = BR * (odV.x + odL.x) + BM * 1.1 * (odV.y + odL.y);
      vec3 a = exp(-tau);
      inR += a * d.x; inM += a * d.y;
    }
  }
  float mu = dot(rd, L);
  float pR = .0597 * (1. + mu * mu);
  float g = .76, pM = .1194 * ((1. - g * g) * (1. + mu * mu)) / ((2. + g * g) * pow(1. + g * g - 2. * g * mu, 1.5));
  vec3 col = SUN * (inR * BR * pR + inM * BM * pM);
  vec3 Tv = exp(-(BR * odV.x + BM * 1.1 * odV.y));

  if (ground) {
    vec3 P = ro + rd * pl.x, N = normalize(P);
    float a = uT * .0017453;                              // one turn an hour, so the hourly wrap of uT doesn't show
    vec3 q = vec3(N.x * cos(a) - N.z * sin(a), N.y, N.x * sin(a) + N.z * cos(a));
    float b = uT * .0034907;                              // the clouds go round twice as fast
    vec3 qc = vec3(N.x * cos(b) - N.z * sin(b), N.y, N.x * sin(b) + N.z * cos(b));
    float land = smoothstep(.52, .56, fbm(q * 3.2));
    float cl = fbm(qc * 9.);
    float cloud = smoothstep(.5, .78, cl);
    vec3 alb = mix(vec3(.012, .03, .07), mix(vec3(.07, .075, .045), vec3(.12, .10, .07), fbm(q * 14.)), land);
    alb = mix(alb, vec3(.75), cloud);
    float ndl = dot(N, L);
    vec2 odS = toSun(P + N * .05, L);
    vec3 Ts = odS.x < 0. ? vec3(0.) : exp(-(BR * odS.x + BM * 1.1 * odS.y));
    vec3 lit = alb * max(ndl, 0.) * Ts * SUN * .11;
    vec2 odC = toSun(P + N * 9., L);
    vec3 Tc = odC.x < 0. ? vec3(0.) : exp(-(BR * odC.x + BM * 1.1 * odC.y));
    lit += vec3(.8) * cloud * smoothstep(-.06, .04, ndl) * (1. - smoothstep(.04, .3, ndl)) * Tc * SUN * .05;
    // the sun's glint on the sea
    vec3 hv = normalize(L - rd);
    lit += (1. - land) * (1. - cloud) * pow(max(dot(N, hv), 0.), 140.) * Ts * SUN * .6;
    // cities on the night side
    float night = smoothstep(.05, -.12, ndl);
    float city = land * (1. - cloud) * smoothstep(.64, .78, fbm(q * 34.)) * smoothstep(.58, .72, fbm(q * 4. + 3.));
    lit += vec3(1., .66, .32) * city * night * .45;
    col += lit * Tv;
  } else {
    // stars: pinpoints, most faint, a few bright; and a faint band of the galaxy
    vec2 sc = vec2(atan(rd.x, rd.z), asin(clamp(rd.y, -1., 1.))) * 540.;
    vec2 cell = floor(sc), f = fract(sc) - .5;
    vec2 off = vec2(hash2(cell + 3.1), hash2(cell + 7.7)) - .5;
    float sd = length(f - off * .6);
    float st = step(.9935, hash2(cell)) * smoothstep(.32, 0., sd) * (.35 + 3.5 * pow(hash2(cell + 11.3), 9.));
    float tw = .8 + .2 * sin(uT * (1.2 + 2.5 * hash2(cell + 5.)) + hash2(cell + 9.) * 6.28);
    float band = exp(-pow(dot(rd, normalize(vec3(.35, .8, -.45))) / .3, 2.));
    vec3 sky = vec3(.85, .9, 1.) * st * tw + vec3(.5, .55, .75) * band * smoothstep(.35, .8, fbm(rd * 7.)) * .035;
    col += sky * Tv;
    // airglow: a faint teal skin of light about 100 km up, seen edge-on above the night side
    float hmin = length(cross(ro, rd)) - RP;
    col += vec3(.10, .55, .42) * exp(-pow((hmin - 95.) / 9., 2.)) * .035 * step(0., -dot(ro, rd));
    // the sun itself, when it's clear of the planet
    float disc = smoothstep(.99996, .99999, mu);
    col += vec3(1., .96, .9) * disc * 60. * Tv;
  }
  // light in the lens: a bloom around the sun and a thin flat streak through it
  float vis = sphere(ro, L, RP).x > 0. ? .25 : 1.;
  col += vec3(1., .82, .62) * (pow(max(mu, 0.), 1500.) * 1.8 + pow(max(mu, 0.), 120.) * .07) * vis;
  vec3 sl = vec3(dot(L, rt), dot(L, up), dot(L, fw));
  vec2 ss = sl.xy / max(sl.z, .01) / uTanY;
  vec2 dv = uv - ss;
  col += vec3(1., .78, .55) * exp(-abs(dv.y) * 220.) * exp(-abs(dv.x) * 2.2) * .28 * vis;
  // exposure, a little vignette, grain against banding
  col = 1. - exp(-col * 1.4);
  col *= 1. - .25 * dot(uv * .55, uv * .55);
  col = pow(col, vec3(1. / 2.2));
  col += (hash2(gl_FragCoord.xy + fract(uT)) - .5) / 255.;
  gl_FragColor = vec4(col, 1.);
}
`;

function shader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn('reset: the backdrop didn’t compile', gl.getShaderInfoLog(s)); return null; }
  return s;
}

const DIP = Math.acos(6360 / (6360 + 1150));               // how far below level the Earth's edge is, from our orbit
const TAN_Y = Math.tan(24 * Math.PI / 180);

function space() {
  const cv = document.createElement('canvas');
  cv.className = 'space';
  cv.setAttribute('aria-hidden', 'true');
  let gl = null;
  try { gl = cv.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' }); } catch { gl = null; }
  if (!gl) return false;
  const vs = shader(gl, gl.VERTEX_SHADER, VERT), fs = shader(gl, gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return false;
  const prog = gl.createProgram();
  gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const at = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(at);
  gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
  const U = {};
  for (const k of ['uRes', 'uT', 'uPitch', 'uYaw', 'uSunEl', 'uSunAz', 'uTanY', 'uQ']) U[k] = gl.getUniformLocation(prog, k);
  document.body.prepend(cv);
  document.documentElement.classList.add('gl');

  const phone = coarse(), calm = still();
  const scale = phone ? .45 : .6;
  let raf = 0, last = 0, lost = false, yaw = 0, aim = 0, prog01 = 0;
  const now = () => (Date.now() / 1000) % 3600;
  const size = () => {
    cv.width = Math.max(2, Math.round(innerWidth * scale)); cv.height = Math.max(2, Math.round(innerHeight * scale));
    gl.viewport(0, 0, cv.width, cv.height);
  };
  const scrolled = () => {
    const max = document.documentElement.scrollHeight - innerHeight;
    return max > 0 ? Math.min(1, Math.max(0, scrollY / max)) : 0;
  };
  const draw = () => {
    if (lost) return;
    const p = prog01 += (scrolled() - prog01) * (calm ? 1 : .12);      // eased, so a jump glides
    yaw += (aim - yaw) * .05;
    // the Earth's edge from near the bottom of the window (top of the page) up to the middle (bottom), and the sun with it
    const hz = (phone ? -.55 : -.72) + p * .38;
    gl.uniform2f(U.uRes, cv.width, cv.height);
    gl.uniform1f(U.uT, calm ? 300 : now());
    gl.uniform1f(U.uPitch, DIP + Math.atan(hz * TAN_Y));
    gl.uniform1f(U.uYaw, yaw);
    gl.uniform1f(U.uSunEl, -DIP + .004 + p * .05);
    gl.uniform1f(U.uSunAz, phone ? .14 : .52);
    gl.uniform1f(U.uTanY, TAN_Y);
    gl.uniform1f(U.uQ, phone ? 0 : 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const frame = t => {
    raf = requestAnimationFrame(frame);
    if (t - last < (phone ? 32 : 15)) return;
    last = t;
    draw();
  };
  size();
  addEventListener('resize', () => { size(); if (calm) draw(); });
  cv.addEventListener('webglcontextlost', e => { e.preventDefault(); lost = true; cancelAnimationFrame(raf); cv.remove(); document.documentElement.classList.replace('gl', 'no-gl'); });
  if (calm) { addEventListener('scroll', draw, { passive: true }); document.addEventListener('reset:page', draw); draw(); return true; }
  // the pointer turns the view a touch
  addEventListener('pointermove', e => { aim = (e.clientX / innerWidth - .5) * .03; }, { passive: true });
  raf = requestAnimationFrame(frame);
  return true;
}
