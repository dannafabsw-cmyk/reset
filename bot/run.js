/* The holder payout bot. tick() runs every 10 minutes:
   1. Settle anything in flight from earlier ticks (a payout batch or a claim): landed, failed, or, once it can no
      longer land, put back. Nothing is ever sent twice: a batch is only retried after Solana has said it isn't there
      and its blockhash has expired, so the original can never land later.
   2. If payouts are on (or in test), read the holders of every coin that traded in the last 48 hours or still has
      money waiting, and fold the reading into the hour (see math.js).
   3. Once a coin's hour is up, run its round: in test, only work out what would be paid; when on, claim the holders'
      part from the pool to the payout wallet, share it out, and send it in wrapped SOL to every wallet owed $3 or
      more, up to 18 wallets per transaction (fewer when wSOL accounts have to be opened).
   Every money move is written to the coin's record before it's sent (state.js), and the payout wallet's balance is
   checked against what the records say it holds before anything is paid out of it. */
import { PAYOUT, foldReading, minTokensFor, lamportsFor, allocate, payable, makeBatches } from './math.js';
import { readHolders, walletsOnly, complete, TOKEN_PROGRAM } from './holders.js';
import { ownerShare, buildPartnerClaim, ataOf, WSOL } from '../api/_lib/core.js';
import { notRecorded } from './ledger.js';
import { b58encode } from '../api/_lib/env.js';

export const TIMING = { tickMs: 10 * 60_000, roundMs: 60 * 60_000, slackMs: 90_000, activeMs: 48 * 3600_000, minReadings: 3, confirmTries: 20, confirmEveryMs: 3_000, expiryMargin: 30 };
export const CLAIM_MIN = 1_000_000n;            // claim holders' money from a pool once 0.001 SOL or more is waiting
const KEEP_ROUNDS = 48, PRIORITY = 100_000;      // micro-lamports per compute unit, for claims
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', TX_MAX = 1232;

const str = v => (v == null ? '0' : v.toString());
const sum = (xs, f) => xs.reduce((a, x) => a + f(x), 0n);

export function makeBot(d) {
  const { S, rpc, reset, payer, settings, readIndex, block0Of, ledger, publish, store, coinUsd, solUsd, treasury = '' } = d;
  const now = d.now || Date.now, log = d.log || console.log, sleep = d.sleep || (ms => new Promise(r => setTimeout(r, ms)));
  const { w3 } = S.L;
  const conn = S.conn(), client = S.client();
  const payerAddr = payer.publicKey.toBase58(), resetAddr = reset.publicKey.toBase58();
  const status = { at: 0, mode: 'off', wallet: payerAddr, walletLamports: null, books: '0', error: '', lastPublish: 0, lastRoundAt: 0 };
  const isWallet = w => { try { return w3.PublicKey.isOnCurve(new w3.PublicKey(w).toBytes()); } catch { return false; } };

  async function poolOf(meta) {
    const r = await client.state.getPool(new w3.PublicKey(meta.pool));
    const ps = r && (r.poolState || r);
    if (!ps) throw new Error('The pool wasn’t found.');
    return { partnerNow: BigInt(ps.partnerQuoteFee.toString()), totalTrading: BigInt(ps.metrics ? ps.metrics.totalTradingQuoteFee.toString() : 0) };
  }
  /* ---------- wrapped SOL ---------- */
  const TOKEN = new w3.PublicKey(TOKEN_PROGRAM), ATA = new w3.PublicKey(ATA_PROGRAM), WSOL_MINT = new w3.PublicKey(WSOL);
  const wsolOf = w => ataOf(S.L, new w3.PublicKey(w), WSOL_MINT);
  const payerWsol = wsolOf(payerAddr);
  const acct = (pubkey, isWritable, isSigner = false) => ({ pubkey, isSigner, isWritable });
  const u64 = (tag, v) => { const b = Buffer.alloc(9); b[0] = tag; b.writeBigUInt64LE(BigInt(v), 1); return b; };
  const ix = {
    transfer: (to, amount) => new w3.TransactionInstruction({ programId: TOKEN, data: u64(3, amount),                    // Token: Transfer
      keys: [acct(payerWsol, true), acct(to, true), acct(payer.publicKey, false, true)] }),
    sync: () => new w3.TransactionInstruction({ programId: TOKEN, data: Buffer.from([17]), keys: [acct(payerWsol, true)] }),   // Token: SyncNative
    open: (owner, ata) => new w3.TransactionInstruction({ programId: ATA, data: Buffer.from([1]),                        // create it if it isn't there
      keys: [acct(payer.publicKey, true, true), acct(ata, true), acct(owner, false), acct(WSOL_MINT, false), acct(w3.SystemProgram.programId, false), acct(TOKEN, false)] }),
  };
  /* which of these wallets already have a wSOL account */
  async function withWsol(ws) {
    const have = new Set();
    for (let i = 0; i < ws.length; i += 100) {
      const part = ws.slice(i, i + 100);
      const r = await rpc('getMultipleAccounts', [part.map(w => wsolOf(w).toBase58()), { encoding: 'base64', dataSlice: { offset: 0, length: 0 }, commitment: 'confirmed' }]);
      part.forEach((w, j) => { if (r.value[j]) have.add(w); });
    }
    return have;
  }
  /* Solana's deposits: for a token account (165 bytes), and the least an ordinary wallet can hold */
  async function deposits() {
    const [token, wallet] = await Promise.all([conn.getMinimumBalanceForRentExemption(165, 'confirmed'), conn.getMinimumBalanceForRentExemption(0, 'confirmed')]);
    return { token: BigInt(token), wallet: BigInt(wallet) };
  }
  /* the payout wallet's own wSOL account, opened once (paid from the SOL you put in the wallet, not holders' money) */
  let payerWsolReady = false;
  async function ensurePayerWsol() {
    if (payerWsolReady) return;
    if (await conn.getAccountInfo(payerWsol, 'confirmed')) { payerWsolReady = true; return; }
    const tx = new w3.Transaction().add(ix.open(payer.publicKey, payerWsol));
    const { blockhash } = await conn.getLatestBlockhash('confirmed');
    tx.feePayer = payer.publicKey; tx.recentBlockhash = blockhash; tx.sign(payer);
    const sig = b58encode(tx.signature);
    await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 5 });
    for (let i = 0; i < TIMING.confirmTries; i++) {
      const [st] = await statuses([sig]);
      if (landedOk(st)) { payerWsolReady = true; return; }
      if (st && st.err) break;
      await sleep(TIMING.confirmEveryMs);
    }
    throw new Error('The payout wallet’s wSOL account isn’t open yet, so nothing was paid. It’s tried again next round.');
  }
  /* what the payout wallet should hold for holders: owed, waiting in pots, claimed but not shared yet, and in flight */
  const books = () => sum(store.all(), c => sum([...c.owed.values()], v => v) + (c.pot > 0n ? c.pot : 0n) + BigInt(c.newMoney || 0) + sum(c.inflight, b => b.gross));

  /* ---------- settling what's in flight ---------- */
  async function statuses(sigs) {
    const out = [];
    for (let i = 0; i < sigs.length; i += 200) out.push(...(await rpc('getSignatureStatuses', [sigs.slice(i, i + 200), { searchTransactionHistory: true }])).value);
    return out;
  }
  const landedOk = s => s && !s.err && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized');
  async function settle(c) {
    let changed = false;
    if (c.inflight.length) {
      const [height, st] = await Promise.all([rpc('getBlockHeight', [{ commitment: 'confirmed' }]), statuses(c.inflight.map(b => b.sig))]);
      const keep = [];
      c.inflight.forEach((b, i) => {
        const s = st[i];
        const back = () => { for (const it of b.items) c.owed.set(it.w, (c.owed.get(it.w) || 0n) + it.gross); };
        if (landedOk(s)) {
          c.paid += b.gross - b.fee; c.fees += b.fee; changed = true;
          const r = c.rounds.find(x => x.at === b.round);
          if (r) { r.sent = str(BigInt(r.sent || 0) + b.gross - b.fee); r.paidWallets = (r.paidWallets || 0) + b.items.length; r.sigs = [...(r.sigs || []), b.sig].slice(0, 25); }
        } else if (s && s.err) {           // landed but failed: nobody was paid; its network fee comes out of the pot
          back(); c.pot -= b.fee; c.fees += b.fee; changed = true;
        } else if (!s && height > b.lastValidBlockHeight + TIMING.expiryMargin) {
          back(); changed = true;          // never landed and now never can: those wallets are owed it again
        } else keep.push(b);
      });
      c.inflight = keep;
    }
    if (c.pendingClaim) {
      const p = c.pendingClaim;
      const [height, [s]] = await Promise.all([rpc('getBlockHeight', [{ commitment: 'confirmed' }]), statuses([p.sig])]);
      if (landedOk(s)) { c.claimed += BigInt(p.amount); c.ledgerPending.push({ sig: p.sig, amount: p.amount }); c.pendingClaim = null; c.newMoney = str(BigInt(c.newMoney || 0) + BigInt(p.amount)); changed = true; }
      else if ((s && s.err) || (!s && height > p.lastValidBlockHeight + TIMING.expiryMargin)) { c.pendingClaim = null; changed = true; }
    }
    return changed;
  }
  /* every coin's landed claims, written to the shared record in one go; each is added once, by its signature */
  async function syncLedger() {
    const due = store.all().filter(c => c.ledgerPending.length);
    if (!due.length) return;
    await ledger.record(due.flatMap(c => c.ledgerPending.map(x => ({ mint: c.mint, symbol: c.symbol, sig: x.sig, amount: x.amount }))));
    for (const c of due) { c.ledgerPending = []; await store.save(c); }
  }

  /* ---------- claiming the holders' part ---------- */
  async function claim(c, meta, amount) {
    const fresh = await poolOf(meta);                               // read again just before: never ask for more than the pool holds
    if (fresh.partnerNow < amount) amount = fresh.partnerNow;
    if (amount < CLAIM_MIN) return false;
    const { tx, lastValidBlockHeight } = await buildPartnerClaim(S.L, { conn, client, authority: reset.publicKey, treasury: payer.publicKey, pool: new w3.PublicKey(meta.pool), baseMint: new w3.PublicKey(meta.mint), lamports: amount, microLamports: PRIORITY });
    tx.sign(reset);
    const sig = b58encode(tx.signature);
    c.pendingClaim = { sig, amount: str(amount), lastValidBlockHeight }; c.lastClaimSig = sig;
    await store.save(c);                                           // written down before it's sent
    await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 5 })
      .catch(async e => { if (/simulation failed|preflight/i.test(String(e && e.message))) { c.pendingClaim = null; await store.save(c); } throw e; });
    for (let i = 0; i < TIMING.confirmTries && c.pendingClaim; i++) { await sleep(TIMING.confirmEveryMs); if (await settle(c)) await store.save(c); }
    return !c.pendingClaim;                                         // false: still settling, it's picked up next tick
  }

  /* ---------- paying out ---------- */
  /* Each transaction wraps exactly what it sends (SOL into the payout wallet's wSOL account, then SyncNative), opens
     wSOL accounts where needed, and pays every wallet in it. All of that happens together or not at all. */
  async function payOut(c, batches, round) {
    let bh = null;
    for (const b of batches) {
      if (!bh || Date.now() - bh.at > 45_000) bh = { ...(await conn.getLatestBlockhash('confirmed')), at: Date.now() };   // one blockhash for a run of sends
      const tx = new w3.Transaction().add(
        w3.ComputeBudgetProgram.setComputeUnitLimit({ units: b.cu }), w3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PAYOUT.microLamports }),
        w3.SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: payerWsol, lamports: Number(b.wrap) }), ix.sync());
      for (const it of b.items) {
        const to = wsolOf(it.w);
        if (it.open) tx.add(ix.open(new w3.PublicKey(it.w), to));
        tx.add(ix.transfer(to, it.net));
      }
      tx.feePayer = payer.publicKey; tx.recentBlockhash = bh.blockhash;
      if (typeof tx.serializeMessage === 'function' && tx.serializeMessage().length + 65 > TX_MAX) {   // can't happen with PAYOUT.slots; checked anyway
        round.error = 'A payout transaction came out too big to send, so this round stopped. Nothing was sent for it.';
        break;
      }
      tx.sign(payer);
      const lastValidBlockHeight = bh.lastValidBlockHeight;
      Object.assign(b, { sig: b58encode(tx.signature), lastValidBlockHeight, at: now(), round: round.at });
      for (const it of b.items) { const left = (c.owed.get(it.w) || 0n) - it.gross; if (left > 0n) c.owed.set(it.w, left); else c.owed.delete(it.w); }
      c.inflight.push(b);
      await store.save(c);                                         // written down before it's sent
      try { await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 5 }); }
      catch (e) {
        const m = String((e && e.message) || e);
        if (/simulation failed|preflight/i.test(m)) {               // refused before sending: it never went out
          payerWsolReady = false;                                   // check the payout wallet's wSOL account again next time
          c.inflight = c.inflight.filter(x => x !== b);
          for (const it of b.items) c.owed.set(it.w, (c.owed.get(it.w) || 0n) + it.gross);
          await store.save(c);
          round.error = m.slice(0, 200);
          break;
        }
        log(`payout send for ${c.symbol} may or may not have gone out; it settles on a later tick: ${m}`);
      }
    }                                                               // confirmed at the end of the tick, with every other coin's
  }

  /* ---------- a coin's round ---------- */
  async function round(c, meta, pool, mode, t) {
    const [price, sol] = await Promise.all([coinUsd({ client, pool: new w3.PublicKey(meta.pool), mint: meta.mint }), solUsd()]);
    const minTokens = minTokensFor(PAYOUT.minUsd, price), minPay = lamportsFor(PAYOUT.minPayoutUsd, sol);
    const r0 = { at: t, mode, price, solUsd: sol, holders: 0, wallets: 0, opened: 0, sent: '0', sigs: [] };
    if (minTokens == null || minPay == null) { c.rounds = [{ ...r0, skipped: 'No price right now, so the $20 and $3 minimums can’t be checked. It waits for the next round.' }, ...c.rounds].slice(0, KEEP_ROUNDS); return; }
    const led = await ledger.coin(meta.mint);
    const unrecorded = sum(notRecorded(c.ledgerPending, led), x => BigInt(x.amount));   // landed, not in the shared record yet
    const inPool = ownerShare({
      partnerNow: pool.partnerNow, totalTrading: pool.totalTrading, block0Partner: await block0Of(meta),
      partnerClaimed: BigInt(led.partnerClaimed || 0) + unrecorded, holdersPaid: BigInt(led.holders || 0) + unrecorded,
    }).reserved;

    if (mode === 'test') {                                          // what would happen: nothing claimed, nothing sent
      const r = allocate({ owed: c.owed, pot: c.pot, newMoney: inPool, weights: c.hour.low, minTokens });
      const due = [...r.owed].filter(([, v]) => v >= minPay).map(([w]) => w);
      const dep = await deposits();
      const list = payable(r.owed, { min: minPay, hasAccount: await withWsol(due), deposit: dep.token });
      c.preview = { at: t, price, solUsd: sol, minTokens: str(minTokens), minPay: str(minPay), inPool: str(inPool), holders: r.holders, shared: str(r.shared),
        wallets: list.length, opens: list.filter(x => x[2]).length, sending: str(sum(list, x => x[1])), top: list.slice(0, 5).map(([w, v]) => [w, str(v)]) };
      return;
    }

    if (inPool >= CLAIM_MIN && !c.pendingClaim) await claim(c, meta, inPool);
    const newMoney = BigInt(c.newMoney || 0); c.newMoney = '0';   // whatever landed from claims since the last round
    const r = allocate({ owed: c.owed, pot: c.pot, newMoney, weights: c.hour.low, minTokens });
    c.owed = r.owed; c.pot = r.pot;
    const rec = { ...r0, holders: r.holders, claimed: str(newMoney), shared: str(r.shared), forfeited: str(r.forfeited) };
    c.rounds = [rec, ...c.rounds].slice(0, KEEP_ROUNDS);
    status.lastRoundAt = t;
    await store.save(c);
    const due = [...c.owed].filter(([, v]) => v >= minPay).map(([w]) => w);
    if (!due.length) return;
    const dep = await deposits();
    const list = payable(c.owed, { min: minPay, hasAccount: await withWsol(due), deposit: dep.token });
    rec.wallets = list.length; rec.opened = list.filter(x => x[2]).length;
    if (!list.length) return;
    const have = BigInt(await conn.getBalance(payer.publicKey, 'confirmed')), owe = books();
    status.walletLamports = str(have); status.books = str(owe);
    if (have < owe + dep.wallet) {                                  // the wallet doesn't hold what the records say it should
      rec.error = `Payouts paused: the payout wallet holds ${Number(have) / 1e9} SOL but the records say ${Number(owe + dep.wallet) / 1e9} SOL. Nothing is sent until that adds up.`;
      status.error = rec.error;
      return;
    }
    await ensurePayerWsol();
    await payOut(c, makeBatches(list, { deposit: dep.token }), rec);
  }

  /* ---------- one coin, every tick ---------- */
  async function step(c, meta, t, mode) {
    const pool = await poolOf(meta);
    const traded = pool.totalTrading.toString();
    if (traded !== c.lastTrading) { c.lastTrading = traded; c.lastActiveAt = t; }
    const waiting = c.owed.size > 0 || c.pot !== 0n || c.inflight.length > 0 || !!c.pendingClaim;
    if (!waiting && t - c.lastActiveAt > TIMING.activeMs) { c.hour = null; return; }
    const [raw, supply] = await Promise.all([readHolders({ rpc, mint: meta.mint }), rpc('getTokenSupply', [meta.mint, { commitment: 'confirmed' }])]);
    if (!complete(raw, supply.value.amount)) throw new Error('The holder list came back incomplete, so this reading was skipped.');
    const people = walletsOnly(raw, { isWallet, exclude: new Set([meta.dev, meta.feeWallet, resetAddr, payerAddr, treasury].filter(Boolean)) });
    // readings stopped for a while (the bot was down, or payouts were off): nobody saw who held through the gap, so the hour starts again
    if (c.hour && t - (c.hour.last || c.hour.start) > 3 * TIMING.tickMs + TIMING.slackMs) c.hour = null;
    if (!c.hour) { c.hour = { start: t, last: t, readings: 1, low: foldReading(null, people) }; return; }
    c.hour.low = foldReading(c.hour.low, people);
    c.hour.readings++; c.hour.last = t;
    if (t - c.hour.start < TIMING.roundMs - TIMING.slackMs) return;
    if (c.hour.readings >= TIMING.minReadings) await round(c, meta, pool, mode, t);
    c.hour = { start: t, last: t, readings: 1, low: foldReading(null, people) };   // this reading opens the next hour
  }

  /* ---------- the public summary (reg/payouts.json) ----------
     One file for every coin, so it's kept small: coins that went quiet (no trades for 48 hours, nothing owed) shrink
     to their total, and coins that never paid anything and went quiet are left out. */
  const lean = r => ({ at: r.at, mode: r.mode, price: r.price, holders: r.holders, wallets: r.wallets, opened: r.opened || 0, paidWallets: r.paidWallets || 0, sent: r.sent,
    claimed: r.claimed, shared: r.shared, forfeited: r.forfeited, skipped: r.skipped, error: r.error, sigs: (r.sigs || []).slice(0, 3) });
  function summary() {
    const coins = {}, t = now();
    for (const c of store.all()) {
      const owed = sum([...c.owed.values()], v => v), pot = (c.pot > 0n ? c.pot : 0n) + BigInt(c.newMoney || 0);
      const live = t - c.lastActiveAt <= TIMING.activeMs || owed > 0n || pot > 0n || c.inflight.length > 0 || !!c.pendingClaim || !!c.error;
      if (!live && c.paid === 0n) continue;
      coins[c.mint] = !live ? { symbol: c.symbol, paid: str(c.paid), quiet: true } : {
        symbol: c.symbol, paid: str(c.paid), owed: str(owed), pot: str(pot), claimed: str(c.claimed), fees: str(c.fees), sending: c.inflight.length, error: c.error || '',
        next: c.hour ? c.hour.start + TIMING.roundMs : null,       // when this coin's hour ends and its round runs
        preview: status.mode === 'test' ? c.preview : null, recent: c.rounds.slice(0, 6).map(lean),
      };
    }
    return { at: status.at, mode: status.mode, wallet: payerAddr, walletLamports: status.walletLamports, books: status.books, error: status.error, lastRoundAt: status.lastRoundAt, coins };
  }

  async function tick() {
    const t = now(), was = status.mode;
    status.at = t; status.error = '';
    let mode = 'off';
    try { const s = await settings(); mode = ['test', 'on'].includes(s.payouts) ? s.payouts : 'off'; status.mode = mode; }
    catch (e) { status.error = `Couldn’t read the settings, so only what was already in flight was settled: ${e.message}`; }
    let busy = false;
    for (const c of store.all()) {                                 // whatever the mode: settle what's in flight first
      try { if (await settle(c)) { await store.save(c); busy = true; } } catch (e) { status.error = `Settling ${c.symbol}: ${e.message}`; }
    }
    if (mode !== 'off') {
      let index = [];
      try { index = (await readIndex()).filter(m => m.pool); } catch (e) { status.error = `Couldn’t read the coin list: ${e.message}`; }
      for (const meta of index) {
        const c = store.get(meta.mint) || store.add(meta);
        c.symbol = meta.symbol || c.symbol;
        const before = c.rounds.length ? c.rounds[0].at : 0;
        try { await step(c, meta, t, mode); c.error = ''; }
        catch (e) { c.error = String((e && e.message) || e).slice(0, 300); log(`${c.symbol}: ${c.error}`); }
        if ((c.rounds[0] && c.rounds[0].at !== before) || c.preview && c.preview.at === t) busy = true;
        await store.save(c);
      }
    }
    for (let i = 0; i < TIMING.confirmTries && store.all().some(c => c.inflight.length); i++) {   // this tick's payouts, every coin at once
      await sleep(TIMING.confirmEveryMs);
      for (const c of store.all()) {
        if (!c.inflight.length) continue;
        try { if (await settle(c)) { await store.save(c); busy = true; } } catch (e) { log(`confirming ${c.symbol}: ${e.message}`); }
      }
    }
    try { await syncLedger(); } catch (e) { log(`writing claims to the shared record: ${e.message}`); }
    try { status.walletLamports = str(BigInt(await conn.getBalance(payer.publicKey, 'confirmed'))); status.books = str(books()); } catch { /* shown as unknown */ }
    if (busy || was !== status.mode || status.error || t - status.lastPublish >= TIMING.roundMs) {
      try { await publish(summary()); status.lastPublish = t; } catch (e) { log(`publishing the summary: ${e.message}`); }
    }
    return status;
  }

  return { tick, status: () => ({ ...status }), summary };
}
