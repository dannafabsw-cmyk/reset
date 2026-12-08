/* GET /api/token
     ?m=<mint>        a coin's name, ticker, picture, description and links, for the page of a coin reset didn't launch
                      (reset's own launches come from /api/coins). Read from Solana and DexScreener (api/_lib/token.js).
     ?q=<text>        pairing tokens to launch against: Jupiter's token search (by name, ticker or address).
     ?list=stocks     tokenized stocks (xStocks), for the launch page's picker, each checked for pairing.
     ?pair=<mint>     can a coin pair with this token? Its details, dollar price, the curve in it (start, graduation and
                      what fills it, the same dollar amounts as a SOL coin's) and the biggest dev buy, or why it can't.
   All public, no keys. Answers are kept at Vercel's edge for a little while. */
import { route, send, query, HttpError } from './_lib/http.js';
import { isAddress, solana } from './_lib/env.js';
import { tokenInfo } from './_lib/token.js';
import { getJson, solUsd, tokenUsd } from './_lib/price.js';
import { readQuote, badgeChecker, curveIn, isSol, SOL_QUOTE } from './_lib/quote.js';
import { pumpGraduationSol } from './_lib/pump.js';
import { RULES, curveParams, maxDevBuyLamports, startMcapSolFor, endMcapSolFor } from './_lib/core.js';

const JUP = 'https://lite-api.jup.ag/tokens/v2/search?query=';
/* the stocks the picker opens with (Jupiter's search finds the rest); matched to verified xStocks by ticker */
export const STOCKS = ['SPYx', 'QQQx', 'TSLAx', 'NVDAx', 'AAPLx', 'MSTRx', 'COINx', 'HOODx', 'CRCLx', 'GOOGLx', 'METAx', 'AMZNx', 'MSFTx', 'PLTRx', 'AMDx', 'GLDx'];

/* a Jupiter search result → what the picker shows */
export function jupToken(t) {
  const tags = Array.isArray(t.tags) ? t.tags : [];
  return {
    mint: t.id, symbol: t.symbol || '', name: t.name || '', image: t.icon || null, decimals: Number(t.decimals),
    program: t.tokenProgram || null, usd: Number(t.usdPrice) > 0 ? Number(t.usdPrice) : null,
    verified: !!t.isVerified, stock: tags.includes('stocks') || tags.includes('xstocks') || tags.includes('equities'),
    liquidity: Number(t.liquidity) || 0,
  };
}

export async function search(q, get = getJson) {
  const j = await get(JUP + encodeURIComponent(q));
  if (!Array.isArray(j)) return [];
  return j.map(jupToken).filter(t => t.mint && Number.isFinite(t.decimals));
}

export async function stocks(get = getJson) {
  const found = await Promise.all(STOCKS.map(s => search(s, get).then(r => r.find(t => t.verified && t.stock && t.symbol.toLowerCase() === s.toLowerCase())).catch(() => null)));
  return found.filter(Boolean);
}

/* the curve in a pairing token, and the most a dev can buy in it */
const curveCache = new Map();
export async function pairCheck(mint, deps = {}) {
  const { S = await solana(), sol = await solUsd(), grad = await pumpGraduationSol(), price = tokenUsd, read = readQuote } = deps;
  const quote = mint === SOL_QUOTE.mint ? { ...SOL_QUOTE } : await read(mint, { badge: badgeChecker(S) });
  const startSol = startMcapSolFor(sol), endSol = endMcapSolFor(sol, grad);
  if (!startSol) throw Object.assign(new Error('Couldn’t get SOL’s price. Try again in a minute.'), { status: 503 });
  const cv = curveIn(quote, { startSol, endSol, solUsd: sol, quoteUsd: isSol(quote) ? sol : await price(quote.mint) });
  const key = `${quote.mint}:${cv.start}-${cv.end}`;
  if (!curveCache.has(key)) {
    const params = curveParams(S.L.d, RULES.feeBps, cv.start, cv.end, quote.decimals);
    const unit = 10 ** quote.decimals;
    const hi = Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(50 * sol / cv.usd * unit));
    curveCache.set(key, { fill: Number(params.migrationQuoteThreshold.toString()) / unit, maxDev: maxDevBuyLamports(S.L, S.client(), params, hi) / unit });
  }
  const c = curveCache.get(key);
  return { ok: true, quote, usd: cv.usd, start: cv.start, end: cv.end, fill: c.fill, maxDev: c.maxDev };
}

export default route(async (req, res) => {
  if (req.method !== 'GET') throw new HttpError(405, 'Use GET.');
  const q = query(req, 'q'), list = query(req, 'list'), pair = query(req, 'pair');
  if (list === 'stocks') return send(res, 200, { tokens: await stocks() }, 'public, s-maxage=900, stale-while-revalidate=86400');
  if (q != null) {
    const text = String(q).trim().slice(0, 64);
    if (!text) return send(res, 200, { tokens: [] });
    return send(res, 200, { tokens: (await search(text)).slice(0, 20) }, 'public, s-maxage=120');
  }
  if (pair != null) {
    if (!isAddress(pair)) throw new HttpError(400, 'That isn’t a token address.');
    try { return send(res, 200, await pairCheck(pair), 'public, s-maxage=60'); }
    catch (e) {
      if (e.status === 400) return send(res, 200, { ok: false, mint: pair, reason: e.message }, 'public, s-maxage=60');
      throw e;
    }
  }
  const m = query(req, 'm');
  if (!isAddress(m)) throw new HttpError(400, 'That isn’t a coin address.');
  const v = await tokenInfo(m);
  send(res, 200, v || { mint: m }, v && v.name ? 'public, s-maxage=600, stale-while-revalidate=86400' : 'public, s-maxage=30');
});
