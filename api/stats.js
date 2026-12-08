/* GET /api/stats                  the launchpad's numbers for the Stats page (api/_lib/stats.js says where each comes from).
   GET /api/stats?part=buybacks    every $RESET buyback the owner has logged, with its transactions (api/_lib/buyback.js)
   Worked out at most every 3 minutes per server and kept at Vercel's edge for 2, so the page costs Solana a read of
   each pool once in a while, not on every visit. Vercel's daily cron calls it too, so every day gets its snapshot. */
import { route, send, HttpError, query } from './_lib/http.js';
import { solana, isAddress } from './_lib/env.js';
import { readJson, update, INDEX, PAYOUTS, CLAIMS } from './_lib/store.js';
import { settings } from './_lib/settings.js';
import { solUsd, getJson } from './_lib/price.js';
import { coinCard } from './_lib/card.js';
import { STATS, tally, snapshot, daily, lastDays, volume24 } from './_lib/stats.js';
import { BUYBACKS, buybackView } from './_lib/buyback.js';

const KEEP_MS = 3 * 60_000;
const START_SUPPLY = 1_000_000_000;                         // every coin starts with a billion (reset's and pump.fun's)
let kept = { at: 0, v: null, loading: null };

async function pools(coins) {
  const S = await solana();
  const rows = [];
  const list = coins.filter(c => c.pool);
  for (let i = 0; i < list.length; i += 8) {
    rows.push(...await Promise.all(list.slice(i, i + 8).map(async c => {
      try {
        const r = await S.client().state.getPool(new S.L.w3.PublicKey(c.pool));
        const ps = r && (r.poolState || r);
        if (!ps) return null;
        const m = ps.metrics || {};
        return { mint: c.mint, trading: m.totalTradingQuoteFee ? m.totalTradingQuoteFee.toString() : '0', protocol: m.totalProtocolQuoteFee ? m.totalProtocolQuoteFee.toString() : '0',
          block0: String(c.block0PartnerLamports || 0), migrated: !!(ps.isMigrated && Number(ps.isMigrated)) };
      } catch { return null; }
    })));
  }
  return { rows: rows.filter(Boolean), unread: rows.filter(x => !x).length };
}

async function vol(mints) {
  let usd = 0;
  for (let i = 0; i < mints.length; i += 30) {
    const part = mints.slice(i, i + 30);
    usd += volume24(await getJson(`https://api.dexscreener.com/latest/dex/tokens/${part.join(',')}`), part);
  }
  return usd;
}

/* $RESET: how much of its billion has been burned, from the buybacks the owner logged (each read from Solana) */
async function house(mint) {
  if (!isAddress(mint)) return null;
  const [bb, card] = await Promise.all([readJson(BUYBACKS).then(r => buybackView(r.data)).catch(() => buybackView(null)), coinCard(mint).catch(() => null)]);
  const burned = Math.min(START_SUPPLY, bb.burned);
  return { mint, symbol: card && card.symbol || 'RESET', supply: START_SUPPLY, left: START_SUPPLY - burned, burned, burnedPct: burned / START_SUPPLY * 100, buybacks: bb.list.length };
}

async function work() {
  const [{ data: idx }, set, payouts, claims, stats, sol] = await Promise.all([
    readJson(INDEX), settings(), readJson(PAYOUTS).catch(() => ({ data: null })), readJson(CLAIMS).catch(() => ({ data: null })),
    readJson(STATS).catch(() => ({ data: null })), solUsd().catch(() => null)]);
  const coins = (idx && idx.coins) || [];
  const [{ rows: all, unread }, vol24Usd, h] = await Promise.all([pools(coins), vol(coins.map(c => c.mint)).catch(() => null), house(set.houseMint)]);
  // $RESET keeps all of its fees (no holders' or devs' split), so it's the owner's revenue, not part of the split
  const own = all.find(r => r.mint === set.houseMint) || null;
  const rows = all.filter(r => r !== own);
  const t = tally(rows);
  const allT = tally(all);
  const now = Date.now();

  // today's snapshot of the lifetime total (only when every pool was read, so a missed read never looks like a drop)
  let rec = stats.data;
  if (!unread) {
    const next = snapshot(rec, allT.total, now);
    if (next) { rec = next; await update(STATS, cur => snapshot(cur, allT.total, now), 'Stats: daily snapshot').catch(e => console.error('stats snapshot', e)); }
  }

  const rep = payouts.data || {};
  const pc = Object.values(rep.coins || {});
  const paid = pc.reduce((a, c) => a + BigInt(c.paid || 0), 0n);
  const waiting = pc.reduce((a, c) => a + BigInt(c.owed || 0) + BigInt(c.pot || 0), 0n);
  const claimed = Object.values((claims.data && claims.data.coins) || {}).reduce((a, c) => a + BigInt(c.yours || 0), 0n);
  return {
    at: now, solUsd: sol,
    coins: { launched: coins.length, graduated: allT.graduated, bonding: all.length - allT.graduated, unread },
    // lifetime revenue: every trading fee $RESET's pool has taken, less Meteora's part; null while $RESET isn't a coin launched here
    revenue: own ? String(BigInt(own.trading)) : null,
    fees: { total: allT.total, holders: t.holders, dev: t.dev, burn: t.burn, meteora: allT.meteora, block0: t.block0, last30: lastDays(rec, allT.total, 30, now) },
    holders: { paid: paid.toString(), waiting: waiting.toString(), on: rep.mode === 'on' },
    buyback: { claimed: claimed.toString(), house: h },
    vol24Usd,
    days: daily(rec),
    since: rec && rec.days ? Object.keys(rec.days).sort()[0] || null : null,
  };
}

export default route(async (req, res) => {
  if (req.method !== 'GET') throw new HttpError(405, 'Use GET.');
  if (query(req, 'part') === 'buybacks') {
    const [{ data }, set] = await Promise.all([readJson(BUYBACKS), settings()]);
    const v = buybackView(data);
    return send(res, 200, { ...v, total: START_SUPPLY, mint: set.houseMint || null }, 'public, s-maxage=30, stale-while-revalidate=300');
  }
  if (!kept.v || Date.now() - kept.at > KEEP_MS) {
    kept.loading ||= work().then(v => { kept = { at: Date.now(), v, loading: null }; }, e => { kept.loading = null; throw e; });
    await kept.loading;
  }
  send(res, 200, kept.v, 'public, s-maxage=120, stale-while-revalidate=600');
});
