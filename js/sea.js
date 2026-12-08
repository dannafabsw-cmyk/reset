/* The dive. The site is the sea, drawn the way real water behaves. At the top of every page you're just under the
   surface looking up: through it you see the sky, a bright window that wobbles with the waves (beyond its edge the
   surface turns into a dark mirror, as it really does), and shafts of sunlight fan down from it. As you scroll you sink
   and tilt down; the water takes the red out of the light, so it gets bluer and darker; and at the bottom of every
   page you're just over the sea floor, with the light the waves focus dancing over it, in front of the trench that is
   the footer ("reset the trenches."). Marine snow drifts down through it all, a few specks glowing, and the pointer sends ripples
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
const FLOOR_M = 16;                                         // how deep the sea floor is, in the scene's metres
const VERT = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }';
const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes;      // canvas pixels
uniform float uT;       // seconds
uniform float uCamY;    // the camera's depth (m, negative)
uniform float uPitch;   // looking up (+) or down (-), radians
uniform float uYaw;
uniform float uFloor;   // depth of the sea floor (m, positive)
uniform float uQ;       // 1 desktop, 0 phone
uniform vec4 uRip[4];   // pointer ripples: x, y (canvas pixels, y down), start time, strength

const vec3 SUN = vec3(.28, .92, .27);                  // towards the sun, before refraction (normalised below)
const vec3 ABS = vec3(.42, .085, .055);                 // how fast water swallows red, green, blue light, per metre
const vec3 SCAT = vec3(.024, .12, .14);                 // the colour the water itself glows with, lit from above

float hash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p), u = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y); }

/* the surface: a few long swells and shorter chop, as a height field (m) and its slope */
vec3 waves(vec2 p, float t) {
  vec2 d1 = normalize(vec2(1., .3)), d2 = normalize(vec2(-.4, 1.)), d3 = normalize(vec2(.7, -.8)), d4 = normalize(vec2(-1., -.2));
  float h = 0.; vec2 g = vec2(0.);
  float k, a, ph;
  k = .55; a = .14; ph = dot(d1, p) * k + t * .9;  h += a * sin(ph); g += a * k * cos(ph) * d1;
  k = .9;  a = .08; ph = dot(d2, p) * k + t * 1.2; h += a * sin(ph); g += a * k * cos(ph) * d2;
  k = 1.7; a = .035; ph = dot(d3, p) * k + t * 1.7; h += a * sin(ph); g += a * k * cos(ph) * d3;
  k = 2.9; a = .018; ph = dot(d4, p) * k + t * 2.3; h += a * sin(ph); g += a * k * cos(ph) * d4;
  // small chop from noise
  vec2 q = p * 1.6 + vec2(t * .35, -t * .25);
  float n0 = noise(q), nx = noise(q + vec2(.05, 0.)), nz = noise(q + vec2(0., .05));
  g += vec2(nx - n0, nz - n0) / .05 * .06;
  return vec3(h, g);
}
vec3 surfNormal(vec2 p, float t) { vec3 w = waves(p, t); return normalize(vec3(-w.y, 1., -w.z)); }

/* light focused by the waves onto anything below: the folded, moving net of bright lines real caustics make
   (the well-known "water caustic" loop). Repeats every 1 unit; about 0 to 1. */
float caustic(vec2 uv, float t) {
  vec2 p = mod(uv * 6.28318, 6.28318) - 250.;
  vec2 i = p; float c = 1.;
  for (int n = 0; n < 5; n++) {
    float tt = t * (1. - 3.5 / float(n + 1));
    i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
    float sx = sin(i.x + tt), cy = cos(i.y + tt);
    sx = abs(sx) < 1e-4 ? 1e-4 : sx; cy = abs(cy) < 1e-4 ? 1e-4 : cy;
    c += 1. / length(vec2(p.x / (sx / .005), p.y / (cy / .005)));
  }
  c /= 5.; c = 1.17 - pow(c, 1.4);
  return min(pow(abs(c), 8.), 1.2);
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  // pointer ripples bend the view a little where they pass, like rings on glass
  vec2 bend = vec2(0.);
  for (int k = 0; k < 4; k++) {
    vec4 r = uRip[k];
    float age = uT - r.z;
    if (r.w <= 0. || age < 0. || age > 3.) continue;
    vec2 d = px - r.xy; float dist = length(d), front = age * 240. * uRes.y / 900.;
    float e = (dist - front) / (40. * uRes.y / 900.);
    bend += d / max(dist, 1.) * sin((dist - front) * .09 * 900. / uRes.y) * exp(-e * e) * exp(-age * 1.3) * r.w * 6. * uRes.y / 900.;
  }
  px += bend;
  vec2 uv = (vec2(px.x, uRes.y - px.y) * 2. - uRes) / uRes.y;
  float t = uT;
  vec3 ro = vec3(0., uCamY, 0.);
  float cp = cos(uPitch), sp = sin(uPitch), cy = cos(uYaw), sy = sin(uYaw);
  vec3 fw = vec3(sy * cp, sp, cy * cp), rt = normalize(vec3(cy, 0., -sy)), up = cross(fw, rt);
  vec3 rd = normalize(fw * 1.55 + rt * uv.x + up * uv.y);
  vec3 sunUW = normalize(vec3(SUN.x, SUN.y * 1.8, SUN.z));     // sunlight underwater: refracted, steeper

  // the water itself: lit from above, darker looking down and deeper
  float depth = -uCamY;
  vec3 fogc = SCAT * (.45 + .55 * smoothstep(-.6, .7, rd.y)) * exp(-ABS * max(depth - rd.y * 4., 0.) * .55);
  fogc += vec3(.05, .16, .17) * pow(max(dot(rd, sunUW), 0.), 6.) * exp(-ABS * depth * .4);

  float dist = 60.;
  vec3 hit = vec3(0.);
  vec3 col = fogc;
  if (rd.y > 0.) {
    // the underside of the surface: through it, the sky (Snell's window); beyond its edge, a mirror of the deep
    dist = (0. - uCamY) / rd.y;
    vec3 P = ro + rd * dist;
    vec3 N = surfNormal(P.xz, t);
    vec3 r = refract(rd, -N, 1.333);
    vec3 surf;
    if (dot(r, r) < .01) {
      surf = SCAT * .35 * (.6 + .4 * noise(P.xz * 2. + t));      // total internal reflection: the dark water below
    } else {
      float sky = .55 + .45 * r.y;
      float lens = caustic(P.xz * .42, t * .6 + 23.) + .5 * caustic(P.xz * .9 + .3, t * .8 + 7.);   // the waves focusing the sky's light
      surf = vec3(.62, .86, .92) * sky * (.32 + 1.5 * lens) + vec3(1., .95, .85) * pow(max(dot(r, normalize(SUN)), 0.), 40.) * 6.;
      surf *= smoothstep(.0, .3, r.y);
    }
    float through = 1. - exp(-dist * .02);
    col = mix(surf * exp(-ABS * dist), fogc, clamp(1. - exp(-dist * .085), 0., 1.));
  } else {
    // the sea floor: rippled sand under a net of moving light
    float df = (-uFloor - uCamY) / rd.y;
    if (df > 0. && df < 70.) {
      dist = df;
      vec3 P = ro + rd * df;
      vec2 s = P.xz;
      float n = noise(s * .35) * .6 + noise(s * 1.1) * .3;
      float ph = s.y * 2.6 + s.x * .5 + n * 5.;
      float face = .5 + .5 * cos(ph - .8);
      vec3 sand = mix(vec3(.36, .36, .30), vec3(.74, .70, .58), .35 + .45 * face + .2 * noise(s * 9.));
      vec2 sp2 = s + sunUW.xz / sunUW.y * uFloor;                  // where its light came through the surface
      float c = caustic(sp2 * .16, t * .5 + 11.) * 1.3 + caustic(sp2 * .29 + .37, t * .62 + 41.) * .5;
      float light = exp(-.04 * uFloor) * (.4 + 2.4 * c * exp(-df * .03));
      vec3 lit = sand * light * exp(-ABS * uFloor * .55);
      col = mix(lit * exp(-ABS * df), fogc, clamp(1. - exp(-df * .06), 0., 1.));
    }
  }

  // shafts of light fanning down from the sun's place on the surface, swaying as the waves above move
  vec3 sl = vec3(dot(sunUW, rt), dot(sunUW, up), dot(sunUW, fw));
  vec2 ss = sl.xy / max(sl.z, .05) * 1.55;
  vec2 dv = uv - ss;
  float ang = atan(dv.x, -dv.y) + .03 * sin(t * .23) + .02 * sin(t * .14 + 1.7);
  float r1 = noise(vec2(ang * 22. + t * .06, t * .08)), r2 = noise(vec2(ang * 57. - t * .05, 4.1 + t * .12));
  float shaft = pow(r1 * .62 + r2 * .38, 3.) * (.35 + noise(vec2(ang * 6. + 2., t * .05)));
  float reach = exp(-length(dv) * .55) * smoothstep(-.2, .5, dv.y < 0. ? 1. : 0.) * exp(-ABS.g * depth * 1.2);
  col += vec3(.42, .80, .80) * shaft * reach * .55 * (rd.y > 0. ? smoothstep(.0, .12, dist * .02) + .25 : 1.);

  // a camera, not an eye: a gentle vignette, then tone and grain
  col *= 1. - .22 * dot(uv * .5, uv * .5);
  col = 1. - exp(-col * 1.25);
  col = pow(col, vec3(1. / 2.2));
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
  for (const k of ['uRes', 'uT', 'uCamY', 'uPitch', 'uYaw', 'uFloor', 'uQ', 'uRip']) U[k] = gl.getUniformLocation(prog, k);
  document.body.prepend(cv);
  document.documentElement.classList.add('gl');

  const phone = coarse(), calm = still();
  const scale = phone ? .4 : .5;                            // soft water needs few pixels: drawn small, stretched
  let W = 0, H = 0, raf = 0, last = 0, lost = false, deep = 0, yaw = 0, aim = 0;
  const rip = new Float32Array(16);
  let ri = 0, lx = -1e4, ly = -1e4, lt = 0;
  const now = () => (Date.now() / 1000) % 1800;            // the same water at the same moment on every page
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
    // the dive: from just under the surface looking up (top of the page) down to just over the sea floor looking
    // down (the footer); eased, so a jump glides
    const p = deep += (scrolled() - deep) * (calm ? 1 : .1);
    yaw += (aim - yaw) * .05;
    gl.uniform2f(U.uRes, cv.width, cv.height);
    gl.uniform1f(U.uT, calm ? 200 : now());
    gl.uniform1f(U.uCamY, -(2.8 + p * (FLOOR_M - 5.8)));
    gl.uniform1f(U.uPitch, .3 - p * .62);
    gl.uniform1f(U.uYaw, yaw);
    gl.uniform1f(U.uFloor, FLOOR_M);
    gl.uniform1f(U.uQ, phone ? 0 : 1);
    gl.uniform4fv(U.uRip, rip);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const frame = t => {
    raf = requestAnimationFrame(frame);
    if (phone && t - last < 32) return;                      // 30 frames a second is plenty on a phone
    last = t;
    draw();
  };
  const ripple = (x, y, s) => { rip.set([x * scale, y * scale, now(), s], (ri++ % 4) * 4); };
  size();
  window.addEventListener('resize', () => { size(); if (calm) draw(); });
  document.addEventListener('reset:page', () => { if (calm) draw(); });
  cv.addEventListener('webglcontextlost', e => { e.preventDefault(); lost = true; cancelAnimationFrame(raf); cv.remove(); document.documentElement.classList.replace('gl', 'no-gl'); });
  if (calm) { window.addEventListener('scroll', draw, { passive: true }); draw(); return true; }
  // the pointer stirs the water: a ripple every few steps it moves, a bigger one where it presses
  window.addEventListener('pointermove', e => {
    const t = performance.now(), dx = e.clientX - lx, dy = e.clientY - ly;
    if (t - lt < 110 || dx * dx + dy * dy < 900) return;
    aim = (e.clientX / innerWidth - .5) * .05;            // and turns the view a touch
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
