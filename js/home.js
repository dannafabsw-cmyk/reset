/* Home: the hero board, reset's own coin ($RESET), and the live table. */
import { $, PREVIEW, initPage, el, bg, siteConfig, loadCoins, enrichCoins, fmtUsd, fmtSol, links, note, friendly, ago, navigate, stillHere } from './common.js';
import { setFlap, mountFlaps } from './flap.js';
import { mountSplits } from './split.js';

initPage();
const here = stillHere();
mountFlaps($('main'));
mountSplits();

/* ---------- the hero board: one ticker flipping RESET → THE → META, on the same CA. Each new word sends a sonar
   ping out across the scope behind it. ---------- */
const board = $('#heroFlap');
const pinger = $('.scope .ping');
const ping = () => { if (!pinger) return; pinger.classList.remove('go'); void pinger.offsetWidth; pinger.classList.add('go'); };
const WORDS = [['RESET', 1800], ['THE', 1300], ['META', 2600]];    // word, how long it stays up (ms)
let w = 0;
ping();
(function next() {
  setTimeout(() => {
    if (!board.isConnected) return;                          // another page was swapped in
    if (!document.hidden) { w = (w + 1) % WORDS.length; setFlap(board, WORDS[w][0], { min: 5 }); ping(); }
    next();
  }, WORDS[w][1]);
})();

/* ---------- $RESET: its picture, ticker and a Copy CA button, once its CA is set in the admin panel ---------- */
const copy = $('#houseCopy');
copy.addEventListener('click', () => { if (copy.getAttribute('aria-disabled') === 'true') note('**$RESET isn’t live yet.** Its CA is copyable here the moment it launches.'); });
siteConfig().then(cfg => {
  const m = cfg.houseMint, card = cfg.houseCoin || {};
  if (!m) return;
  if (card.symbol) { $('#houseSym').textContent = card.symbol; $('#houseTk').setAttribute('aria-label', `$${card.symbol}`); }
  // the coin's picture over reset's icon, so a picture that fails to load still leaves the icon
  if (card.image) { const img = $('#houseImg'); img.replaceChildren(); img.classList.add('has'); img.setAttribute('style', bg(card.image).replace(/\)$/, '), url("assets/icon.svg")')); }
  copy.removeAttribute('aria-disabled');
  copy.textContent = 'Copy CA';
  copy.title = m;
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(m); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy CA'; }, 1500); } catch { note(m); }
  });
}).catch(() => {});

/* ---------- live now ---------- */
function row(c) {
  const href = links.coin(c.mint);
  const pct = Math.max(0, Math.min(100, c.curvePct || 0));
  const grad = c.migrated || pct >= 100;
  const mcap = c.mcapUsd != null ? fmtUsd(c.mcapUsd) : c.mcapSol ? fmtSol(c.mcapSol, 0) : '—';
  return el('tr', { class: 'row', onclick: e => { if (!e.target.closest('a')) navigate(href); } },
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
  if (!here() || !$('#live')) return;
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
    if (!here()) return;
    paint([]);
    note(`**Couldn’t load the coins.** ${friendly(e)}`);
  }
})();
