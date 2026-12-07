/* Stake proposals.
   GET  /api/proposals?m=<mint>                                   the coin's proposals
   POST /api/proposals { action: 'create', payload, signature }   a holder proposes a vamp of a coin on Meteora, with a reason
   POST /api/proposals { action: 'back', payload, signature }     back one with the coins you hold
   POST /api/proposals { action: 'decide', payload, signature }   the dev approves or rejects one
   A proposal is open for 24 hours. Backing counts what each backer holds when it's checked: min(what they held when
   they backed, what they hold now), priced in dollars. Once backers hold $250 of the coin inside those 24 hours it's
   ready, and the dev decides: approve (reset applies the vamp on-chain) or reject. Coins never move. */
import crypto from 'crypto';
import { route, send, readBody, query, HttpError, signedPayload } from './_lib/http.js';
import { solana, resetKey, isAddress, b58decode, balanceOf } from './_lib/env.js';
import { RULES, backingUsd, cleanReason } from './_lib/core.js';
import { readJson, update, coinPath, propsPath, saveCoin } from './_lib/store.js';
import { coinUsd } from './_lib/price.js';
import { vampOf, applyRename } from './_lib/vamp.js';

const MAX_OPEN = 12;
const decode = s => { if (!isAddress(s)) throw new HttpError(400, 'That wallet address isn’t valid.'); return b58decode(s); };
/* the coin's dollar price; S is the loaded Solana code (null if it didn't load: then there's no price) */
const price = (S, coin) => S ? coinUsd({ client: S.client(), pool: coin.pool ? new S.L.w3.PublicKey(coin.pool) : null, mint: coin.mint }).catch(() => null) : Promise.resolve(null);
const barOf = coin => coin.barUsd || RULES.barUsd;

export function statusOf(p, now = Date.now()) {
  if (p.status === 'passed') return 'applied';             // records from before the dev had the final say
  if (p.status === 'open' && now > p.endsAt) return 'expired';
  return p.status;
}
function view(p, coin, priceUsd) {
  const backed = Object.values(p.counted || p.backers || {}).reduce((a, v) => a + BigInt(v), 0n);
  const { backers, counted, ...rest } = p;
  return { ...rest, status: statusOf(p), backers: Object.keys(backers || {}).length, backedUsd: backingUsd(backed, priceUsd), barUsd: barOf(coin) };
}
async function stakeCoin(mint) {
  if (!isAddress(mint)) throw new HttpError(400, 'That isn’t a coin address.');
  const { data: coin } = await readJson(coinPath(mint));
  if (!coin) throw new HttpError(404, 'That coin wasn’t launched on reset.');
  return coin;
}

/* a signed request under any of these wordings */
function signedAs(body, prefixes) {
  let err;
  for (const x of prefixes) { try { return signedPayload(body, x, decode); } catch (e) { err = e; } }
  throw err;
}

export default route(async (req, res) => {
  if (req.method === 'GET') {
    const m = query(req, 'm');
    if (!isAddress(m)) throw new HttpError(400, 'That isn’t a coin address.');
    const [{ data: coin }, { data: props }] = await Promise.all([readJson(coinPath(m)), readJson(propsPath(m))]);
    if (!coin) throw new HttpError(404, 'That coin wasn’t launched on reset.');
    const S = await solana().catch(() => null);            // the list still shows if the Solana code can't load
    const priceUsd = await price(S, coin);
    const list = ((props && props.proposals) || []).map(p => view(p, coin, priceUsd)).sort((a, b) => b.createdAt - a.createdAt);
    return send(res, 200, { barUsd: barOf(coin), windowH: coin.windowH || RULES.windowH, dev: coin.dev, priceUsd, proposals: list }, 'public, s-maxage=3');
  }
  if (req.method !== 'POST') throw new HttpError(405, 'Use GET or POST.');
  const body = await readBody(req);
  if (!resetKey()) throw new HttpError(503, 'Proposals aren’t set up on the server yet.');
  const S = await solana();
  const a = S.authority();

  if (body.action === 'create') {
    const p = signedPayload(body, 'Propose a change', decode);
    const coin = await stakeCoin(String(p.mint || ''));
    const held = await balanceOf(p.wallet, coin.mint);
    if (held <= 0n) throw new HttpError(403, 'You need to hold this coin to propose a change.');
    const reason = cleanReason(p.reason);
    const id = await vampOf(S, String(p.source || ''), coin);
    const now = Date.now();
    const prop = { id: crypto.randomBytes(5).toString('hex'), kind: 'vamp', ...id, reason, by: p.wallet, createdAt: now, endsAt: now + (coin.windowH || RULES.windowH) * 3600_000, status: 'open', backers: { [p.wallet]: held.toString() } };
    await update(propsPath(coin.mint), data => {
      const list = (data && data.proposals) || [];
      if (list.filter(x => statusOf(x, now) === 'open').length >= MAX_OPEN) throw new HttpError(429, 'There are too many open proposals on this coin. Back one of those instead.');
      return { proposals: [prop, ...list].slice(0, 200) };
    }, `Proposal for $${coin.symbol}: vamp $${id.symbol}`);
    const r = await recount(S, coin, prop.id);
    return send(res, 200, { proposal: view(r.prop || prop, coin, r.priceUsd), ready: r.ready, backedUsd: r.backedUsd });
  }

  if (body.action === 'back') {
    const p = signedAs(body, ['Vouch for a change', 'Back a change']);   // the old wording still works for pages open from before
    const coin = await stakeCoin(String(p.mint || ''));
    const pid = String(p.id || '');
    const held = await balanceOf(p.wallet, coin.mint);
    if (held <= 0n) throw new HttpError(403, 'You need to hold this coin to back a change.');
    await update(propsPath(coin.mint), data => {
      const list = (data && data.proposals) || [];
      const prop = list.find(x => x.id === pid);
      if (!prop) throw new HttpError(404, 'That proposal doesn’t exist.');
      if (statusOf(prop) !== 'open') throw new HttpError(409, 'That proposal isn’t taking backing any more.');
      prop.backers = { ...(prop.backers || {}), [p.wallet]: held.toString() };
      return { proposals: list };
    }, `Backed a proposal on $${coin.symbol}`);
    const r = await recount(S, coin, pid);
    return send(res, 200, { ready: r.ready, backedUsd: r.backedUsd });
  }

  if (body.action === 'decide') {
    const p = signedPayload(body, 'Decide on a change', decode);
    const coin = await stakeCoin(String(p.mint || ''));
    if (p.wallet !== coin.dev) throw new HttpError(403, 'Only the dev decides on proposals.');
    const pid = String(p.id || ''), approve = p.approve === true;
    const { data } = await readJson(propsPath(coin.mint));
    const prop = ((data && data.proposals) || []).find(x => x.id === pid);
    if (!prop) throw new HttpError(404, 'That proposal doesn’t exist.');
    const st = statusOf(prop);
    if (approve && st !== 'ready') throw new HttpError(409, `Only a proposal backed by $${barOf(coin)} of the coin can go live.`);
    if (!approve && st !== 'open' && st !== 'ready') throw new HttpError(409, 'That proposal is already closed.');
    let sig = null;
    if (approve) {
      sig = await applyRename(S, coin, prop, a);
      coin.history = [...(coin.history || []), { t: Date.now(), name: prop.name, symbol: prop.symbol, uri: prop.uri, image: prop.image, by: 'stake', source: prop.source, reason: prop.reason, proposal: prop.id, sig }];
      Object.assign(coin, { name: prop.name, symbol: prop.symbol, uri: prop.uri, image: prop.image || coin.image });
      await saveCoin(coin, `Holders vamped it to $${prop.symbol}; the dev approved`);
    }
    await update(propsPath(coin.mint), d => {
      const list = (d && d.proposals) || [];
      const x = list.find(y => y.id === pid);
      if (!x) return undefined;
      Object.assign(x, { status: approve ? 'applied' : 'rejected', decidedAt: Date.now(), ...(sig ? { sig } : {}) });
      return { proposals: list };
    }, approve ? `Applied a proposal on $${coin.symbol}` : `Rejected a proposal on $${coin.symbol}`);
    return send(res, 200, { applied: approve, rejected: !approve, sig });
  }

  throw new HttpError(400, 'Unknown action.');
});

/* Re-count an open proposal's backing with what everyone holds right now and price it. At $250 it's ready for the dev. */
async function recount(S, coin, pid) {
  const { data } = await readJson(propsPath(coin.mint));
  const prop = ((data && data.proposals) || []).find(x => x.id === pid);
  if (!prop || statusOf(prop) !== 'open') return { ready: false, backedUsd: null, priceUsd: null, prop };
  const counted = {};
  let total = 0n;
  const entries = Object.entries(prop.backers || {});
  for (let i = 0; i < entries.length; i += 5) {
    await Promise.all(entries.slice(i, i + 5).map(async ([w, rec]) => {
      const now = await balanceOf(w, coin.mint).catch(() => 0n);
      const c = now < BigInt(rec) ? now : BigInt(rec);
      counted[w] = c.toString(); total += c;
    }));
  }
  const priceUsd = await price(S, coin);
  const backedUsd = backingUsd(total, priceUsd);
  const ready = backedUsd != null && backedUsd >= barOf(coin) && Date.now() <= prop.endsAt;
  const saved = await update(propsPath(coin.mint), d => {
    const list = (d && d.proposals) || [];
    const x = list.find(y => y.id === pid);
    if (!x) return undefined;
    x.counted = counted;
    if (ready && x.status === 'open') Object.assign(x, { status: 'ready', readyAt: Date.now(), readyUsd: backedUsd });
    return { proposals: list };
  }, ready ? `A proposal on $${coin.symbol} is ready for the dev` : `Counted backing on $${coin.symbol}`);
  return { ready, backedUsd, priceUsd, prop: ((saved && saved.proposals) || []).find(y => y.id === pid) };
}
