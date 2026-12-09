/* Stats: where reset's trading fees go, from /api/stats (api/_lib/stats.js says where each number comes from).
   Amounts are in SOL, with dollars at today's SOL price under them. Daily fees are drawn as bars, from the day the
   first snapshot was taken. In the design preview everything is example data, and says so. */
import { $, PREVIEW, initPage, el, api, fmtUsd, fmtFees, stillHere, quietly } from './common.js';
import { renderBurn } from './burn.js';

initPage();
const here = stillHere();
const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const sol = l => Number(l || 0) / 1e9;
let D = null, span = 7;

function usdOf(lamports) {
  return D && D.solUsd ? `≈ ${fmtUsd(sol(lamports) * D.solUsd)}` : '';
}
function card(title, lamports, sub) {
  const has = lamports != null;
  return el('div', { class: 'st-card' },
    el('div', { class: 'st-t', text: title }),
    el('div', { class: 'st-v', text: has ? fmtFees(sol(lamports)) : '—' }),
    el('div', { class: 'st-s', text: has && usdOf(lamports) ? `${usdOf(lamports)} · ${sub}` : sub }));
}

function render() {
  if (!here() || !$('#cards')) return;
  const f = D.fees, h = D.holders, b = D.buyback;
  $('#cards').replaceChildren(
    card('Lifetime revenue', D.revenue, D.revenue != null ? 'every fee $RESET has made' : 'once $RESET launches on reset'),
    card('Paid to holders', h.paid, 'in wrapped SOL'),
    card('Earned by devs', f.dev, 'to their wallets'),
    card('Buyback & burn', f.burn, 'to buy and burn $RESET'),
  );
  $('#counts').replaceChildren(...[
    ['Coins launched', String(D.coins.launched)],
    ['Graduated', String(D.coins.graduated)],
    ['Bonding now', String(D.coins.bonding)],
    ['24h volume', D.vol24Usd != null ? fmtUsd(D.vol24Usd) : '—'],
  ].map(([l, v]) => el('div', {}, el('span', { text: l }), el('b', { text: v }))));
  renderBurn($('#burn'), b.house, { example: PREVIEW });
  bars();
}

/* ---------- daily fees ---------- */
const dayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const dayName = d => dayFmt.format(new Date(d + 'T00:00:00Z'));
const svgEmpty = [];
function bars() {
  const plot = $('#dPlot'), msg = $('#dMsg');
  const all = D.days || [];
  const list = span ? all.slice(-span) : all;
  const sum = list.reduce((a, [, v]) => a + sol(v), 0);
  $('#dTotal').textContent = list.length ? fmtFees(sum) : '—';
  $('#dWhen').textContent = list.length ? `${D.solUsd ? `≈ ${fmtUsd(sum * D.solUsd)} · ` : ''}${span ? `last ${list.length} day${list.length === 1 ? '' : 's'}` : 'all days'}` : '';
  plot.replaceChildren();
  msg.textContent = !list.length ? (D.since ? `Counting started ${dayName(D.since)}. The first full day shows here the day after.` : 'Daily fees start counting once the first coin trades.')
    : D.since && !PREVIEW ? `Counted since ${dayName(D.since)}.` : PREVIEW ? 'Example data.' : '';
  if (!list.length) return;
  const W = Math.max(280, plot.clientWidth), H = 220, top = 14, bottom = 26;
  const hi = Math.max(...list.map(([, v]) => sol(v))) || 1;
  // a fixed number of day slots (7, 30, or at least 14 for All), filled from the right, so a few days of data are a
  // few bars, not one block across the whole chart
  const slots = Math.max(list.length, span || 14), n = list.length, off = slots - n;
  const gap = slots > 40 ? 2 : 6, bw = Math.max(1, (W - gap * (slots - 1)) / slots);
  for (let k = 0; k < off; k++) svgEmpty.push(k);
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': `Daily fees: ${fmtFees(sum)} over ${n} days` });
  const tip = el('div', { class: 'pc-tip', hidden: true });
  list.forEach(([d, v], i) => {
    const h = Math.max(sol(v) > 0 ? 2 : 0, (H - top - bottom) * sol(v) / hi);
    const x = (off + i) * (bw + gap), y = H - bottom - h;
    const r = svgEl('rect', { class: 'st-bar', x: x.toFixed(1), y: y.toFixed(1), width: bw.toFixed(1), height: h.toFixed(1), rx: Math.min(4, bw / 2) });
    const hit = svgEl('rect', { x: x.toFixed(1), y: top, width: (bw + gap).toFixed(1), height: H - top - bottom, fill: 'transparent' });
    const show = () => {
      for (const b of svg.querySelectorAll('.st-bar')) b.classList.toggle('on', b === r);
      tip.hidden = false;
      tip.textContent = `${dayName(d)} · ${fmtFees(sol(v))}${D.solUsd ? ` · ≈ ${fmtUsd(sol(v) * D.solUsd)}` : ''}`;
      tip.style.left = `${Math.min(Math.max(0, x + bw / 2 - tip.offsetWidth / 2), W - tip.offsetWidth)}px`;
      tip.style.top = `${Math.max(0, y - 40)}px`;
    };
    hit.addEventListener('pointermove', show); hit.addEventListener('pointerdown', show);
    svg.append(r, hit);
  });
  svg.addEventListener('pointerleave', () => { tip.hidden = true; for (const b of svg.querySelectorAll('.st-bar')) b.classList.remove('on'); });
  // the first and last day under the bars
  for (const k of svgEmpty.splice(0)) svg.prepend(svgEl('rect', { class: 'st-slot', x: (k * (bw + gap)).toFixed(1), y: H - bottom - 2, width: bw.toFixed(1), height: 2, rx: 1 }));
  for (const [i, anchor] of [[0, 'start'], [n - 1, 'end']]) {
    if (i === 0 && n === 1 && anchor === 'end') continue;
    const at = (off + i) * (bw + gap) + (anchor === 'end' ? bw : 0);
    const t = svgEl('text', { class: 'pc-xl', x: (n === 1 ? at - bw / 2 : anchor === 'start' ? at : W).toFixed(1), y: H - 6, 'text-anchor': n === 1 ? 'middle' : anchor });
    t.textContent = dayName(list[i][0]); svg.append(t);
  }
  plot.append(svg, tip);
}
for (const b of document.querySelectorAll('#dTabs button')) b.addEventListener('click', () => {
  span = Number(b.dataset.n);
  for (const x of document.querySelectorAll('#dTabs button')) x.setAttribute('aria-pressed', String(x === b));
  if (D) bars();
});
if (window.ResizeObserver) { let w = 0; new ResizeObserver(() => { const p = $('#dPlot'); if (p && D && p.clientWidth !== w) { w = p.clientWidth; bars(); } }).observe($('#dPlot')); }

/* example numbers for the design preview, labelled as such */
function example() {
  const L = n => String(Math.round(n * 1e9));
  const days = [];
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 44; i >= 1; i--) days.push([new Date(Date.now() - i * 86400e3).toISOString().slice(0, 10), L(4 + rnd() * 18 + (44 - i) * .4)]);
  return {
    example: true, solUsd: 80, revenue: L(96.3),
    coins: { launched: 128, graduated: 9, bonding: 119 },
    fees: { total: L(812.4), holders: L(324.96), dev: L(246.97), burn: L(77.99), meteora: L(162.48), block0: L(3.1), last30: L(402.7) },
    holders: { paid: L(301.2), waiting: L(23.76), on: true },
    buyback: { claimed: L(61.5), house: { symbol: 'RESET', burned: 41_250_000, left: 958_750_000, burnedPct: 4.125 } },
    vol24Usd: 184300, days, since: days[0][0],
  };
}

quietly(async () => {
  if (!here()) return;
  D = PREVIEW ? example() : await api('/api/stats');
  render();
}, { here });
