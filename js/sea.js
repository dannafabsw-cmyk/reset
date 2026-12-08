/* The dive. The site is the sea: light from the surface at the top of every page (CSS), marine snow drifting
   down behind everything, and on Home and How it works a depth gauge that counts the metres as you scroll, from the
   surface to the bottom of the deepest trench: the footer, where it says "reset the trenches."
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
  rays();
  snow();
  if (page === 'home' || page === 'how') gauge();
}

/* ---------- light from the surface (drawn in CSS: .rays) ---------- */
function rays() {
  const r = document.createElement('div');
  r.className = 'rays';
  r.setAttribute('aria-hidden', 'true');
  r.append(document.createElement('i'), document.createElement('i'));
  document.body.prepend(r);
}

/* ---------- marine snow: a few specks drifting down, nearer ones bigger, brighter and faster ---------- */
function snow() {
  const cv = document.createElement('canvas');
  cv.className = 'snow';
  cv.setAttribute('aria-hidden', 'true');
  document.body.prepend(cv);
  const ctx = cv.getContext && cv.getContext('2d');
  if (!ctx) { cv.remove(); return; }
  let W = 0, H = 0, flakes = [], raf = 0, lastY = window.scrollY, last = 0;
  const make = () => {
    const z = Math.random();
    return { x: Math.random() * W, y: Math.random() * H, z, r: .45 + z * 1.5, v: 4 + z * 15, a: .1 + z * .42, s: Math.random() * 6.3, w: .25 + Math.random() * .6 };
  };
  const size = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    W = window.innerWidth; H = window.innerHeight;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.round(Math.min(140, (W * H) / 9500));
    while (flakes.length < n) flakes.push(make());
    flakes.length = n;
  };
  const draw = () => {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#CDEEEE';
    for (const f of flakes) {
      ctx.globalAlpha = f.a;
      ctx.beginPath();
      ctx.arc(f.x + Math.sin(f.s) * 5 * f.z, f.y, f.r, 0, 6.2832);
      ctx.fill();
    }
  };
  const frame = t => {
    const dt = last ? Math.min(.05, (t - last) / 1000) : 0;
    last = t;
    const dy = window.scrollY - lastY;                     // going down the page, the snow rises past you
    lastY = window.scrollY;
    const span = H + 8;
    for (const f of flakes) {
      f.y += f.v * dt - dy * (.12 + f.z * .45);
      f.s += dt * f.w;
      if (f.y > H + 4 || f.y < -4) {                       // wrap round, keeping the spread even after a big jump
        f.y = ((((f.y + 4) % span) + span) % span) - 4;
        f.x = Math.random() * W;
      }
    }
    draw();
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
