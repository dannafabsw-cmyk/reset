/* Our own price chart (no DexScreener): the coin's dollar price as a line, over the last hour, 6 hours, day or week,
   from /api/chart. Hover or touch the line to read the price at any moment. In the design preview it draws example
   data, and says so. */
import { el, fmtPrice } from './common.js';

export const RANGES = [['1h', '1H'], ['6h', '6H'], ['24h', '24H'], ['7d', '7D']];
const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const PAD = { top: 16, bottom: 28, left: 0 };
const CH = 6.7;                                             // one character of the 11px mono labels

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const dayClock = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const pct = v => `${v >= 0 ? '+' : '−'}${Math.abs(v) < 10 ? Math.abs(v).toFixed(2) : Math.abs(v).toFixed(1)}%`;

/* load(range) → Promise<{ points: [[unixSeconds, price], …], reason? }> */
export function mountChart(root, { load, range = '24h', example = false }) {
  let cur = range, data = null, ask = 0;
  const price = el('b', { class: 'pc-price', text: '—' });
  const chg = el('span', { class: 'pc-chg' });
  const when = el('span', { class: 'pc-when' });
  const tabs = el('div', { class: 'pc-tabs', role: 'group', 'aria-label': 'Chart range' });
  const plot = el('div', { class: 'pc-plot' });
  const msg = el('div', { class: 'pc-msg', role: 'status' });
  const tip = el('div', { class: 'pc-tip', 'aria-hidden': 'true', hidden: true });
  root.replaceChildren(
    el('div', { class: 'pc-head' },
      el('div', { class: 'pc-now' }, price, chg, when, example ? el('span', { class: 'pc-ex', text: 'Example data' }) : null),
      tabs),
    el('div', { class: 'pc-box' }, plot, tip, msg));
  root.classList.add('pc');

  for (const [k, label] of RANGES) {
    const b = el('button', { type: 'button', 'data-r': k, 'aria-pressed': String(k === cur), text: label });
    b.addEventListener('click', () => { if (k !== cur) { cur = k; paintTabs(); fetchRange(); } });
    tabs.append(b);
  }
  const paintTabs = () => { for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.r === cur)); };

  async function fetchRange() {
    const n = ++ask;
    msg.textContent = 'Loading the chart…'; msg.hidden = false;
    let j;
    try { j = await load(cur); } catch (e) { j = { points: [], reason: (e && e.message) || 'Couldn’t load the chart.' }; }
    if (n !== ask) return;                                  // a newer range was picked meanwhile
    data = j && Array.isArray(j.points) ? j.points.filter(p => p[1] > 0) : [];
    if (data.length === 1) data = [[data[0][0] - 60, data[0][1]], data[0]];
    msg.hidden = data.length >= 2;
    msg.textContent = data.length >= 2 ? '' : (j && j.reason) || 'No trades yet.';
    draw();
  }

  function head(i) {
    if (!data || data.length < 2) { price.textContent = '—'; chg.textContent = ''; when.textContent = ''; return; }
    const first = data[0][1], at = i == null ? data[data.length - 1] : data[i];
    price.textContent = fmtPrice(at[1]);
    const v = (at[1] / first - 1) * 100;
    chg.textContent = pct(v);
    chg.className = 'pc-chg ' + (v >= 0 ? 'up' : 'down');
    when.textContent = i == null ? RANGES.find(r => r[0] === cur)[1] : (cur === '7d' ? dayClock : clock).format(at[0] * 1000);
  }

  let geo = null;
  function draw() {
    plot.replaceChildren();
    head(null);
    if (!data || data.length < 2) { geo = null; return; }
    const W = Math.max(240, plot.clientWidth), H = Math.max(160, plot.clientHeight);
    const t0 = data[0][0], t1 = data[data.length - 1][0];
    let lo = Math.min(...data.map(p => p[1])), hi = Math.max(...data.map(p => p[1]));
    if (hi === lo) { hi *= 1.05; lo *= .95; }
    const padV = (hi - lo) * .1; lo = Math.max(0, lo - padV); hi += padV;
    // four prices on the right: the margin fits the longest, so tiny prices are never cut off
    const ticks = [0, 1, 2, 3].map(k => lo + (hi - lo) * (k + .5) / 4), labs = ticks.map(fmtPrice);
    const R = Math.ceil(Math.max(...labs.map(l => l.length)) * CH) + 20;
    const x = t => PAD.left + (W - PAD.left - R) * (t1 === t0 ? 1 : (t - t0) / (t1 - t0));
    const y = v => PAD.top + (H - PAD.top - PAD.bottom) * (1 - (v - lo) / (hi - lo));
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img',
      'aria-label': `Price over ${RANGES.find(r => r[0] === cur)[1]}: from ${fmtPrice(data[0][1])} to ${fmtPrice(data[data.length - 1][1])}` });
    const defs = svgEl('defs');
    const g = svgEl('linearGradient', { id: 'pcFill', x1: 0, y1: 0, x2: 0, y2: 1 });
    g.append(svgEl('stop', { offset: 0, 'stop-color': '#8FD7F0', 'stop-opacity': '.26' }), svgEl('stop', { offset: 1, 'stop-color': '#8FD7F0', 'stop-opacity': '0' }));
    defs.append(g); svg.append(defs);
    // the grid: four prices on the right, four times along the bottom
    ticks.forEach((v, k) => {
      const yy = y(v);
      svg.append(svgEl('line', { class: 'pc-grid', x1: PAD.left, x2: W - R + 6, y1: yy, y2: yy }));
      const t = svgEl('text', { class: 'pc-yl', x: W - R + 12, y: yy + 4 }); t.textContent = labs[k]; svg.append(t);
    });
    const nx = Math.max(2, Math.min(4, Math.floor((W - R) / 80)));     // fewer times on a narrow screen, so they never touch
    for (let k = 0; k < nx; k++) {
      const t = t0 + (t1 - t0) * (k + .5) / nx, xx = x(t);
      const lab = svgEl('text', { class: 'pc-xl', x: xx, y: H - 8, 'text-anchor': 'middle' });
      lab.textContent = (cur === '7d' ? day : clock).format(t * 1000); svg.append(lab);
    }
    const pts = data.map(p => [x(p[0]), y(p[1])]);
    const line = 'M' + pts.map(p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' L');
    svg.append(svgEl('path', { class: 'pc-area', d: `${line} L${pts[pts.length - 1][0].toFixed(1)} ${H - PAD.bottom} L${pts[0][0].toFixed(1)} ${H - PAD.bottom} Z`, fill: 'url(#pcFill)' }));
    svg.append(svgEl('path', { class: 'pc-line', d: line }));
    const last = pts[pts.length - 1];
    svg.append(svgEl('circle', { class: 'pc-last', cx: last[0], cy: last[1], r: 4 }));
    // the reading: a line and a dot that follow the pointer
    const cross = svgEl('line', { class: 'pc-cross', y1: PAD.top, y2: H - PAD.bottom, x1: -10, x2: -10 });
    const dot = svgEl('circle', { class: 'pc-dot', r: 4.5, cx: -10, cy: -10 });
    svg.append(cross, dot);
    plot.append(svg);
    geo = { pts, cross, dot, W, R };
  }

  function nearest(px) {
    const { pts } = geo;
    let lo = 0, hi = pts.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pts[mid][0] < px) lo = mid; else hi = mid; }
    return px - pts[lo][0] < pts[hi][0] - px ? lo : hi;
  }
  function read(e) {
    if (!geo) return;
    const r = plot.getBoundingClientRect(), px = e.clientX - r.left;
    if (px < 0 || px > geo.W - geo.R + 6) return hide();
    const i = nearest(px), [cx, cy] = geo.pts[i];
    geo.cross.setAttribute('x1', cx); geo.cross.setAttribute('x2', cx);
    geo.dot.setAttribute('cx', cx); geo.dot.setAttribute('cy', cy);
    head(i);
    tip.hidden = false;
    tip.textContent = `${fmtPrice(data[i][1])} · ${(cur === '7d' ? dayClock : clock).format(data[i][0] * 1000)}`;
    const w = tip.offsetWidth;
    tip.style.left = `${Math.min(Math.max(0, cx - w / 2), geo.W - geo.R - w)}px`;
    tip.style.top = `${Math.max(0, cy - 44)}px`;
  }
  function hide() {
    tip.hidden = true;
    if (geo) { geo.cross.setAttribute('x1', -10); geo.cross.setAttribute('x2', -10); geo.dot.setAttribute('cx', -10); }
    head(null);
  }
  plot.addEventListener('pointermove', read);
  plot.addEventListener('pointerdown', read);
  plot.addEventListener('pointerleave', hide);

  if (window.ResizeObserver) {
    let w = 0;
    new ResizeObserver(() => { if (plot.clientWidth !== w) { w = plot.clientWidth; draw(); } }).observe(plot);
  }
  fetchRange();
  return { reload: fetchRange };
}

/* example data for the design preview: a made-up walk, the same every time for the same range */
export function exampleSeries(range, start = 0.0000314) {
  const n = { '1h': 60, '6h': 72, '24h': 96, '7d': 168 }[range] || 96;
  const step = { '1h': 60, '6h': 300, '24h': 900, '7d': 3600 }[range] || 900;
  let seed = { '1h': 3, '6h': 5, '24h': 7, '7d': 11 }[range] || 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const now = Math.floor(Date.now() / 1000 / step) * step;
  let v = start * 0.62;
  const pts = [];
  for (let i = 0; i < n; i++) {
    v *= 1 + (rnd() - .46) * .07;
    pts.push([now - (n - 1 - i) * step, v]);
  }
  const k = start / pts[pts.length - 1][1];                // end on the coin's example price
  return { points: pts.map(([t, p]) => [t, p * k]) };
}
