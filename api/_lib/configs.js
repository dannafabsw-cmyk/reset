/* The launch configs: one per pairing token, start and graduation market cap (in whole units of the pairing token,
   see core.js startMcapSolFor and endMcapSolFor), made by reset itself and shared by every coin launched with them. A config holds the 1% fee and its split, the block0 tax and
   the curve; a pool takes all of them from its config when it's created, and the block0 tax counts from each pool's
   own launch, so sharing one is the same as making one per coin.
   reset makes a config the first time a pair is needed (its wallet pays the rent, about 0.01 SOL, once per pair)
   and keeps the list in reg/configs.json. That way the wallet launching a coin signs one transaction, not two. */
import { readJson, update } from './store.js';
import { buildConfig, WSOL } from './core.js';
import { priorityFee } from './fees.js';

export const CONFIGS = 'reg/configs.json';
const known = new Map();                                    // "start-end" → config address, checked on-chain (per server)
const making = new Map();                                   // "start-end" → the config being made right now
/* What a new config cost reset (its rent and the fee), until a launch on it has paid that back (configs.json
   "owed", by config address). Configs made before this existed owe nothing. A config this server just made is also
   kept here for a few minutes, so the launch right after it (the one that needed it) pays even before the list is read again. */
const justMade = new Map();                                 // config address → { lamports, at }
const JUST_MADE_MS = 3 * 60_000;

export async function sharedConfig(S, startMcapSol, endMcapSol, quote = null) {
  // SOL configs keep their old keys ("85-411"); any other pairing token's start with its mint
  const key = quote && quote.mint && quote.mint !== WSOL ? `${quote.mint}:${startMcapSol}-${endMcapSol}` : `${startMcapSol}-${endMcapSol}`;
  // a config names reset's wallet as the fee claimer and RESET_TREASURY: after either changes, new ones are made
  const a = S.authority(), t = S.treasury();
  const owner = `${a.publicKey.toBase58()}>${t ? t.toBase58() : ''}`, mem = `${owner}|${key}`;
  const mine = d => (d && d.byStart && (!d.owner || d.owner === owner) ? d.byStart : {});
  if (known.has(mem)) return known.get(mem);
  if (making.has(mem)) return making.get(mem);
  const job = (async () => {
    const { data } = await readJson(CONFIGS);
    const have = mine(data)[key];
    if (have && await S.conn().getAccountInfo(new S.L.w3.PublicKey(have), 'confirmed')) { known.set(mem, have); return have; }
    const kp = S.L.w3.Keypair.generate();
    const microLamports = await priorityFee();               // what the network is paying now, so a launch waiting on this isn't stuck in line
    const { tx, lastValidBlockHeight } = await buildConfig(S.L, { conn: S.conn(), client: S.client(), authority: a.publicKey, treasury: S.treasury(), config: kp.publicKey, startMcapSol, endMcapSol, microLamports, ...(quote && quote.mint !== WSOL ? { quoteMint: quote.mint, quoteDecimals: quote.decimals } : {}) });
    tx.sign(a, kp);
    await S.sendAndConfirm(tx, lastValidBlockHeight);
    const addr = kp.publicKey.toBase58();
    // its rent (what the account now holds) and the fee (2 signatures, and the priority fee on its 100k compute units)
    const rent = await S.conn().getBalance(kp.publicKey, 'confirmed').catch(() => 0);
    const owe = rent > 0 ? rent + 10_000 + Math.ceil(microLamports * 100_000 / 1e6) : 0;
    if (owe) justMade.set(addr, { lamports: owe, at: Date.now() });
    await update(CONFIGS, cur => ({ ...(cur || {}), owner, byStart: { ...mine(cur), [key]: addr }, ...(owe ? { owed: { ...((cur && cur.owed) || {}), [addr]: String(owe) } } : {}) }), `Launch config: ${startMcapSol} ${quote && quote.symbol || 'SOL'} start, graduates at ${endMcapSol}`);
    known.set(mem, addr);
    return addr;
  })().finally(() => making.delete(mem));
  making.set(mem, job);
  return job;
}

/* what a launch on this config pays back for it: what's still owed, read with the list (data, read in parallel with
   making the config) or from this server's own memory of a config it just made */
export async function owedFor(addr, data) {
  const j = justMade.get(addr);
  if (j && Date.now() - j.at < JUST_MADE_MS) return j.lamports;
  const d = data === undefined ? (await readJson(CONFIGS)).data : data;
  const v = Number((d && d.owed && d.owed[addr]) || 0);
  return Number.isSafeInteger(v) && v > 0 && v < 50_000_000 ? v : 0;   // never more than 0.05 SOL, whatever the file says
}
export const readConfigs = async () => (await readJson(CONFIGS)).data;
/* at co-sign: this launch has taken the payback, so this server doesn't ask the next one for it too */
export const tookPayback = addr => { justMade.delete(addr); };
/* once a launch that paid it back has landed */
export async function paidBack(addr) {
  justMade.delete(addr);
  await update(CONFIGS, cur => {
    if (!cur || !cur.owed || !cur.owed[addr]) return undefined;            // nothing to change
    const owed = { ...cur.owed }; delete owed[addr];
    return { ...cur, owed };
  }, `Launch config ${addr.slice(0, 4)}… paid back`);
}
