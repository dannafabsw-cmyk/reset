/* Vamps. Every change to a coin copies a coin that lives on Meteora, and comes with a reason. reset stores its own copy
   of that coin's picture and info (so the copy can't change later), applies the new name, ticker and picture with the
   rename rights it keeps on every coin, and records the source CA and the reason on the coin's page as proof. */
import crypto from 'crypto';
import { HttpError } from './http.js';
import { isAddress } from './env.js';
import { LIMIT, readMetadata, renameIx, onMeteoraDex } from './core.js';
import { putFile, readJson, coinPath, INDEX } from './store.js';
import { fetchJson, fetchImage } from './fetch.js';
import { getJson } from './price.js';

const bytes = s => Buffer.byteLength(String(s || ''), 'utf8');

/* On Meteora: launched on reset, or listed on a Meteora pool on DexScreener, or (for a coin too new for DexScreener)
   found on Meteora's bonding curve on-chain. That last check needs an RPC that allows program scans (RPC_URL).
   S is the Solana code from solana() in env.js. */
export async function isOnMeteora(S, mint) {
  const ours = await readJson(coinPath(mint)).catch(() => ({}));
  if (ours && ours.data) return true;
  if (onMeteoraDex(await getJson(`https://api.dexscreener.com/latest/dex/tokens/${mint}`), mint)) return true;
  const pool = await S.client().state.getPoolByBaseMint(new S.L.w3.PublicKey(mint)).catch(() => null);
  return !!pool;
}

/* ---------- fresh, and the original ----------
   Vamps are for riding something new. The coin copied has to have launched after the coin that's changing, and it
   has to be the original of its ticker: if another coin on Solana had that ticker first, that one is the original,
   and a copy of it can't be vamped. So a copycat of an older coin is refused, and so is the older coin itself.
   Ages come from DexScreener (when a coin's first pool was made). A coin too new for DexScreener counts as brand new.
   Coins launched on reset are left out of the ticker check: their names change, so their age says nothing about who
   had a ticker first. */
export const normTicker = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const sol = p => p && p.chainId === 'solana' && p.baseToken && Number(p.pairCreatedAt) > 0;

/* when a coin's first pool was made (ms), or null if DexScreener doesn't list it yet */
export function bornAt(j, mint) {
  const t = ((j && j.pairs) || []).filter(p => sol(p) && p.baseToken.address === mint).map(p => Number(p.pairCreatedAt));
  return t.length ? Math.min(...t) : null;
}
/* the earliest other coin with this ticker: { mint, at }, or null */
export function firstWithTicker(j, symbol, skip = new Set()) {
  const want = normTicker(symbol);
  let first = null;
  for (const p of (j && j.pairs) || []) {
    if (!sol(p) || normTicker(p.baseToken.symbol) !== want || skip.has(p.baseToken.address)) continue;
    const at = Number(p.pairCreatedAt);
    if (!first || at < first.at) first = { mint: p.baseToken.address, at };
  }
  return first;
}
/* why a vamp isn't allowed, or null. born: the source's age (null if brand new); since: when this coin launched;
   self: this coin's ticker */
export function staleReason({ symbol, born, since, first, self }) {
  if (born != null && since && born <= since) return `That coin launched before $${self}. Vamps have to copy a coin that’s newer than this one.`;
  if (first && (born == null || first.at < born)) return `$${normTicker(symbol)} was a ticker before that coin launched (the original is ${first.mint.slice(0, 4)}…${first.mint.slice(-4)}). Vamps have to copy the original, and only if it’s newer than this coin.`;
  return null;
}
async function checkFresh(source, symbol, coin) {
  const [own, found, index] = await Promise.all([
    getJson(`https://api.dexscreener.com/latest/dex/tokens/${source}`),
    getJson(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(normTicker(symbol))}`),
    readJson(INDEX).then(r => r.data).catch(() => null),
  ]);
  if (!own || !found) throw new HttpError(503, 'Couldn’t check how old that coin is right now. Try again in a minute.');
  const skip = new Set([source, coin.mint, ...(((index && index.coins) || []).map(c => c.mint))]);
  const why = staleReason({ symbol, born: bornAt(own, source), since: Number(coin.createdAt) || 0, first: firstWithTicker(found, symbol, skip), self: coin.symbol });
  if (why) throw new HttpError(400, why);
}

/* Copy a Meteora coin's name, ticker and picture for `coin`. */
export async function vampOf(S, source, coin) {
  if (!isAddress(source)) throw new HttpError(400, 'Paste the CA of the coin to vamp.');
  if (source === coin.mint) throw new HttpError(400, 'That’s this coin.');
  if (!(await isOnMeteora(S, source))) throw new HttpError(400, 'That coin isn’t on Meteora. Vamps have to come from a coin on Meteora.');
  const md = await readMetadata(S.L, S.conn(), source);
  if (!md) throw new HttpError(404, 'No coin info found at that CA.');
  const name = md.name.trim().slice(0, 32), symbol = md.symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, LIMIT.symbol);
  if (!name || !symbol) throw new HttpError(400, 'That coin has no usable name or ticker to copy.');
  await checkFresh(source, symbol, coin);
  const info = await fetchJson(md.uri);
  if (typeof info.image !== 'string') throw new HttpError(400, 'That coin has no picture to copy.');
  const img = await fetchImage(info.image);
  const fid = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const image = await putFile(`coins/${fid}.${img.ext}`, img.buf.toString('base64'), `Picture vamped for $${coin.symbol}`);
  const L2 = coin.links || {};
  const json = { name, symbol, description: typeof info.description === 'string' ? info.description.slice(0, 500) : '', image, ...(L2.x ? { twitter: L2.x } : {}), ...(L2.web ? { website: L2.web } : {}) };
  const uri = await putFile(`coins/${fid}.json`, Buffer.from(JSON.stringify(json, null, 2)).toString('base64'), `Info vamped for $${coin.symbol}`);
  if (bytes(uri) > LIMIT.uri) throw new HttpError(500, 'The info link came out too long. Use a shorter repo name.');
  return { name, symbol, uri, image, source };
}

/* Put the new name, ticker and info link on-chain with reset's rename rights. Returns the transaction. */
export async function applyRename(S, coin, id, a) {
  const { L, conn, sendAndConfirm } = S, { w3 } = L;
  const md = await readMetadata(L, conn(), coin.mint);
  if (!md) throw new HttpError(404, 'No coin info on-chain.');
  if (!md.updateAuthority.equals(a.publicKey)) throw new HttpError(409, 'reset doesn’t hold this coin’s rename rights.');
  const tx = new w3.Transaction().add(
    w3.ComputeBudgetProgram.setComputeUnitLimit({ units: 60_000 }), w3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 }),
    renameIx(L, { metadata: md.pda, authority: a.publicKey, current: md, name: id.name, symbol: id.symbol, uri: id.uri }));
  const { blockhash, lastValidBlockHeight } = await conn().getLatestBlockhash('confirmed');
  tx.feePayer = a.publicKey; tx.recentBlockhash = blockhash; tx.sign(a);
  return sendAndConfirm(tx, lastValidBlockHeight);
}
