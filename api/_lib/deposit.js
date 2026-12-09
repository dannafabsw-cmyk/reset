/* The deposit behind every proposal (3.5 SOL unless the admin panel sets another amount).
   Whoever proposes a change sends it to the proposals wallet (PROPOSALS_KEY, or reset's own wallet RESET_KEY when
   that isn't set), with a memo naming the proposal. Each proposal remembers the wallet it was paid to and the amount,
   so changing either later never touches deposits already held. The deposit always goes back to the wallet that
   paid it: when the dev approves, when the dev rejects, or when the dev doesn't decide in time. Only a wallet the
   server can sign for can send it back by itself, so its key has to be set (in Vercel).

   A refund is sent at most once. Its transaction is signed first, and its signature is saved on the proposal (a
   write that only one request can win) before it goes out. A later check reads that signature: landed → refunded;
   failed, or too old to ever land → it can be sent again.

   Every deposit is also listed in reg/deposits.json for the admin panel. The proposal's own record is the one that
   counts; the list is a copy kept beside it. */
import { rpc, b58encode } from './env.js';
import { update, propsPath } from './store.js';

export const DEPOSIT_LAMPORTS = 3_500_000_000n;           // 3.5 SOL: the default (the admin panel can set another)
export const depositLamports = set => {
  const v = Number(set && set.depositSol);
  return v >= 0.001 && v <= 1000 ? BigInt(Math.round(v * 1e9)) : DEPOSIT_LAMPORTS;
};
/* the wallet a deposit was paid to (older proposals don't say: reset's own) */
export const paidTo = (S, d) => (d && d.to) || (S.authority() ? S.authority().publicKey.toBase58() : null);
/* the keypair that can send it back: the proposals wallet or reset's own, whichever it was paid to; null if neither */
export function holderKey(S, d) {
  const to = paidTo(S, d);
  return [S.depositor && S.depositor(), S.authority()].find(k => k && k.publicKey.toBase58() === to) || null;
}
export const DEPOSITS = 'reg/deposits.json';
export const MEMO_PROGRAM = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export const payMemo = id => `reset proposal ${id}`;
export const refundMemo = id => `reset refund ${id}`;
const SEND_LOCK_MS = 3 * 60_000;                           // a refund marked as sending with no signature yet: free again after this

/* Does this transaction (getTransaction, json encoding) pay the deposit? From the proposer (who signed and paid its
   fee), at least `lamports` into reset's wallet, carrying the proposal's memo, and it didn't fail. '' when it does,
   otherwise why not. */
export function checkPayment(tx, { from, to, lamports, id }) {
  if (!tx || !tx.meta || !tx.transaction) return 'That transaction isn’t confirmed yet.';
  if (tx.meta.err) return 'That transaction failed on-chain.';
  const keys = (tx.transaction.message && tx.transaction.message.accountKeys || []).map(k => typeof k === 'string' ? k : k && k.pubkey);
  if (keys[0] !== from) return 'That transaction wasn’t sent from the wallet that proposed.';
  const i = keys.indexOf(to);
  if (i < 0) return 'That transaction didn’t pay reset’s wallet.';
  const got = BigInt(tx.meta.postBalances[i]) - BigInt(tx.meta.preBalances[i]);
  if (got < BigInt(lamports)) return `That transaction paid ${Number(got) / 1e9} SOL, not ${Number(lamports) / 1e9}.`;
  if (!(tx.meta.logMessages || []).some(l => l.includes(`"${payMemo(id)}"`))) return 'That transaction doesn’t carry this proposal’s memo.';
  return '';
}

/* the newest transaction of reset's wallet carrying this memo, from its last 200 */
export async function findMemo(address, memo) {
  const list = await rpc('getSignaturesForAddress', [address, { limit: 200, commitment: 'confirmed' }]);
  const hit = (list || []).find(x => !x.err && typeof x.memo === 'string' && x.memo.includes(memo));
  return hit ? hit.signature : null;
}

/* the deposit, checked on-chain: by the signature the page sent, or by looking for the proposal's memo */
export async function verifyDeposit(S, prop, sig) {
  const to = paidTo(S, prop.deposit);
  const want = { from: prop.by, to, lamports: prop.deposit.lamports, id: prop.id };
  const found = sig || await findMemo(to, payMemo(prop.id));
  if (!found) return { ok: false, why: 'No deposit for this proposal has arrived yet.' };
  const tx = await rpc('getTransaction', [found, { encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]);
  const why = checkPayment(tx, want);
  return why ? { ok: false, why } : { ok: true, sig: found };
}

/* keep the admin panel's list in step with one proposal's deposit (best effort: the proposal is the record) */
export async function mirror(coin, prop) {
  if (!prop || !prop.deposit) return;
  const d = prop.deposit;
  const row = { id: prop.id, mint: coin.mint, symbol: coin.symbol, vamp: prop.symbol, by: prop.by, lamports: String(d.lamports), state: d.state || 'unpaid',
    paySig: d.paySig || null, paidAt: d.paidAt || null, refundSig: d.refundSig || null, refundedAt: d.refundedAt || null, why: d.why || null, error: d.error || null, status: prop.status, endsAt: prop.endsAt || null };
  await update(DEPOSITS, cur => {
    const list = ((cur && cur.list) || []).filter(x => x.id !== prop.id);
    return { list: [row, ...list].slice(0, 500) };
  }, `Deposit ${row.state}: proposal ${prop.id} on $${coin.symbol}`).catch(e => console.error('deposit list', e));
}

/* write one proposal's deposit (fn gets the deposit and the proposal, returns the new deposit or undefined to leave it) */
async function setDeposit(coin, id, fn, message) {
  let out = null;
  await update(propsPath(coin.mint), data => {
    const list = (data && data.proposals) || [];
    const p = list.find(x => x.id === id);
    if (!p || !p.deposit) return undefined;
    const next = fn(p.deposit, p);
    if (next === undefined) return undefined;
    p.deposit = next;
    out = p;
    return { proposals: list };
  }, message);
  return out;
}

/* Where a refund that went out stands. Returns 'refunded', 'failed' (can be sent again) or 'pending'. */
async function sentState(S, d) {
  if (!d.refundSig) return Date.now() - (d.sendingAt || 0) > SEND_LOCK_MS ? 'failed' : 'pending';
  const st = (await S.conn().getSignatureStatuses([d.refundSig], { searchTransactionHistory: true })).value[0];
  if (st && st.err) return 'failed';
  if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return 'refunded';
  const h = await S.conn().getBlockHeight('confirmed');
  return d.lastValidBlockHeight && h > d.lastValidBlockHeight ? 'failed' : 'pending';
}

/* Send a proposal's deposit back to the wallet that paid it, once. `why`: approved, rejected, expired or admin.
   waitMs: how long to wait for it to land before answering (it's checked again later either way). resend: false
   only reads where an earlier one stands.
   Returns the deposit as it ends up, or null if there's nothing to send back. Never sends twice. */
export async function refund(S, coin, prop, why, { waitMs = 20_000, resend = true } = {}) {
  const id = prop.id;
  let d = prop.deposit;
  if (!d || !d.state || d.state === 'refunded' || d.state === 'unpaid') return d || null;

  // a refund that already went out: see how it went
  if (d.state === 'sending') {
    const s = await sentState(S, d);
    if (s === 'pending') return d;
    if (s === 'refunded') {
      const p = await setDeposit(coin, id, x => x.state === 'sending' && x.refundSig === d.refundSig ? { ...x, state: 'refunded', refundedAt: Date.now(), error: null } : undefined, `Refunded the deposit on proposal ${id}`);
      if (p) await mirror(coin, p);
      return (p && p.deposit) || d;
    }
    const p = await setDeposit(coin, id, x => x.state === 'sending' && x.refundSig === d.refundSig ? { ...x, state: 'failed', error: 'The refund didn’t land.' } : undefined, `Refund on proposal ${id} didn't land`);
    if (!p) return d;
    await mirror(coin, p);
    if (!resend) return p.deposit;                        // sent again on the next check, not in a loop here
    d = p.deposit;
  }
  if (d.state !== 'held' && d.state !== 'failed') return d;

  // a refund that may have gone out without being saved: look for its memo first
  const a = holderKey(S, d), { w3 } = S.L;
  if (!a) return { ...d, error: `The key for the wallet holding this deposit (${String(paidTo(S, d)).slice(0, 4)}…) isn’t set on the server, so it can’t be sent back yet. Set PROPOSALS_KEY (or RESET_KEY) to that wallet’s key in Vercel.` };
  if (d.state === 'failed') {
    const already = await findMemo(a.publicKey.toBase58(), refundMemo(id)).catch(() => null);
    if (already) {
      const p = await setDeposit(coin, id, x => x.state === 'failed' ? { ...x, state: 'refunded', refundSig: already, refundedAt: Date.now(), error: null } : undefined, `Refunded the deposit on proposal ${id}`);
      if (p) await mirror(coin, p);
      return (p && p.deposit) || d;
    }
  }

  // sign it, save the signature (only one request wins this), then send
  const c = S.conn();
  const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash('confirmed');
  const tx = new w3.Transaction({ feePayer: a.publicKey, recentBlockhash: blockhash }).add(
    w3.SystemProgram.transfer({ fromPubkey: a.publicKey, toPubkey: new w3.PublicKey(prop.by), lamports: BigInt(d.lamports) }),
    new w3.TransactionInstruction({ programId: new w3.PublicKey(MEMO_PROGRAM), keys: [], data: Buffer.from(refundMemo(id)) }));
  tx.sign(a);
  const sig = b58encode(tx.signature);
  const from = d.state;
  const p = await setDeposit(coin, id, x => x.state === from ? { ...x, state: 'sending', why: x.why || why, sendingAt: Date.now(), refundSig: sig, lastValidBlockHeight, error: null } : undefined, `Sending back the deposit on proposal ${id} (${why})`);
  if (!p) return d;                                        // someone else is sending it
  await mirror(coin, p);
  const raw = tx.serialize();
  try { await c.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 3 }); }
  catch (e) {
    const q = await setDeposit(coin, id, x => x.state === 'sending' && x.refundSig === sig ? { ...x, state: 'failed', error: String((e && e.message) || e).slice(0, 200) } : undefined, `Refund on proposal ${id} failed`);
    if (q) await mirror(coin, q);
    return (q && q.deposit) || p.deposit;
  }
  const end = Date.now() + waitMs;
  while (Date.now() < end) {
    await new Promise(r => setTimeout(r, 1500));
    const st = (await c.getSignatureStatuses([sig])).value[0];
    if (st && (st.err || st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) break;
    c.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
  }
  return refund(S, coin, p, why, { waitMs: 0, resend: false });   // reads where it landed and saves that
}
