/* The launch page: the form, the live ticket, and the launch itself.
   Launch steps: upload the picture + info (signed by the wallet) → our server builds the launch transactions with the
   4% dev cap and the block0 tax baked in, and co-signs them → the wallet approves → we send them → our server
   "settles" the coin right after block0 (takes the block0 tax, hands the fees and rename rights to the dev) →
   the coin's page. */
import CONFIG from './config.js';
import { $, S, PREVIEW, T, initPage, connect, onWallet, note, friendly, libs, siteConfig, api, fmtSol, links, refreshWallet, settleLaunch, liveStart } from './common.js';
import { setFlap, mountFlaps, clean } from './flap.js';
import * as SOL from './sol.js';
import './split.js';

initPage();
mountFlaps();
const board = $('#tkFlap');
board.classList.add('ph');

const F = {
  name: $('#name'), sym: $('#sym'), desc: $('#desc'), pic: $('#pic'), x: $('#x'), web: $('#web'),
  devBuy: $('#devBuy'),
};
let picUrl = '', busy = false, maxDev = null;
const DEV_PCT = 4;
const parseNum = s => { const t = String(s).trim().replace(',', '.'); return /^\d*\.?\d+$/.test(t) ? Number(t) : NaN; };

/* ---------- counters + live ticket ---------- */
function counter(input, out, max) {
  const upd = () => { const n = SOL.byteLen(input.value.trim()); out.textContent = `${n}/${max}`; out.classList.toggle('over', n > max); };
  input.addEventListener('input', upd); upd();
}
counter(F.name, $('#nameN'), SOL.LIMITS.name);
counter(F.sym, $('#symN'), SOL.LIMITS.symbol);
counter(F.desc, $('#descN'), SOL.LIMITS.desc);

F.name.addEventListener('input', () => { $('#tkName').textContent = F.name.value.trim() || 'Your coin'; paintGo(); });
F.sym.addEventListener('input', () => {
  const v = clean(F.sym.value).replace(/ /g, '');
  if (v !== F.sym.value) { const p = F.sym.selectionStart; F.sym.value = v; F.sym.setSelectionRange(p, p); }
  board.classList.toggle('ph', !v);
  setFlap(board, v || 'TICKER', { min: 6 });
  paintGo();
});
F.pic.addEventListener('change', () => {
  const f = F.pic.files[0];
  if (picUrl) URL.revokeObjectURL(picUrl);
  picUrl = f ? URL.createObjectURL(f) : '';
  for (const box of [$('#thumb'), $('#tkImg')]) { box.style.backgroundImage = picUrl ? `url("${picUrl}")` : ''; box.classList.toggle('has', !!picUrl); }
  $('#picN').textContent = f ? `${f.name} · ${(f.size / 1024).toFixed(0)} KB` : 'PNG, JPG, WebP or GIF, under 2 MB';
  paintGo();
});
/* the starting market cap, in dollars, live (the ticket) */
const setSolPrice = liveStart(v => { $('#kvOpen').textContent = v; });
F.devBuy.addEventListener('input', () => {
  const v = parseSol(F.devBuy.value);
  $('#payDev').textContent = v > 0 ? fmtSol(v, 3) : 'None';
  const over = maxDev != null && v > maxDev;
  $('#devHint').classList.toggle('bad', over || Number.isNaN(v));
  $('#devHint').textContent = Number.isNaN(v) ? 'Enter an amount in SOL, like 0.5.' : over ? `That’s over ${DEV_PCT}% of the supply. The most you can buy is ${fmtSol(maxDev, 3)}.` : devHintText();
  paintGo();
});
const parseSol = s => String(s).trim() ? parseNum(s) : 0;
const devHintText = () => maxDev != null ? `Up to ${DEV_PCT}% of the supply: at most ${fmtSol(maxDev, 3)}. You pay the normal fee, not the block0 tax.` : `Up to ${DEV_PCT}% of the supply. You pay the normal fee, not the block0 tax.`;

/* the side column (ticket + where the 1% goes) sticks while the form scrolls. When it's taller than the screen, it
   scrolls with the page until its bottom shows, then sticks there. */
const side = $('.ticket');
const stick = () => { side.style.top = Math.min(92, innerHeight - side.offsetHeight - 16) + 'px'; };
new ResizeObserver(stick).observe(side);
addEventListener('resize', stick);

/* ---------- checks ---------- */
function problem() {
  const name = F.name.value.trim(), sym = F.sym.value.trim(), desc = F.desc.value.trim();
  if (!name) return ['Add a name.', F.name];
  if (SOL.byteLen(name) > SOL.LIMITS.name) return ['The name is too long (32 characters max, emoji count as more).', F.name];
  if (!sym) return ['Add a ticker.', F.sym];
  if (sym.length > SOL.LIMITS.symbol) return ['The ticker is too long (10 characters max).', F.sym];
  if (!F.pic.files[0]) return ['Choose a picture.', F.pic];
  if (SOL.byteLen(desc) > SOL.LIMITS.desc) return ['The description is too long (500 characters max).', F.desc];
  const v = parseSol(F.devBuy.value);
  if (Number.isNaN(v)) return ['Enter the dev buy in SOL, like 0.5.', F.devBuy];
  if (maxDev != null && v > maxDev) return [`The dev buy can be at most ${fmtSol(maxDev, 3)} (${DEV_PCT}% of the supply).`, F.devBuy];
  for (const [inp, re, what] of [[F.x, /^(https?:\/\/)?(www\.)?(x|twitter)\.com\/\S+$/i, 'X link'], [F.web, /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i, 'website']]) {
    if (inp.value.trim() && !re.test(inp.value.trim())) return [`That ${what} doesn’t look right.`, inp];
  }
  return null;
}
function status(text, kind = '', link) {
  const s = $('#status');
  s.className = 'status' + (kind ? ' ' + kind : '');
  s.textContent = text;
  if (link) { s.append(' '); const a = document.createElement('a'); a.href = link[1]; a.textContent = link[0]; if (/^https?:/.test(link[1])) { a.target = '_blank'; a.rel = 'noopener'; } s.append(a); }
}
function paintGo() {
  const b = $('#go');
  b.classList.toggle('arrow', !busy && !PREVIEW);
  if (busy) { b.textContent = 'Launching…'; b.disabled = true; return; }
  b.disabled = false;
  if (PREVIEW) { b.textContent = 'Launch (off in the preview)'; return; }
  const sym = F.sym.value.trim();
  b.textContent = !S.wallet ? 'Connect wallet to launch' : sym ? `Launch $${sym}` : 'Launch';
}
onWallet(() => paintGo());
paintGo();

/* ---------- the launch ---------- */
async function launch() {
  if (busy) return;
  if (PREVIEW) return status('This is a design preview. Launching turns on in the real site.');
  if (!S.wallet) { try { await connect(); } catch (e) { return status(friendly(e), 'bad'); } if (!S.wallet) return; }
  const bad = problem();
  if (bad) { status(bad[0], 'bad'); bad[1].focus(); return; }
  busy = true; paintGo();
  const name = F.name.value.trim(), symbol = F.sym.value.trim(), description = F.desc.value.trim();
  const linkSet = { x: F.x.value.trim(), web: F.web.value.trim() };
  let live = null;                                          // the mint, once the launch transactions have landed
  try {
    const cfg = await siteConfig();
    if (!cfg.ready || !cfg.ready.launch) throw new Error(cfg.reason || 'Launching isn’t set up on the server yet.');
    status('Preparing the picture…');
    const image = await SOL.prepImage(F.pic.files[0]);
    status('Sign the message in your wallet to store the picture and info (no fee)…');
    const up = await SOL.uploadInfo({ provider: S.provider, wallet: S.wallet, api: CONFIG.api + '/api/meta', name, symbol, description, links: linkSet, image, fetchImpl: T.fetch || fetch });
    const mint = S.w3.Keypair.generate();
    status('Building the launch…');
    const prep = await api('/api/launch', {
      action: 'prepare', payer: S.wallet.toBase58(),
      mint: mint.publicKey.toBase58(), name, symbol, uri: up.uri, image: up.image,
      mode: 'stake',
      devBuySol: parseSol(F.devBuy.value) || 0, links: linkSet,
    });
    const onStatus = (t, sig) => status(t, '', sig ? ['View transaction', links.tx(sig)] : null);
    const m = mint.publicKey.toBase58();
    SOL.keepTicket(m, prep.ticket);
    const sigs = await SOL.signLaunch({
      w3: S.w3, conn: S.conn, provider: S.provider, txs: prep.txs, signers: [mint], onStatus,
      cosign: async tx => (await api('/api/launch', { action: 'cosign', ticket: prep.ticket, tx })).tx,
    });
    const launchSig = sigs[sigs.length - 1];
    SOL.keepTicket(m, prep.ticket, launchSig);
    live = m;
    status('Launched. Finishing up: the block0 tax, then the fees go to your wallet…', '', ['View transaction', links.tx(launchSig)]);
    await settleLaunch({ ticket: prep.ticket, sig: launchSig });
    SOL.dropTicket(m);
    status(`$${symbol} is live.`, 'ok', ['Open its page', links.coin(m)]);
    refreshWallet();
    setTimeout(() => { location.href = links.coin(m); }, 1200);
  } catch (e) {
    console.error(e);
    if (live) status(`Your coin is live, but finishing it up didn’t work yet (${friendly(e)}). Its page tries again when you open it.`, 'bad', ['Open its page', links.coin(live)]);
    else status(friendly(e), 'bad');
  } finally { busy = false; paintGo(); }
}
$('#go').addEventListener('click', launch);

/* ---------- server settings (the dev-buy cap) and SOL's dollar price, live ---------- */
if (!PREVIEW) {
  siteConfig().then(cfg => {
    if (cfg.maxDevBuySol > 0) { maxDev = cfg.maxDevBuySol; F.devBuy.placeholder = `0 to ${fmtSol(maxDev, 2).replace(' SOL', '')}`; F.devBuy.dispatchEvent(new Event('input')); }
    if (cfg.solUsd) setSolPrice(cfg.solUsd);
    if (cfg.curve) $('#tkGrad').textContent = `Graduates at ${cfg.curve.migrationMcapSol} SOL market cap`;
    if (!cfg.ready || !cfg.ready.launch) note(`**Launching is off.** ${cfg.reason || 'The server isn’t set up yet.'}`);
  }).catch(e => note(`**Launching is off.** ${e.status ? friendly(e) : 'Couldn’t reach this site’s server (/api). It needs to be deployed on Vercel.'}`));
  libs().catch(() => {});
}
