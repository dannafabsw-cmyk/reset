/* A coin's ticker and picture, for the $RESET pill: Helius's getAsset when RPC_URL is a Helius link (it reads both
   kinds of token, including pump.fun's newer ones), else DexScreener. Remembered for 10 minutes, and never slow:
   after 4 seconds the page just gets no card and shows the ticker it has. */
import { rpc } from './env.js';
import { getJson } from './price.js';

const cache = new Map();
const KEEP = 10 * 60_000;
const within = (p, ms) => Promise.race([p, new Promise(r => setTimeout(() => r(null), ms))]);
const cleanSymbol = s => String(s || '').trim().replace(/^\$/, '').slice(0, 12);
const okUrl = u => typeof u === 'string' && /^https:\/\//.test(u) ? u : null;

/* Helius getAsset → { symbol, image } */
export function fromAsset(a) {
  const c = a && a.content;
  if (!c) return null;
  const symbol = cleanSymbol(c.metadata && c.metadata.symbol);
  const files = Array.isArray(c.files) ? c.files : [];
  const image = okUrl(c.links && c.links.image) || okUrl(files[0] && (files[0].cdn_uri || files[0].uri));
  return symbol || image ? { symbol, image } : null;
}

/* DexScreener's token answer → { symbol, image } */
export function fromDex(j, mint) {
  const p = ((j && j.pairs) || []).find(x => x.chainId === 'solana' && x.baseToken && x.baseToken.address === mint);
  if (!p) return null;
  return { symbol: cleanSymbol(p.baseToken.symbol), image: okUrl(p.info && p.info.imageUrl) };
}

export async function coinCard(mint) {
  if (!mint) return null;
  const c = cache.get(mint);
  if (c && Date.now() - c.at < KEEP) return c.v;
  const look = async () => {
    const a = await rpc('getAsset', { id: mint }).catch(() => null);
    const v = fromAsset(a);
    if (v && v.symbol && v.image) return v;
    const d = fromDex(await getJson(`https://api.dexscreener.com/latest/dex/tokens/${mint}`), mint);
    return v || d ? { symbol: (v && v.symbol) || (d && d.symbol) || '', image: (v && v.image) || (d && d.image) || null } : null;
  };
  const v = await within(look(), 4000);
  if (v) cache.set(mint, { at: Date.now(), v });
  return v;
}
