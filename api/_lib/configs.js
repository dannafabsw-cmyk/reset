/* The launch configs: one per starting market cap (in whole SOL, see core.js startMcapSolFor), made by reset itself
   and shared by every coin that launches at that start. A config holds the 1% fee and its split, the block0 tax and
   the curve; a pool takes all of them from its config when it's created, and the block0 tax counts from each pool's
   own launch, so sharing one is the same as making one per coin.
   reset makes a config the first time a start is needed (its wallet pays the rent, about 0.01 SOL, once per start)
   and keeps the list in reg/configs.json. That way the wallet launching a coin signs one transaction, not two. */
import { readJson, update } from './store.js';
import { buildConfig } from './core.js';

export const CONFIGS = 'reg/configs.json';
const known = new Map();                                    // start → config address, checked on-chain (per server)
const making = new Map();                                   // start → the config being made right now

export async function sharedConfig(S, startMcapSol) {
  const key = String(startMcapSol);
  if (known.has(key)) return known.get(key);
  if (making.has(key)) return making.get(key);
  const job = (async () => {
    const { data } = await readJson(CONFIGS);
    const have = data && data.byStart && data.byStart[key];
    if (have && await S.conn().getAccountInfo(new S.L.w3.PublicKey(have), 'confirmed')) { known.set(key, have); return have; }
    const a = S.authority(), kp = S.L.w3.Keypair.generate();
    const { tx, lastValidBlockHeight } = await buildConfig(S.L, { conn: S.conn(), client: S.client(), authority: a.publicKey, treasury: S.treasury(), config: kp.publicKey, startMcapSol });
    tx.sign(a, kp);
    await S.sendAndConfirm(tx, lastValidBlockHeight);
    const addr = kp.publicKey.toBase58();
    await update(CONFIGS, cur => ({ byStart: { ...((cur && cur.byStart) || {}), [key]: addr } }), `Launch config for a ${key} SOL start`);
    known.set(key, addr);
    return addr;
  })().finally(() => making.delete(key));
  making.set(key, job);
  return job;
}
