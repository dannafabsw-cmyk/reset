/* Home: the hero board, reset's own coin ($RESET), and the live table. */
import { $, PREVIEW, initPage, el, bg, siteConfig, loadCoins, enrichCoins, fmtUsd, fmtSol, short, links, note, friendly, ago, liveStart } from './common.js';
import { setFlap, mountFlaps } from './flap.js';
import './split.js';

initPage();
mountFlaps($('main'));

/* ---------- the hero board: one ticker flipping RESET → THE → META, on the same CA ---------- */
const board = $('#heroFlap');
const WORDS = [['RESET', 1800], ['THE', 1300], ['META', 2600]];    // word, how long it stays up (ms)
let w = 0;
(function next() {
  setTimeout(() => {
    if (!document.hidden) { w = (w + 1) % WORDS.length; setFlap(board, WORDS[w][0], { min: 5 }); }
    next();
  }, WORDS[w][1]);
})();

/* ---------- the starting market cap, in dollars, live ---------- */
liveStart(v => { $('#startLive').textContent = v; });

/* ---------- $RESET: shows its CA once it's set on the server (HOUSE_MINT). Until then: "CA soon". ---------- */
siteConfig().then(cfg => {
  const m = cfg.houseMint;
  if (!m) return;
  $('#houseCa').textContent = short(m);
  $('#houseCa').title = m;
  const copy = $('#houseCopy');
  copy.removeAttribute('aria-disabled');
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(m); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy CA'; }, 1500); } catch { note(m); }
  });
  const chart = $('#houseChart');
  chart.removeAttribute('aria-disabled');
  chart.href = links.coin(m);
}).catch(() => {});
for (const c of [$('#houseCopy'), $('#houseChart')]) c.addEventListener('click', e => { if (c.getAttribute('aria-disabled') === 'true') { e.preventDefault(); note('**$RESET isn’t live yet.** Its CA shows here the moment it launches.'); } });

/* ---------- live now ---------- */
function row(c) {
  const href = links.coin(c.mint);
  const pct = Math.max(0, Math.min(100, c.curvePct || 0));
  const grad = c.migrated || pct >= 100;
  const mcap = c.mcapUsd != null ? fmtUsd(c.mcapUsd) : c.mcapSol ? fmtSol(c.mcapSol, 0) : '—';
  return el('tr', { class: 'row', onclick: e => { if (!e.target.closest('a')) location.href = href; } },
    el('td', {}, el('a', { class: 'tok', href },
      el('span', { class: 'img', style: bg(c.image) }),
      el('span', {}, el('b', { text: c.name || 'Unnamed' }), el('small', { text: `$${c.symbol || '?'}${PREVIEW ? ' · example' : ''}` })))),
    el('td', { class: 'hide-s' }, el('span', { class: 'st' }, grad ? 'Graduated' : 'Bonding', el('i', { text: c.createdAt ? ago(c.createdAt) : '' }))),
    el('td', {}, el('span', { class: 'num', text: mcap })),
    el('td', { class: 'hide-m' }, el('span', { class: 'mono13', text: c.raisedSol != null ? fmtSol(c.raisedSol, 1) : '—' })),
    el('td', { class: 'hide-s' }, el('span', { class: 'line-bar' }, el('span', { class: 'track' }, el('i', { style: `width:${pct}%` })), el('span', { class: 'mono13', text: `${pct.toFixed(0)}%` }))),
    el('td', { class: 'hide-m' }, el('span', { class: 'mono13', text: c.feeBps ? `${c.feeBps / 100}%` : '—' })),
    el('td', {}, el('a', { class: 'view', href, text: 'View' })),
  );
}

function paint(list) {
  // bonding coins first (newest on top), then graduated ones
  const sorted = list.slice().sort((a, b) => ((a.migrated || a.curvePct >= 100) - (b.migrated || b.curvePct >= 100)) || (b.createdAt || 0) - (a.createdAt || 0));
  $('#live').replaceChildren(...sorted.slice(0, 8).map(row));
  $('#liveEmpty').hidden = list.length > 0;
}

(async () => {
  try {
    const list = await loadCoins();
    paint(list);
    if (!PREVIEW && list.length) paint(await enrichCoins(list.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 24), { market: false }));
  } catch (e) {
    paint([]);
    note(`**Couldn’t load the coins.** ${friendly(e)}`);
  }
})();
