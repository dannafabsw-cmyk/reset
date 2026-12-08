/* The dive. The site is the deep sea: a sea-floor map of a trench drawn faintly behind the top and the bottom of
   every page (assets/contours.svg), marine snow drifting down with a few glowing plankton among it, now and then a
   faint sonar ping, and on Home and How it works a depth gauge that counts the metres as you scroll, from the surface
   to the bottom of the deepest trench: the footer, where it says "reset the trenches."
   Decoration only: it reads nothing and sends nothing. Holds still when "reduce motion" is on. */
const FLOOR = 10935;                                        // Challenger Deep, in metres
const ZONES = [[0, 'Sunlight zone'], [200, 'Twilight zone'], [1000, 'Midnight zone'], [4000, 'The abyss'], [6000, 'The trenches']];
const still = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);

/* scroll (0 at the top, 1 at the footer) to metres: slow near the surface, steep at the end, so the trenches are
   the bottom of the page */
export const depthAt = p => Math.round(FLOOR * Math.pow(Math.min(1, Math.max(0, p)), 2.6));
export const zoneAt = m => ZONES.filter(([at]) => m >= at).pop()[1];

export function dive(page) {
  if (!document.body) return;
  charts();
  snow();
  if (page === 'home' || page === 'how') gauge();
}

/* ---------- the sea-floor map, top and bottom; the top one drifts slower than the page as you scroll ---------- */
function charts() {
  // both maps sit in one box the size of the page, so they never make a short page scroll past its footer
  const sea = document.createElement('div'), top = document.createElement('div'), low = document.createElement('div');
  sea.className = 'sea'; top.className = 'seafloor'; low.className = 'seafloor low';
  sea.setAttribute('aria-hidden', 'true');
  sea.append(top, low);
  document.body.prepend(sea);
  if (still()) return;
  let queued = false;
  const move = () => { queued = false; top.style.transform = `translate3d(0, ${(window.scrollY * .35).toFixed(1)}px, 0)`; };
  window.addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(move); } }, { passive: true });
}

/* ---------- marine snow: a few specks drifting down, nearer ones bigger, brighter and faster ---------- */
function snow() {
  const cv = document.createElement('canvas');
  cv.className = 'snow';
  cv.setAttribute('aria-hidden', 'true');
  document.body.prepend(cv);
  const ctx = cv.getContext && cv.getContext('2d');
  if (!ctx) { cv.remove(); return; }
  let W = 0, H = 0, flakes = [], pings = [], raf = 0, lastY = window.scrollY, last = 0, nextPing = 2.5;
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
    // sonar pings: a pair of rings opening out from somewhere in the dark, fading as they go
    ctx.lineWidth = 1;
    for (const p of pings) {
      const k = p.age / 3.4;
      ctx.strokeStyle = 'rgb(150, 222, 228)';
      for (const [rr, aa] of [[1, .2], [.62, .12]]) {
        ctx.globalAlpha = aa * (1 - k) * (1 - k);
        ctx.beginPath(); ctx.arc(p.x, p.y, 8 + rr * 150 * Math.sqrt(k), 0, 6.2832); ctx.stroke();
      }
    }
  };
  const frame = t => {
    const dt = last ? Math.min(.05, (t - last) / 1000) : 0;
    last = t;
    const dy = window.scrollY - lastY;                     // going down the page, the snow rises past you
    lastY = window.scrollY;
    const span = H + 8;
    nextPing -= dt;
    if (nextPing <= 0 && !document.hidden) {
      pings.push({ x: W * (.08 + Math.random() * .84), y: H * (.15 + Math.random() * .7), age: 0 });
      nextPing = 5 + Math.random() * 6;
    }
    for (const p of pings) { p.age += dt; p.y -= dy; }
    pings = pings.filter(p => p.age < 3.4);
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

/* ---------- the depth gauge ---------- */
function gauge() {
  const g = document.createElement('div');
  g.className = 'gauge';
  g.setAttribute('aria-hidden', 'true');
  g.innerHTML = '<i class="g-dot"></i><b class="g-m">0 m</b><span class="g-z">Sunlight zone</span><span class="g-bar"><i></i></span>';
  document.body.append(g);
  const m = g.querySelector('.g-m'), z = g.querySelector('.g-z'), bar = g.querySelector('.g-bar i');
  const floor = document.querySelector('.foot-bar');
  const narrow = window.matchMedia ? matchMedia('(max-width: 820px)') : { matches: false };
  let queued = false, idle = 0;
  // on a phone the gauge shows while you scroll and fades when you stop, so it never sits on what you're reading;
  // in the trenches it stays, resting above the footer
  const wake = () => {
    clearTimeout(idle);
    g.classList.remove('idle');
    if (narrow.matches) idle = setTimeout(() => { if (!g.classList.contains('deep')) g.classList.add('idle'); }, 1600);
  };
  const update = () => {
    queued = false;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    const p = max > 0 ? window.scrollY / max : 0;
    const d = p > .995 ? FLOOR : depthAt(p);
    m.textContent = `${d.toLocaleString('en-US')} m`;
    z.textContent = zoneAt(d);
    bar.style.transform = `scaleX(${Math.min(1, Math.max(0, p)).toFixed(4)})`;
    g.classList.toggle('deep', d >= 6000);
    // on the trench floor the gauge rests above the footer's links instead of covering them
    const top = floor ? floor.getBoundingClientRect().top : Infinity;
    const lift = Math.max(0, window.innerHeight - (parseFloat(getComputedStyle(g).bottom) || 0) - top + 10);
    g.style.transform = lift ? `translateY(${-Math.round(lift)}px)` : '';
  };
  const ask = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };
  window.addEventListener('scroll', () => { ask(); wake(); }, { passive: true });
  window.addEventListener('resize', ask);
  update();
  if (narrow.matches && !g.classList.contains('deep')) g.classList.add('idle');
}
