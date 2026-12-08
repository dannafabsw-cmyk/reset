/* Explore: every coin launched here, as a board of cards with Trending / New / Final stretch / Graduated tabs.
   The list comes from /api/coins; names, pictures, curve and price are read live from Solana (a rename shows up as
   soon as it lands), and 24h volume for Trending comes from DexScreener. */
import { $, $$, PREVIEW, initPage, el, bg, loadCoins, enrichCoins, fmtUsd, fmtSol, ago, links, note, friendly, stillHere, copyButton } from './common.js';

initPage();
const here = stillHere();
let all = [], tab = 'trending';
const FINAL = 60;                                           // "final stretch": 60% or more of the curve filled
const isGrad = c => !!c.migrated || (c.curvePct || 0) >= 100;
const size = c => c.mcapUsd || c.mcapSol || 0;
const TABS = {
  trending: { pick: () => true, sort: (a, b) => (b.vol24Usd || 0) - (a.vol24Usd || 0) || size(b) - size(a) },
  new: { pick: () => true, sort: (a, b) => (b.createdAt || 0) - (a.createdAt || 0) },
  final: { pick: c => !isGrad(c) && (c.curvePct || 0) >= FINAL, sort: (a, b) => (b.curvePct || 0) - (a.curvePct || 0) },
  grad: { pick: isGrad, sort: (a, b) => size(b) - size(a) },
};
const EMPTY = {
  trending: ['No coins yet.', 'Launched coins show up here.'],
  new: ['No coins yet.', 'Launched coins show up here.'],
  final: ['Nothing in the final stretch.', `Coins show up here once ${FINAL}% of their curve is filled.`],
  grad: ['Nothing has graduated yet.', 'A coin graduates when its curve fills and it moves to a Meteora pool.'],
};

function card(c) {
  const pct = Math.max(0, Math.min(100, c.curvePct || 0));
  const grad = isGrad(c);
  const sub = [c.vol24Usd ? `${fmtUsd(c.vol24Usd)} vol 24h` : null, PREVIEW ? 'example' : null].filter(Boolean).join(' · ');
  const card = el('a', { class: 'card', href: links.coin(c.mint), 'aria-label': `${c.name || 'Unnamed'}, $${c.symbol || '?'}` },
    el('span', { class: 'bleed', style: bg(c.image) }),
    grad ? el('span', { class: 'grad', text: 'Graduated' }) : null,
    el('span', { class: 'c-top' }, el('span', { class: 'img', style: bg(c.image) }), el('b', { text: c.name || 'Unnamed' })),
    el('span', { class: 'tile-row' }, el('span', { class: 'tk-sym', text: `$${c.symbol || '?'}` })),
    el('span', { class: 'mc', text: c.mcapUsd != null ? fmtUsd(c.mcapUsd) : c.mcapSol ? fmtSol(c.mcapSol, 0) : '—' }),
    el('span', { class: 'meta' },
      el('span', { text: c.createdAt ? `Launched ${ago(c.createdAt)}` : 'Launched on reset' }),
      sub ? el('span', { text: sub }) : null),
    el('span', { class: 'cbar' }, el('span', { class: 'bar' }, el('i', { style: `width:${pct}%` })), el('span', { class: 'lbl', text: grad ? 'Curve filled' : `${pct.toFixed(0)}% of the curve` })),
  );
  // Copy CA sits beside the card's link, not inside it (a button can't live in a link)
  return el('div', { class: 'card-w' }, card, copyButton(c.mint));
}

function render() {
  if (!here() || !$('#q')) return;
  const q = $('#q').value.trim().toLowerCase().replace(/^\$/, '');
  const T = TABS[tab];
  const list = all.filter(c => T.pick(c) && (!q || [c.name, c.symbol, c.mint].some(v => String(v || '').toLowerCase().includes(q)))).sort(T.sort);
  $('#coins').replaceChildren(...list.map(card));
  $('#count').textContent = all.length ? `${list.length} coin${list.length === 1 ? '' : 's'}` : '';
  const empty = $('#empty');
  empty.hidden = list.length > 0;
  const [b, s] = q ? ['Nothing matches that.', 'Try a name, a ticker or the full CA.'] : EMPTY[tab];
  empty.replaceChildren(el('b', { text: b }), el('span', { text: s }));
}

$('#q').addEventListener('input', render);
for (const b of $$('.tabs [role=tab]')) b.addEventListener('click', () => {
  tab = b.dataset.tab;
  for (const x of $$('.tabs [role=tab]')) x.setAttribute('aria-selected', String(x === b));
  render();
});

(async () => {
  try {
    all = await loadCoins();
    render();
    if (!PREVIEW && all.length) { await enrichCoins(all); render(); }
  } catch (e) { if (here()) { note(`**Couldn’t load the coins.** ${friendly(e)}`); render(); } }
})();
