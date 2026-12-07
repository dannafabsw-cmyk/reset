/* The bot's records, one file per coin on the Railway volume (DATA_DIR). Every write goes to a temporary file first
   and is then renamed over the old one, so a crash or restart mid-write never leaves a half-written record. */
import fs from 'fs/promises';
import path from 'path';

const S = v => (v == null ? '0' : v.toString());
const B = v => BigInt(v || 0);
const toObj = m => Object.fromEntries([...m].map(([k, v]) => [k, S(v)]));
const toMap = o => new Map(Object.entries(o || {}).map(([k, v]) => [k, B(v)]));

export function freshCoin(meta) {
  return {
    mint: meta.mint, symbol: meta.symbol || '', pool: meta.pool, dev: meta.dev || '',
    hour: null,                       // { start, last, readings, low: Map wallet → lowest balance }
    owed: new Map(), pot: 0n,         // lamports owed to wallets, and lamports waiting to be shared
    claimed: 0n, paid: 0n, fees: 0n,  // claimed from the pool for holders, paid to holders (wSOL plus any account deposit), network fees
    ledgerPending: [],                // claims ({ sig, amount }) not yet written to the shared record on GitHub (retried every tick)
    inflight: [],                     // payout transactions sent (or about to be) and not yet settled
    rounds: [], preview: null, lastTrading: '', lastActiveAt: 0, error: '',
  };
}

export function serialize(c) {
  return JSON.stringify({
    ...c,
    hour: c.hour && { start: c.hour.start, last: c.hour.last, readings: c.hour.readings, low: toObj(c.hour.low) },
    owed: toObj(c.owed), pot: S(c.pot), claimed: S(c.claimed), paid: S(c.paid), fees: S(c.fees),
    inflight: c.inflight.map(b => ({ ...b, gross: S(b.gross), fee: S(b.fee), deposits: S(b.deposits), wrap: S(b.wrap),
      items: b.items.map(i => ({ w: i.w, gross: S(i.gross), net: S(i.net), open: !!i.open, deposit: S(i.deposit) })) })),
  });
}

export function deserialize(text) {
  const o = JSON.parse(text);
  return {
    ...freshCoin(o), ...o,
    hour: o.hour && { start: o.hour.start, last: o.hour.last || o.hour.start, readings: o.hour.readings, low: toMap(o.hour.low) },
    owed: toMap(o.owed), pot: B(o.pot), claimed: B(o.claimed), paid: B(o.paid), fees: B(o.fees),
    ledgerPending: o.ledgerPending || [],
    inflight: (o.inflight || []).map(b => ({ ...b, gross: B(b.gross), fee: B(b.fee), deposits: B(b.deposits), wrap: B(b.wrap),
      items: b.items.map(i => ({ w: i.w, gross: B(i.gross), net: B(i.net), open: !!i.open, deposit: B(i.deposit) })) })),
  };
}

/* A folder of coin records, loaded once at start and written through on every save. */
export async function openStore(dir) {
  const coinsDir = path.join(dir, 'coins');
  await fs.mkdir(coinsDir, { recursive: true });
  const coins = new Map();
  for (const f of await fs.readdir(coinsDir)) {
    if (!f.endsWith('.json')) continue;
    const c = deserialize(await fs.readFile(path.join(coinsDir, f), 'utf8'));
    coins.set(c.mint, c);
  }
  return {
    all: () => [...coins.values()],
    get: mint => coins.get(mint),
    add: meta => { const c = freshCoin(meta); coins.set(c.mint, c); return c; },
    async save(c) {
      const file = path.join(coinsDir, `${c.mint}.json`), tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, serialize(c));
      await fs.rename(tmp, file);
    },
  };
}
