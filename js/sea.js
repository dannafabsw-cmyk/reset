/* The dive. The site is the sea. At the top of every page you're just under the surface: its light moves overhead and
   shafts of sunlight sway down through the water. The water darkens as you scroll, and at the bottom of every page the
   sea floor rises into view, sand ripples with light playing over them, in front of the trench that is the footer
   ("reset the trenches."). Marine snow drifts down through it all, a few specks glowing, and the pointer sends ripples
   through the light. On Home and How it works a depth gauge counts the metres down to the trench.
   One WebGL canvas fixed behind the page draws the water, a 2D canvas the snow. Both are made once and live on as you
   move between pages (js/nav.js). Decoration only: it reads nothing and sends nothing. With "reduce motion" on it holds
   still; without WebGL the page keeps its plain gradient. */
const FLOOR = 10935;                                        // Challenger Deep, in metres
const ZONES = [[0, 'Sunlight zone'], [200, 'Twilight zone'], [1000, 'Midnight zone'], [4000, 'The abyss'], [6000, 'The trenches']];
const still = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
const coarse = () => !!(window.matchMedia && matchMedia('(pointer: coarse)').matches);

/* scroll (0 at the top, 1 at the footer) to metres: slow near the surface, steep at the end, so the trenches are
   the bottom of the page */
export const depthAt = p => Math.round(FLOOR * Math.pow(Math.min(1, Math.max(0, p)), 2.6));
export const zoneAt = m => ZONES.filter(([at]) => m >= at).pop()[1];

let made = false, showGauge = () => {};
export function dive(page) {
  if (!document.body) return;
  if (!made) {
    made = true;
    if (!water()) document.documentElement.classList.add('no-gl');
    snow();
    showGauge = gauge();
  }
  showGauge(page === 'home' || page === 'how');
}

/* ---------- the water ---------- */
const VERT = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }';
const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes;     // the canvas, in its own pixels
uniform vec2 uView;    // the window, in CSS px
uniform float uT;      // seconds
uniform float uY;      // how far the page is scrolled, px
uniform float uSurf;   // the surface's horizon, px down the page
uniform float uFloor;  // the sea floor's horizon, px down the window (far below it when the footer is far)
uniform float uFloorH; // how deep the floor's perspective runs, px
uniform vec4 uRip[4];  // ripples: x, y (window px), start time, strength

float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1., 0.)), u.x), mix(hash(i + vec2(0., 1.)), hash(i + vec2(1., 1.)), u.x), u.y);
}
float fbm(vec2 p) { float v = 0., a = .5; for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 17.1; a *= .5; } return v; }
/* light focused by moving waves: a net of bright lines that folds and drifts */
/* light focused by the moving surface: a net of bright lines that folds and drifts (the well-known "water caustic"
   loop). Repeats every 1 unit of uv; about 0 to 1, mostly dark, bright on the lines. */
float caustic(vec2 uv, float t) {
  vec2 p = mod(uv * 6.28318, 6.28318) - 250.;
  vec2 i = p;
  float c = 1.;
  for (int n = 0; n < 5; n++) {
    float tt = t * (1. - 3.5 / float(n + 1));
    i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
    float sx = sin(i.x + tt), cy = cos(i.y + tt);
    sx = abs(sx) < 1e-4 ? 1e-4 : sx;
    cy = abs(cy) < 1e-4 ? 1e-4 : cy;
    c += 1. / length(vec2(p.x / (sx / .005), p.y / (cy / .005)));
  }
  c /= 5.;
  c = 1.17 - pow(c, 1.4);
  return min(pow(abs(c), 8.), 1.2);
}
/* the water at a depth (px down the page): bright teal under the surface, near black far down */
vec3 sea(float y) {
  vec3 c = vec3(.036, .178, .226);
  c = mix(c, vec3(.035, .170, .214), smoothstep(0., 700., y));
  c = mix(c, vec3(.024, .112, .136), smoothstep(700., 1600., y));
  c = mix(c, vec3(.019, .086, .113), smoothstep(1600., 2900., y));
  c = mix(c, vec3(.012, .055, .074), smoothstep(2900., 4500., y));
  c = mix(c, vec3(.008, .035, .043), smoothstep(4500., 6800., y));
  return c;
}
void main() {
  vec2 sp = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) * (uView.x / uRes.x);
  float t = uT;

  // the pointer's ripples bend the light they pass through
  vec2 bend = vec2(0.);
  float ring = 0.;
  for (int k = 0; k < 4; k++) {
    vec4 r = uRip[k];
    float age = t - r.z;
    if (r.w <= 0. || age < 0. || age > 3.) continue;
    vec2 d = sp - r.xy;
    float dist = length(d), front = age * 210.;
    float k2 = (dist - front) / 42.;
    float env = exp(-k2 * k2) * exp(-age * 1.2) * r.w;
    float w = sin((dist - front) * .1) * env;
    bend += d / max(dist, 1.) * w * 10.;
    ring += w;
  }
  vec2 q = sp + bend;
  float py = uY + q.y;
  vec3 col = sea(py);

  // sunlight from above the top right, in shafts that sway, weaker deeper down
  vec2 sun = vec2(uView.x * .7, -uView.y * .22 - uY * .55);
  vec2 d = q - sun;
  float dist = length(d);
  float a = atan(d.x, d.y) + .035 * sin(t * .21) + .02 * sin(t * .13 + 1.7);
  float r1 = noise(vec2(a * 15. + t * .05, t * .06));
  float r2 = noise(vec2(a * 38. - t * .035, 9.1 + t * .09));
  float r3 = noise(vec2(a * 5. + 3.3, t * .045));
  float shafts = pow(r1 * .6 + r2 * .4, 3.2) * (.3 + r3);
  float deep = exp(-max(py, 0.) / 2400.);
  float reach = exp(-dist / (uView.y * 1.1)) * deep;
  col += vec3(.52, .84, .84) * shafts * reach * exp(-a * a * 2.4) * .5;
  col += vec3(.12, .30, .32) * exp(-dist / (uView.y * .6)) * deep * .3;

  // the surface seen from below: above its horizon the light comes through it, moving with the waves
  float above = uSurf - py;
  if (above > 0.) {
    float e = above / uSurf;
    float z = 1. / (e + .05);
    vec2 w = vec2((q.x - uView.x * .5) / uSurf * z * .75, z * 1.35);
    float c1 = caustic(w * .32 + vec2(t * .006, -t * .012), t * .45 + 23.);
    float c2 = fbm(w * .9 + vec2(t * .05, t * .03));
    float glare = exp(-length((q - vec2(sun.x, 0.)) / vec2(uView.x * .5, uView.y * .55)));
    float light = (.1 + 1.15 * c1 + .3 * c2) * (.2 + .8 * smoothstep(0., .95, e)) * (.35 + 1.1 * glare);
    col += vec3(.52, .78, .80) * light * smoothstep(0., .3, e) * .6;
  }

  // the sea floor: light netted over the sand by the waves far above, lost in the water further off
  float below = q.y - uFloor;
  if (below > 0.) {
    float e = below / uFloorH;
    float z = 1. / (e + .06);
    vec2 g = vec2((q.x - uView.x * .5) / uFloorH * z * .6, z * 1.3);
    float far = exp(-z * .16);                              // further off, the light blurs into the water
    float c1 = caustic(g * .42 + vec2(t * .004, t * .003), t * .5 + 11.);
    float c2 = caustic(g * .8 + vec2(.37, t * .006), t * .62 + 41.);
    float lit = .55 + .45 * exp(-max(py, 0.) / 6000.);
    vec3 ground = mix(vec3(.026, .078, .092), vec3(.12, .225, .245), .35 + .35 * fbm(g * .5));
    ground += vec3(.42, .72, .72) * (1.25 * c1 + .55 * c2) * far;
    col = mix(col, ground * lit, smoothstep(0., .3, e) * (.5 + .4 * far));
  }

  col += ring * .012;
  vec2 uv = q / uView;
  col *= .8 + .2 * (1. - smoothstep(.2, 1.2, length((uv - vec2(.58, .32)) * vec2(1., .85))));
  col += (hash(gl_FragCoord.xy + fract(t) * 91.) - .5) / 255.;
  gl_FragColor = vec4(col, 1.);
}`;

function shader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn('reset: the water shader didn’t compile', gl.getShaderInfoLog(s)); return null; }
  return s;
}

function water() {
  const cv = document.createElement('canvas');
  cv.className = 'water';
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
  for (const k of ['uRes', 'uView', 'uT', 'uY', 'uSurf', 'uFloor', 'uFloorH', 'uRip']) U[k] = gl.getUniformLocation(prog, k);
  document.body.prepend(cv);
  document.documentElement.classList.add('gl');

  const phone = coarse(), calm = still();
  const scale = phone ? .4 : .5;                            // soft water needs few pixels: drawn small, stretched
  let W = 0, H = 0, footTop = Infinity, raf = 0, last = 0, lost = false;
  const rip = new Float32Array(16);
  let ri = 0, lx = -1e4, ly = -1e4, lt = 0;
  const now = () => (Date.now() / 1000) % 1800;            // the same water at the same moment on every page
  const size = () => {
    W = window.innerWidth; H = window.innerHeight;
    cv.width = Math.max(2, Math.round(W * scale)); cv.height = Math.max(2, Math.round(H * scale));
    gl.viewport(0, 0, cv.width, cv.height);
    measure();
  };
  // where the footer starts, down the page: the floor rises in above it
  const measure = () => {
    const f = document.querySelector('.foot');
    footTop = f ? f.getBoundingClientRect().top + window.scrollY : Infinity;
  };
  const draw = () => {
    if (lost) return;
    const y = window.scrollY;
    const rise = Math.min(420, Math.max(240, H * .42));
    gl.uniform2f(U.uRes, cv.width, cv.height);
    gl.uniform2f(U.uView, W, H);
    gl.uniform1f(U.uT, calm ? 200 : now());
    gl.uniform1f(U.uY, y);
    gl.uniform1f(U.uSurf, Math.min(560, Math.max(330, H * .52)));
    gl.uniform1f(U.uFloor, Math.min(1e5, footTop - y - rise + 70));
    gl.uniform1f(U.uFloorH, rise);
    gl.uniform4fv(U.uRip, rip);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const frame = t => {
    raf = requestAnimationFrame(frame);
    if (phone && t - last < 32) return;                      // 30 frames a second is plenty on a phone
    last = t;
    draw();
  };
  const ripple = (x, y, s) => { rip.set([x, y, now(), s], (ri++ % 4) * 4); };
  size();
  window.addEventListener('resize', () => { size(); if (calm) draw(); });
  if ('ResizeObserver' in window) new ResizeObserver(() => { measure(); if (calm) draw(); }).observe(document.body);
  document.addEventListener('reset:page', () => { measure(); if (calm) draw(); });
  cv.addEventListener('webglcontextlost', e => { e.preventDefault(); lost = true; cancelAnimationFrame(raf); cv.remove(); document.documentElement.classList.replace('gl', 'no-gl'); });
  if (calm) { window.addEventListener('scroll', draw, { passive: true }); draw(); return true; }
  // the pointer stirs the water: a ripple every few steps it moves, a bigger one where it presses
  window.addEventListener('pointermove', e => {
    const t = performance.now(), dx = e.clientX - lx, dy = e.clientY - ly;
    if (t - lt < 110 || dx * dx + dy * dy < 900) return;
    lt = t; lx = e.clientX; ly = e.clientY;
    ripple(e.clientX, e.clientY, Math.min(1, Math.sqrt(dx * dx + dy * dy) / 140) * .8);
  }, { passive: true });
  window.addEventListener('pointerdown', e => ripple(e.clientX, e.clientY, 1.2), { passive: true });
  raf = requestAnimationFrame(frame);
  return true;
}

/* ---------- marine snow: specks drifting down, nearer ones bigger, brighter and faster ---------- */
function snow() {
  const cv = document.createElement('canvas');
  cv.className = 'snow';
  cv.setAttribute('aria-hidden', 'true');
  const ctx = cv.getContext && cv.getContext('2d');
  if (!ctx) return;
  document.body.prepend(cv);
  let W = 0, H = 0, flakes = [], raf = 0, lastY = window.scrollY, last = 0;
  /* one in twelve specks is a glowing plankton (one in sixty an amber one) that slowly brightens and dims */
  const make = () => {
    const z = Math.random(), k = Math.random();
    return { x: Math.random() * W, y: Math.random() * H, z, r: .45 + z * 1.5, v: 4 + z * 15, a: .1 + z * .42, s: Math.random() * 6.3, w: .25 + Math.random() * .6,
      glow: k < 1 / 60 ? 'amber' : k < 1 / 12 ? 'cyan' : null, ph: Math.random() * 6.3 };
  };
  const sprite = color => {                                  // a soft dot, drawn once and stamped
    const c = document.createElement('canvas'); c.width = c.height = 48;
    const g = c.getContext('2d'), gr = g.createRadialGradient(24, 24, 0, 24, 24, 24);
    gr.addColorStop(0, color); gr.addColorStop(.18, color); gr.addColorStop(.42, color.replace(/,\s*1\)$/, ', .32)')); gr.addColorStop(1, color.replace(/,\s*1\)$/, ', 0)'));
    g.fillStyle = gr; g.fillRect(0, 0, 48, 48);
    return c;
  };
  const SPRITE = { cyan: sprite('rgba(140, 245, 235, 1)'), amber: sprite('rgba(255, 196, 70, 1)') };
  const size = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    W = window.innerWidth; H = window.innerHeight;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.round(Math.min(140, (W * H) / 9500));
    while (flakes.length < n) flakes.push(make());
    flakes.length = n;
  };
  const draw = (t = 0) => {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#CDEEEE';
    for (const f of flakes) {
      const x = f.x + Math.sin(f.s) * 5 * f.z;
      if (f.glow) {
        const size = 7 + f.z * 12;
        ctx.globalAlpha = (.35 + .4 * f.z) * (.55 + .45 * Math.sin(t * .0009 * (1 + f.w) + f.ph));
        ctx.drawImage(SPRITE[f.glow], x - size / 2, f.y - size / 2, size, size);
        continue;
      }
      ctx.globalAlpha = f.a;
      ctx.beginPath();
      ctx.arc(x, f.y, f.r, 0, 6.2832);
      ctx.fill();
    }
  };
  const frame = t => {
    const dt = last ? Math.min(.05, (t - last) / 1000) : 0;
    last = t;
    let dy = window.scrollY - lastY;                       // going down the page, the snow rises past you
    lastY = window.scrollY;
    if (Math.abs(dy) > H) dy = 0;                           // a new page starts at the top: no rush of snow
    const span = H + 8;
    for (const f of flakes) {
      f.y += f.v * dt - dy * (.12 + f.z * .45);
      f.s += dt * f.w;
      if (f.y > H + 4 || f.y < -4) {                       // wrap round, keeping the spread even after a big jump
        f.y = ((((f.y + 4) % span) + span) % span) - 4;
        f.x = Math.random() * W;
      }
    }
    draw(t);
    raf = requestAnimationFrame(frame);
  };
  size();
  window.addEventListener('resize', () => { size(); if (!raf) draw(); });
  if (still()) { draw(); return; }
  raf = requestAnimationFrame(frame);
}

/* ---------- the depth gauge: made once, shown on the pages that dive ---------- */
function gauge() {
  const g = document.createElement('div');
  g.className = 'gauge';
  g.hidden = true;
  g.setAttribute('aria-hidden', 'true');
  g.innerHTML = '<i class="g-dot"></i><b class="g-m">0 m</b><span class="g-z">Sunlight zone</span><span class="g-bar"><i></i></span>';
  document.body.append(g);
  const m = g.querySelector('.g-m'), z = g.querySelector('.g-z'), bar = g.querySelector('.g-bar i');
  const narrow = window.matchMedia ? matchMedia('(max-width: 820px)') : { matches: false };
  let queued = false, idle = 0, on = false;
  // on a phone the gauge shows while you scroll and fades when you stop, so it never sits on what you're reading;
  // in the trenches it stays, resting above the footer
  const wake = () => {
    clearTimeout(idle);
    g.classList.remove('idle');
    if (narrow.matches) idle = setTimeout(() => { if (!g.classList.contains('deep')) g.classList.add('idle'); }, 1600);
  };
  const update = () => {
    queued = false;
    if (!on) return;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    const p = max > 0 ? window.scrollY / max : 0;
    const d = p > .995 ? FLOOR : depthAt(p);
    m.textContent = `${d.toLocaleString('en-US')} m`;
    z.textContent = zoneAt(d);
    bar.style.transform = `scaleX(${Math.min(1, Math.max(0, p)).toFixed(4)})`;
    g.classList.toggle('deep', d >= 6000);
    // on the trench floor the gauge rests above the footer's links instead of covering them
    const floor = document.querySelector('.foot-bar');
    const top = floor ? floor.getBoundingClientRect().top : Infinity;
    const lift = Math.max(0, window.innerHeight - (parseFloat(getComputedStyle(g).bottom) || 0) - top + 10);
    g.style.transform = lift ? `translateY(${-Math.round(lift)}px)` : '';
  };
  const ask = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };
  window.addEventListener('scroll', () => { if (on) { ask(); wake(); } }, { passive: true });
  window.addEventListener('resize', ask);
  return show => {
    on = show;
    g.hidden = !show;
    if (!show) return;
    update();
    if (narrow.matches && !g.classList.contains('deep')) g.classList.add('idle');
  };
}
