/* A coin's price history, for our own chart on its page (no DexScreener chart anywhere).
   The numbers: GeckoTerminal's free API, which gives price candles for any Solana pool it follows, Meteora's
   bonding curves included. Which pool: the coin's deepest Solana pool by DexScreener's API (its data only, never its
   chart), or, for a coin too new to be listed there, the Meteora curve reset launched it on.
   GeckoTerminal's free API allows only a few calls a minute, shared by everyone on the same server address, so every
   answer is kept here for 2 minutes (and by Vercel's edge, see api/chart.js), and when GeckoTerminal says no, the last
   answer we had is served instead, for up to an hour. */
import { getJson } from './price.js';

/* a JSON answer and its status (GeckoTerminal says 404 for a pool it doesn't follow yet, 429 when it's busy) */
async function getWithStatus(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } });
    return { status: r.status, json: r.ok ? await r.json().catch(() => null) : null };
  } catch { return { status: 0, json: null }; }
  finally { clearTimeout(t); }
}

const GT = 'https://api.geckoterminal.com/api/v2';

/* the chart's ranges, as GeckoTerminal candles: minute candles come in 1, 5 or 15; hour candles in 1, 4 or 12 */
export const FRAMES = {
  '1h': { timeframe: 'minute', aggregate: 1, limit: 60 },
  '6h': { timeframe: 'minute', aggregate: 5, limit: 72 },
  '24h': { timeframe: 'minute', aggregate: 15, limit: 96 },
  '7d': { timeframe: 'hour', aggregate: 1, limit: 168 },
};

/* DexScreener's token answer → the address of the deepest Solana pool that trades this coin */
export function bestPool(j, mint) {
  const ps = ((j && j.pairs) || []).filter(p => p && p.chainId === 'solana' && typeof p.pairAddress === 'string'
    && ((p.baseToken && p.baseToken.address === mint) || (p.quoteToken && p.quoteToken.address === mint)));
  ps.sort((a, b) => ((b.liquidity && b.liquidity.usd) || 0) - ((a.liquidity && a.liquidity.usd) || 0));
  return ps.length ? ps[0].pairAddress : null;
}

/* the candles for one coin in one pool, priced in dollars per coin (token=<mint> picks the coin's side of the pool) */
export const ohlcvUrl = (pool, mint, f) =>
  `${GT}/networks/solana/pools/${pool}/ohlcv/${f.timeframe}?aggregate=${f.aggregate}&limit=${f.limit}&currency=usd&token=${mint}`;

/* GeckoTerminal's answer → [[unix seconds, closing price in $], …], oldest first, real prices only */
export function toPoints(j) {
  const list = j && j.data && j.data.attributes && j.data.attributes.ohlcv_list;
  if (!Array.isArray(list)) return null;
  return list
    .map(r => (Array.isArray(r) ? [Number(r[0]), Number(r[4])] : [NaN, NaN]))
    .filter(([t, v]) => Number.isFinite(t) && t > 0 && Number.isFinite(v) && v > 0)
    .sort((a, b) => a[0] - b[0]);
}

/* A young coin has only a few candles in a range (a 20-minute-old coin has two 15-minute candles in "24h"), so its line
   would be a straight stroke. Then the same stretch is asked for again in finer candles: the coarsest size that still
   gives about 24 points, or 1-minute candles. */
const SIZES = [{ timeframe: 'minute', aggregate: 1, s: 60 }, { timeframe: 'minute', aggregate: 5, s: 300 }, { timeframe: 'minute', aggregate: 15, s: 900 }, { timeframe: 'hour', aggregate: 1, s: 3600 }];
const stepOf = f => (f.timeframe === 'hour' ? 3600 : f.timeframe === 'day' ? 86400 : 60) * f.aggregate;
export function finerFrame(f, ageS) {
  const finer = SIZES.filter(x => x.s < stepOf(f));
  if (!finer.length) return null;
  const pick = finer.filter(x => ageS / x.s >= 24).pop() || finer[0];
  return { timeframe: pick.timeframe, aggregate: pick.aggregate, limit: Math.min(1000, Math.ceil(ageS / pick.s) + 2) };
}

const pools = new Map();                                    // mint → { at, v }
const series = new Map();                                   // mint:range → { at, v }
const POOL_MS = 10 * 60_000, MISS_MS = 60_000, KEEP_MS = 2 * 60_000, STALE_MS = 60 * 60_000, MAX = 2000;
const keep = (m, k, v) => { if (!m.has(k) && m.size >= MAX) m.delete(m.keys().next().value); m.set(k, v); };

async function poolOf(mint, launchedPool, get, now) {
  const c = pools.get(mint);
  if (c && now() - c.at < (c.v ? POOL_MS : MISS_MS)) return c.v;
  let v = null;
  try { v = bestPool(await get(`https://api.dexscreener.com/latest/dex/tokens/${mint}`), mint); } catch { /* try the curve */ }
  if (!v && launchedPool) {
    try { v = (typeof launchedPool === 'function' ? await launchedPool() : launchedPool) || null; } catch { v = null; }
  }
  keep(pools, mint, { at: now(), v });
  return v;
}

/* { points, pool, range, at } or { points: [], reason } — never throws. launchedPool: the curve's address, or a
   function that looks it up (only called when DexScreener doesn't list the coin). */
export async function chartOf(mint, range, { launchedPool = null, get = getJson, getCandles = getWithStatus, now = Date.now } = {}) {
  const f = FRAMES[range] || FRAMES['24h'];
  const key = `${mint}:${range}`;
  const c = series.get(key);
  if (c && now() - c.at < KEEP_MS) return c.v;
  const pool = await poolOf(mint, launchedPool, get, now);
  if (!pool) return { points: [], range, reason: 'No trades yet.' };
  let got = null;
  try { got = await getCandles(ohlcvUrl(pool, mint, f)); } catch { /* counts as busy */ }
  const { status = 0, json = null } = got || {};
  let points = toPoints(json);
  if (points && points.length && points.length < 12) {
    const fine = finerFrame(f, now() / 1000 - points[0][0] + stepOf(f));
    if (fine) {
      let more = null;
      try { more = toPoints(((await getCandles(ohlcvUrl(pool, mint, fine))) || {}).json); } catch { /* keep the coarse ones */ }
      if (more && more.length > points.length) points = more;
    }
  }
  if (!points) {
    if (status === 404) return { points: [], range, pool, reason: 'No trades yet.' };        // a pool nobody follows yet
    if (c && now() - c.at < STALE_MS) return c.v;           // busy or down: the last answer, if it's recent enough
    return { points: [], range, pool, reason: 'The chart’s data source is busy. Try again in a minute.' };
  }
  const v = points.length ? { points, range, pool, at: now() } : { points: [], range, pool, reason: 'No trades yet.' };
  keep(series, key, { at: now(), v });
  return v;
}
