/* The holder payout math. Amounts are BigInt: lamports for SOL, raw units for coins. Nothing here touches the chain,
   so every rule is tested on its own (tests/bot.test.mjs).

   A round, once an hour, for one coin:
   1. Weights. The bot reads every wallet's balance every 10 minutes. A wallet counts at its lowest balance across the
      hour's readings. One that wasn't there at the first reading, or that went to zero at any of them, counts as 0. So
      buying just before a payout and selling right after earns nothing.
   2. Who's in. Wallets whose weight is worth at least $20, except the pool and other program accounts, the dev, and
      reset's own wallets (the snapshot leaves those out).
   3. Forfeits. A wallet that's out this round loses what it was still owed, and that goes back to the coin's holders.
   4. The split. New money from the pool, plus forfeits, plus anything left from earlier rounds, is shared pro rata by
      weight. Rounding leftovers stay in the pot for the next round.
   5. Payouts, in wrapped SOL (wSOL), so they show in the wallet as their own token. A wallet is paid once it's owed
      at least $3 of SOL; smaller amounts wait for a later round. A wallet with no wSOL account gets one opened by the
      same transaction; the account's deposit comes out of that payment and goes back to the holder whenever they
      unwrap. The wallets in a transaction split its network fee, exactly. */

export const PAYOUT = {
  minUsd: 20,                   // the least a wallet must hold, in dollars, all hour
  minPayoutUsd: 3,              // the least a wallet is paid at once, in dollars of SOL
  slots: 18,                    // room in one transaction: a payment takes 1 slot, one that also opens a wSOL account 2
  baseFee: 5_000n,              // Solana's fee for the one signature
  microLamports: 50_000,        // priority fee per compute unit
  cu: { base: 2_000, wrap: 4_000, transfer: 6_000, open: 32_000 },   // compute units: fixed, wrapping, per payment, per account opened
};

const big = v => (typeof v === 'bigint' ? v : BigInt(v || 0));

/* Fold one reading (Map wallet → raw balance) into the hour so far (Map wallet → lowest balance, or null at the
   start of an hour). */
export function foldReading(hour, reading) {
  if (!hour) return new Map([...reading].filter(([, v]) => v > 0n));
  const out = new Map();
  for (const [w, low] of hour) {
    const now = reading.get(w) || 0n;
    if (now > 0n) out.set(w, now < low ? now : low);    // a wallet that hit zero drops out for the rest of the hour
  }
  return out;
}

/* The least a wallet must hold, in raw units, to be worth `usd` at `priceUsd` per whole coin (6 decimals). */
export function minTokensFor(usd, priceUsd, decimals = 6) {
  if (!(priceUsd > 0)) return null;
  return BigInt(Math.ceil((usd / priceUsd) * 10 ** decimals));
}

/* Share the round's money. owed: Map wallet → lamports still owed from earlier rounds. Returns the new owed map, the
   pot left over, and what happened. */
export function allocate({ owed, pot = 0n, newMoney = 0n, weights, minTokens }) {
  const next = new Map(owed);
  const inRound = [...weights].filter(([, w]) => w > 0n && w >= minTokens);
  const ins = new Set(inRound.map(([w]) => w));
  let forfeited = 0n;
  for (const [w, v] of next) if (!ins.has(w)) { forfeited += v; next.delete(w); }
  const money = big(pot) + big(newMoney) + forfeited;
  if (!inRound.length || money <= 0n) return { owed: next, pot: money, forfeited, shared: 0n, holders: 0 };
  const total = inRound.reduce((a, [, w]) => a + w, 0n);
  let shared = 0n;
  for (const [w, weight] of inRound) {
    const s = (money * weight) / total;
    if (s > 0n) { next.set(w, (next.get(w) || 0n) + s); shared += s; }
  }
  return { owed: next, pot: money - shared, forfeited, shared, holders: inRound.length };
}

/* SOL's dollar price → lamports. null when there's no price (the round then waits). */
export function lamportsFor(usd, solUsd) {
  if (!(solUsd > 0)) return null;
  return BigInt(Math.ceil((usd / solUsd) * 1e9));
}

/* Who gets paid now: owed at least `min` lamports. A wallet without a wSOL account (not in `hasAccount`) needs one
   opened, so it's only paid once what it's owed also covers that deposit with room to spare. Biggest first.
   Returns [wallet, owed, opens]. */
export function payable(owed, { min, hasAccount, deposit = 0n }) {
  const list = [];
  for (const [w, v] of owed) {
    if (v < min) continue;
    const opens = !hasAccount.has(w);
    if (opens && v <= deposit * 2n) continue;
    list.push([w, v, opens]);
  }
  return list.sort((a, b) => (a[1] === b[1] ? (a[0] < b[0] ? -1 : 1) : a[1] > b[1] ? -1 : 1));
}

/* A payout transaction's compute budget and its exact network fee */
export function txCost(payments, opens, p = PAYOUT) {
  const cu = p.cu.base + p.cu.wrap + payments * p.cu.transfer + opens * p.cu.open;
  return { cu, fee: p.baseFee + BigInt(Math.ceil((cu * p.microLamports) / 1e6)) };
}

/* Split payees into transactions, filling each up to its slots. Each wallet pays an equal part of its transaction's
   fee (rounded up, so the fee is always covered); a wallet that gets a wSOL account opened also pays its deposit.
   Every batch says what leaves each wallet's owed balance (gross), what it's sent in wSOL (net), and how much SOL
   the transaction wraps (the sum of the nets). */
export function makeBatches(list, { deposit = 0n } = {}, p = PAYOUT) {
  const out = [];
  let part = [], used = 0;
  const close = () => {
    if (!part.length) return;
    const opens = part.filter(x => x[2]).length, n = BigInt(part.length);
    const { cu, fee } = txCost(part.length, opens, p), each = (fee + n - 1n) / n;
    const items = part.map(([w, gross, open]) => ({ w, gross, open: !!open, deposit: open ? deposit : 0n, net: gross - each - (open ? deposit : 0n) }));
    out.push({ items, gross: part.reduce((a, [, g]) => a + g, 0n), fee: each * n, deposits: deposit * BigInt(opens), wrap: items.reduce((a, i) => a + i.net, 0n), cu });
    part = []; used = 0;
  };
  for (const x of list) {
    const need = x[2] ? 2 : 1;
    if (used + need > p.slots) close();
    part.push(x); used += need;
  }
  close();
  return out;
}

/* Every lamport claimed for a coin's holders is somewhere: paid, spent on fees, owed, in the pot, claimed but not
   shared yet (newMoney), or in flight. */
export function balanced(c) {
  const owed = [...c.owed.values()].reduce((a, v) => a + v, 0n);
  const flying = (c.inflight || []).reduce((a, b) => a + big(b.gross), 0n);
  return big(c.claimed) === big(c.paid) + big(c.fees) + owed + big(c.pot) + big(c.newMoney) + flying;
}
