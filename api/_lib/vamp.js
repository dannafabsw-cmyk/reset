/* Vamps. Every change to a coin copies a coin that lives on Meteora, and comes with a reason. reset stores its own copy
   of that coin's picture and info (so the copy can't change later), applies the new name, ticker and picture with the
   rename rights it keeps on every coin, and records the source CA and the reason on the coin's page as proof. */
import crypto from 'crypto';
import { HttpError } from './http.js';
import { isAddress } from './env.js';
import { LIMIT, readMetadata, renameIx, onMeteoraDex } from './core.js';
import { putFile, readJson, coinPath } from './store.js';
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

/* Copy a Meteora coin's name, ticker and picture for `coin`. */
export async function vampOf(S, source, coin) {
  if (!isAddress(source)) throw new HttpError(400, 'Paste the CA of the coin to vamp.');
  if (source === coin.mint) throw new HttpError(400, 'That’s this coin.');
  if (!(await isOnMeteora(S, source))) throw new HttpError(400, 'That coin isn’t on Meteora. Vamps have to come from a coin on Meteora.');
  const md = await readMetadata(S.L, S.conn(), source);
  if (!md) throw new HttpError(404, 'No coin info found at that CA.');
  const name = md.name.trim().slice(0, 32), symbol = md.symbol.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, LIMIT.symbol);
  if (!name || !symbol) throw new HttpError(400, 'That coin has no usable name or ticker to copy.');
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
