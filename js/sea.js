/* The ring. Behind every page: a dark room with a cold teal undertone, slow drifting haze, fine grain, and one big
   ring of light with a light sweeping round it, like a restart spinner (the same background as the intro video).
   At the top of a page the ring is a horizon low on the screen; as you scroll it rises and draws in, and by the
   footer it is a power symbol (a gap at the top, lit amber) behind "reset the trenches." Specks of dust drift
   through it all, a few glowing, and the pointer turns the ring's light a little towards itself.
   One WebGL canvas fixed behind the page draws the ring and the haze, a 2D canvas the dust. Both are made once and
   live on as you move between pages (js/nav.js). Decoration only: it reads nothing and sends nothing. With "reduce
   motion" on it holds still; without WebGL the page keeps its plain gradient.
   The depth gauge is still here from the dive and works as before. */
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
    if (!ring()) document.documentElement.classList.add('no-gl');
    dust();
    showGauge = gauge();
  }
  showGauge(page === 'home' || page === 'how');
}

/* ---------- the ring ---------- */
const VERT = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }';
const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes;      // canvas pixels
uniform float uS;       // canvas pixels per CSS pixel
uniform float uT;       // seconds
uniform vec2 uC;        // the ring's centre (CSS pixels, y down)
uniform float uR;       // its radius (CSS pixels)
uniform float uGap;     // 0 a full ring, 1 a power symbol (gap at the top)
uniform float uI;       // brightness
uniform float uAmb;     // 0 teal, 1 amber
uniform float uSpin;    // where the sweeping light is (radians, 0 at the top)

float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p), u = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y); }
float fbm(vec2 p) { float a = .5, s = 0.; for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + 17.1; a *= .5; } return s; }

void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uS;    // CSS pixels, y down
  vec2 view = uRes / uS;
  vec2 uv = px / view.y;
  // the room: near-black with a cold teal undertone, a little lighter in the middle
  vec3 col = mix(vec3(.006, .020, .025), vec3(.014, .050, .060), smoothstep(1.25, 0., length((px - view * vec2(.5, .44)) / (view * vec2(.78, .88)))));
  // slow drifting haze
  vec2 q = uv * 1.5 + vec2(uT * .025, -uT * .012);
  float f = fbm(q + 1.3 * vec2(fbm(q * 1.6 + uT * .04), fbm(q * 1.6 - uT * .03 + 5.2)));
  col += vec3(.020, .070, .080) * smoothstep(.25, .9, f) * 1.3;
  // the ring: a thin bright line, its glow, and a light sweeping round it
  vec2 d = px - uC;
  float r = length(d), dist = abs(r - uR);
  float ang = atan(d.x, -d.y);
  float gap = mix(1., smoothstep(.13, .30, abs(ang)), uGap);
  float sw1 = pow(.5 + .5 * cos(ang - uSpin), 7.);
  float sw2 = pow(.5 + .5 * cos(ang + uSpin * .62 + 2.1), 12.);
  float lit = (.28 + 1.5 * sw1 + .7 * sw2) * uI;
  vec3 teal = vec3(.50, .90, .93), amber = vec3(1., .66, .10);
  vec3 rc = mix(teal, amber, clamp(uAmb * (.55 + .9 * sw1), 0., 1.));
  float lw = max(1.7, 1.1 / uS);                                     // keep the line crisp but never thinner than a pixel
  float core = exp(-pow(dist / lw, 2.)), g1 = exp(-dist / 10.), g2 = exp(-dist / 70.), g3 = exp(-dist / 320.);
  col += rc * lit * (gap * (core * 1.25 + g1 * .42) + mix(.35, 1., gap) * g2 * .16) + rc * uI * g3 * .07;
  col += rc * uI * .05 * smoothstep(.2, .9, f) * exp(-dist / 260.);
  // a camera, not an eye: vignette, tone and grain
  vec2 v = (px - view * .5) / (view * vec2(.6, .76)); col *= 1. - .38 * dot(v, v);
  col = 1. - exp(-col * 1.5);
  col += (hash(gl_FragCoord.xy + fract(uT) * 91.7) - .5) * .028;
  gl_FragColor = vec4(col, 1.);
}`;

function shader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn('reset: the ring shader didn’t compile', gl.getShaderInfoLog(s)); return null; }
  return s;
}

const ease = x => x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
const mix = (a, b, x) => a + (b - a) * x;

/* where the ring sits as you scroll: a horizon at the top of the page, rising and drawing in, then a power symbol
   behind the footer. Each stop: scroll, centre x and y (share of the screen), radius (share of the larger side),
   gap, brightness, amber. */
const STOPS = [
  [0,    .50, 1.58, 1.00, 0, .80, .22],
  [.45,  .74, .62,  .30,  0, .50, .28],
  [1,    .50, .52,  .25,  1, .90, .70],
];
function placeAt(p, W, H) {
  let i = 0;
  while (i < STOPS.length - 2 && p > STOPS[i + 1][0]) i++;
  const a = STOPS[i], b = STOPS[i + 1], m = ease(Math.min(1, Math.max(0, (p - a[0]) / (b[0] - a[0]))));
  const L = Math.max(W, H), phone = W < 720;
  const R = mix(a[3], b[3], m) * L * (phone ? 1.35 : 1);
  // the first stop's centre sits below the screen so only the top of the ring shows, low down
  let cy = mix(a[2], b[2], m) * H;
  if (i === 0) cy = mix(H * .78 + R, b[2] * H, m);
  return { x: mix(a[1], b[1], m) * W, y: cy, r: R, gap: mix(a[4], b[4], m), i: mix(a[5], b[5], m), amb: mix(a[6], b[6], m) };
}

function ring() {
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
  for (const k of ['uRes', 'uS', 'uT', 'uC', 'uR', 'uGap', 'uI', 'uAmb', 'uSpin']) U[k] = gl.getUniformLocation(prog, k);
  document.body.prepend(cv);
  document.documentElement.classList.add('gl');

  const phone = coarse(), calm = still();
  // the haze is soft and needs few pixels, but the ring's line wants to stay sharp: a little under the screen's own
  const scale = phone ? Math.min(1, (window.devicePixelRatio || 1) * .6) : Math.min(1.25, (window.devicePixelRatio || 1) * .75);
  let W = 0, H = 0, raf = 0, last = 0, lost = false, deep = 0, shown = false, aim = 0, turn = 0;
  const now = () => (Date.now() / 1000) % 1800;            // the same light at the same moment on every page
  const size = () => {
    W = window.innerWidth; H = window.innerHeight;
    cv.width = Math.max(2, Math.round(W * scale)); cv.height = Math.max(2, Math.round(H * scale));
    gl.viewport(0, 0, cv.width, cv.height);
  };
  const scrolled = () => {
    const max = document.documentElement.scrollHeight - innerHeight;
    return max > 0 ? Math.min(1, Math.max(0, scrollY / max)) : 0;
  };
  const draw = () => {
    if (lost) return;
    const p = deep += (scrolled() - deep) * (calm ? 1 : .08);    // eased, so a jump glides
    turn += (aim - turn) * .04;
    const k = placeAt(p, W, H), t = calm ? 200 : now();
    gl.uniform2f(U.uRes, cv.width, cv.height);
    gl.uniform1f(U.uS, cv.width / W);
    gl.uniform1f(U.uT, t);
    gl.uniform2f(U.uC, k.x, k.y);
    gl.uniform1f(U.uR, k.r);
    gl.uniform1f(U.uGap, k.gap);
    gl.uniform1f(U.uI, k.i);
    gl.uniform1f(U.uAmb, k.amb);
    gl.uniform1f(U.uSpin, t * .7 + 1.2 + turn);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const frame = t => {
    raf = requestAnimationFrame(frame);
    if (phone && t - last < 32) return;                      // 30 frames a second is plenty on a phone
    last = t;
    draw();
    if (!shown) { shown = true; cv.classList.add('on'); }    // fade in over the page's matching colours
  };
  size();
  window.addEventListener('resize', () => { size(); if (calm) draw(); });
  document.addEventListener('reset:page', () => { if (calm) draw(); });
  cv.addEventListener('webglcontextlost', e => { e.preventDefault(); lost = true; cancelAnimationFrame(raf); cv.remove(); document.documentElement.classList.replace('gl', 'no-gl'); });
  if (calm) { window.addEventListener('scroll', draw, { passive: true }); draw(); cv.classList.add('on'); return true; }
  // the pointer pulls the sweeping light a little towards itself
  window.addEventListener('pointermove', e => {
    const k = placeAt(deep, W, H);
    const a = Math.atan2(e.clientX - k.x, -(e.clientY - k.y));
    aim = Math.sin(a - (now() * .7 + 1.2)) * .35;
  }, { passive: true });
  raf = requestAnimationFrame(frame);
  return true;
}

/* ---------- dust: specks drifting slowly, nearer ones bigger, brighter and faster ---------- */
function dust() {
  const cv = document.createElement('canvas');
  cv.className = 'snow';
  cv.setAttribute('aria-hidden', 'true');
  const ctx = cv.getContext && cv.getContext('2d');
  if (!ctx) return;
  document.body.prepend(cv);
  let W = 0, H = 0, flakes = [], raf = 0, lastY = window.scrollY, last = 0;
  /* one in ten specks glows teal (one in forty amber) and slowly brightens and dims */
  const make = () => {
    const z = Math.random(), k = Math.random();
    return { x: Math.random() * W, y: Math.random() * H, z, r: .45 + z * 1.5, v: -(3 + z * 9), a: (.1 + z * .42) * .55, s: Math.random() * 6.3, w: .25 + Math.random() * .6,
      glow: k < 1 / 40 ? 'amber' : k < 1 / 10 ? 'cyan' : null, ph: Math.random() * 6.3 };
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
    const n = Math.round(Math.min(130, (W * H) / 10000));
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
    let dy = window.scrollY - lastY;                       // scrolling moves the nearer specks a little (parallax)
    lastY = window.scrollY;
    if (Math.abs(dy) > H) dy = 0;                           // a new page starts at the top: no rush of dust
    const span = H + 8;
    for (const f of flakes) {
      f.y += f.v * dt - dy * (.05 + f.z * .2);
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
