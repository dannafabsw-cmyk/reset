/* The launch configs: one per pairing token, start and graduation market cap (in whole units of the pairing token,
   see core.js startMcapSolFor and endMcapSolFor), made by reset itself and shared by every coin launched with them. A config holds the 1% fee and its split, the block0 tax and
   the curve; a pool takes all of them from its config when it's created, and the block0 tax counts from each pool's
   own launch, so sharing one is the same as making one per coin.
   reset makes a config the first time a pair is needed (its wallet pays the rent, about 0.01 SOL, once per pair)
   and keeps the list in reg/configs.json. That way the wallet launching a coin signs one transaction, not two. */
import { readJson, update } from './store.js';
import { buildConfig, WSOL } from './core.js';

export const CONFIGS = 'reg/configs.json';
const known = new Map();                                    // "start-end" → config address, checked on-chain (per server)
const making = new Map();                                   // "start-end" → the config being made right now

export async function sharedConfig(S, startMcapSol, endMcapSol, quote = null) {
  // SOL configs keep their old keys ("85-411"); any other pairing token's start with its mint
  const key = quote && quote.mint && quote.mint !== WSOL ? `${quote.mint}:${startMcapSol}-${endMcapSol}` : `${startMcapSol}-${endMcapSol}`;
  if (known.has(key)) return known.get(key);
  if (making.has(key)) return making.get(key);
  const job = (async () => {
    const { data } = await readJson(CONFIGS);
    const have = data && data.byStart && data.byStart[key];
    if (have && await S.conn().getAccountInfo(new S.L.w3.PublicKey(have), 'confirmed')) { known.set(key, have); return have; }
    const a = S.authority(), kp = S.L.w3.Keypair.generate();
    const { tx, lastValidBlockHeight } = await buildConfig(S.L, { conn: S.conn(), client: S.client(), authority: a.publicKey, treasury: S.treasury(), config: kp.publicKey, startMcapSol, endMcapSol, ...(quote && quote.mint !== WSOL ? { quoteMint: quote.mint, quoteDecimals: quote.decimals } : {}) });
    tx.sign(a, kp);
    await S.sendAndConfirm(tx, lastValidBlockHeight);
    const addr = kp.publicKey.toBase58();
    await update(CONFIGS, cur => ({ byStart: { ...((cur && cur.byStart) || {}), [key]: addr } }), `Launch config: ${startMcapSol} ${quote && quote.symbol || 'SOL'} start, graduates at ${endMcapSol}`);
    known.set(key, addr);
    return addr;
  })().finally(() => making.delete(key));
  making.set(key, job);
  return job;
}
