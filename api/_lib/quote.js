/* The pairing asset: the token a coin trades against on its curve (its "quote" token). SOL by default; any token a
   launcher picks otherwise, as on Float, where coins pair with stocks and other tokens. Fees come in that token, and
   holders are paid in it.

   Meteora's curve can pair with SPL tokens and with Token 2022 tokens, with limits (its docs, "DBC Token 2022 Support"):
   a Token 2022 token whose extensions aren't all "permissionless" needs a token badge, which Meteora grants, before a
   pool can use it; a token with a transfer fee or a transfer hook needs a different kind of pool, which reset doesn't
   make; and Token 2022's own native SOL can't be used (wrapped SOL is SOL here). readQuote() checks all of that before
   a launch, so a token that can't work is turned down with a reason instead of failing on-chain. */
import crypto from 'crypto';
import { rpc as rpcDefault, b58encode } from './env.js';
import { WSOL, DBC_ID } from './core.js';
import { tokenInfo } from './token.js';

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const NATIVE_2022 = '9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP';
export const SOL_QUOTE = Object.freeze({ mint: WSOL, symbol: 'SOL', name: 'Solana', decimals: 9, program: TOKEN_PROGRAM, image: null });
export const isSol = q => !q || q.mint === WSOL;
export const quoteOf = coin => (coin && coin.quote && coin.quote.mint ? coin.quote : SOL_QUOTE);

/* Meteora's rule for a pairing (quote) token, as its program checks it: an SPL token, or a Token 2022 token whose only
   extensions are metadata (and a zero transfer fee with its authority revoked), pairs freely. Any other Token 2022 token
   pairs only once Meteora has approved it with a token badge, whatever its extensions are: the badge is Meteora's
   decision, so reset doesn't second-guess it. The one thing reset can't take even with a badge is a token that
   charges a fee on transfers (its config instruction refuses those). */
const FREE = new Set(['metadataPointer', 'tokenMetadata']);

/* What an account's extensions mean for pairing: '' (fine), 'badge' (needs Meteora's approval) or the reason it can't. */
export function extensionVerdict(exts) {
  let badge = false;
  for (const e of exts || []) {
    const name = e && e.extension;
    if (!name || FREE.has(name)) continue;
    if (name === 'transferFeeConfig') {
      const s = e.state || {}, fee = x => Number((x && x.transferFeeBasisPoints) || 0);
      if (fee(s.newerTransferFee) || fee(s.olderTransferFee)) return 'it charges a fee on every transfer, which reset’s curves can’t take.';
      if (s.transferFeeConfigAuthority) badge = true;          // a fee could be switched on later
      continue;
    }
    badge = true;                                            // e.g. confidential transfers, a permanent delegate, a pause switch
  }
  return badge ? 'badge' : '';
}

/* The token at `mint` as a pairing asset: { mint, symbol, name, image, decimals, program }. Throws (status 400) with
   the reason if it can't be one. */
export async function readQuote(mint, { rpc = rpcDefault, info = tokenInfo, badge } = {}) {
  if (mint === WSOL) return { ...SOL_QUOTE };
  if (mint === NATIVE_2022) throw bad('Use SOL itself to pair with SOL.');
  const acct = await rpc('getAccountInfo', [mint, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
  const v = acct && acct.value;
  if (!v) throw bad('No token was found at that address.');
  const program = v.owner;
  if (program !== TOKEN_PROGRAM && program !== TOKEN_2022) throw bad('That address isn’t a token.');
  const p = v.data && v.data.parsed;
  if (!p || p.type !== 'mint') throw bad('That address is a wallet or an account, not a token. Paste the token’s own address.');
  const decimals = Number(p.info.decimals);
  if (!(decimals >= 0 && decimals <= 12)) throw bad('That token’s decimals are outside what the curve can use.');
  if (program === TOKEN_2022) {
    const verdict = extensionVerdict(p.info.extensions);
    if (verdict && verdict !== 'badge') throw bad(`That token can’t be a pairing asset: ${verdict}`);   // only a transfer fee
    if (verdict === 'badge' && !(await (badge ? badge(mint) : false))) {
      const t = await info(mint).catch(() => null), name = (t && t.symbol) || 'That token';
      throw bad(`Meteora hasn’t approved ${name} for bonding curves yet. Tokens like it (most tokenized stocks) need Meteora’s approval, a token badge, before any launchpad can pair with them. The Stocks tab only lists approved ones.`);
    }
  }
  const t = await info(mint).catch(() => null);
  return { mint, program, decimals, symbol: (t && t.symbol) || mint.slice(0, 4), name: (t && t.name) || '', image: (t && t.image) || null };
}
const bad = m => Object.assign(new Error(m), { status: 400 });

/* Does Meteora's token badge for this mint exist? (the SDK's own address for it when it has one) */
export function badgeChecker(S, rpc = rpcDefault) {
  return async mint => {
    const { w3, d } = S.L;
    const m = new w3.PublicKey(mint);
    const addr = typeof d.deriveTokenBadgeAddress === 'function' ? d.deriveTokenBadgeAddress(m)
      : w3.PublicKey.findProgramAddressSync([Buffer.from('token_badge'), m.toBuffer()], new w3.PublicKey(DBC_ID))[0];
    const r = await rpc('getAccountInfo', [addr.toBase58(), { encoding: 'base64', dataSlice: { offset: 0, length: 0 }, commitment: 'confirmed' }]);
    return !!(r && r.value);
  };
}

export { tokenUsd } from './price.js';

/* a whole-token amount, rounded to 3 significant figures (so launches minutes apart share a config) */
export function round3(x) {
  return x > 0 && Number.isFinite(x) ? Number(x.toPrecision(3)) : null;
}

/* The curve's start and graduation in the pairing token: the same dollar amounts as a SOL coin's (startSol and endSol,
   market caps in SOL), at the token's price right now, rounded so launches minutes apart share a config. Throws (status
   400/503) if there's no price or the price leaves no room for a curve. SOL itself passes straight through. */
export function curveIn(quote, { startSol, endSol, solUsd, quoteUsd }) {
  if (isSol(quote)) return { start: startSol, end: endSol, usd: solUsd };
  if (!(quoteUsd > 0)) throw bad(`${quote.symbol} has no market price right now: no one’s trading it on Solana (Jupiter and DexScreener have no price for it), so the $5K start can’t be worked out in it. Pick a token that shows a price.`);
  const start = round3(startSol * solUsd / quoteUsd), end = round3(endSol * solUsd / quoteUsd);
  if (!(start > 0 && end > start * 1.5)) throw bad(`${quote.symbol}’s price doesn’t leave room for a curve.`);
  return { start, end, usd: quoteUsd };
}

/* Every token Meteora has approved as a bonding-curve pairing asset: one TokenBadge account per mint, owned by the DBC
   program (Anchor zero-copy: an 8-byte discriminator, the mint, 128 bytes of padding = 168 bytes). Plain SPL tokens and
   Token 2022 tokens with only permissionless extensions need no badge, so they aren't in this list but can still pair. */
export const BADGE_SIZE = 168;
export const BADGE_DISC = crypto.createHash('sha256').update('account:TokenBadge').digest().subarray(0, 8);
export async function badgedMints(rpc = rpcDefault) {
  const r = await rpc('getProgramAccounts', [DBC_ID, {
    encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 8, length: 32 },
    filters: [{ dataSize: BADGE_SIZE }, { memcmp: { offset: 0, bytes: b58encode(BADGE_DISC) } }],
  }]);
  const list = Array.isArray(r) ? r : (r && r.value) || [];
  return [...new Set(list.map(a => b58encode(Buffer.from(a.account.data[0], 'base64'))))];
}
