/* The admin panel's server (admin.html, which the Vercel address opens at /). Log in with ADMIN_PASSWORD, set in Vercel.
   GET  /api/admin                                         the setup checks, the settings and every coin (logged in)
   POST /api/admin { action: 'login', password }           starts a 12-hour session (an HttpOnly cookie)
   POST /api/admin { action: 'logout' }
   POST /api/admin { action: 'launches', open, allowed }   who can launch: everyone, or only the listed wallets
   POST /api/admin { action: 'house', houseMint }          $RESET's CA ('' clears it)
   POST /api/admin { action: 'hide', mint, hidden }        hide a coin from Explore and the home page, or show it again
   POST /api/admin { action: 'claim', skip }               claim the owner's buyback & burn share from every pool, to RESET_TREASURY
   POST /api/admin { action: 'claimHolders', mint?, pct, to, skip }  the holders' share (payouts off): pct of it, from one coin or all, to any wallet
   POST /api/admin { action: 'payouts', mode }             holder payouts (the bot on Railway): 'off', 'test' or 'on'
   POST /api/admin { action: 'buyback-add', sigs: [..] }  log a $RESET buyback: its transactions, read from Solana
   POST /api/admin { action: 'buyback-remove', id }        take one off the list
   POST /api/admin { action: 'refund', mint, id }          check, or send again, the refund of a closed proposal's deposit
   POST /api/admin { action: 'deposit', sol }              a new proposal's deposit, in SOL (proposals already made keep theirs)
   POST /api/admin { action: 'claimHouse' }               the deployer (RESET_DEPLOY_KEY) claims $RESET's creator fees to itself
   POST /api/admin { action: 'houseDev', address }         the wallet that launches $RESET: an address only ('' clears it)
   POST /api/admin { action: 'resetAll', confirm: 'RESET' } clears every coin, proposal, claim record, payout report, buyback
                                                           and stat (kept in backups/<date>/ on the meta branch); settings stay
   Settings saved here replace OPEN, ALLOWED_WALLETS and HOUSE_MINT from Vercel (settings.js). Two things here move
   money: the owner's claim, which can only go to RESET_TREASURY (or stay in reset's wallet), set in Vercel, not here;
   and sending back a proposal's 3.5 SOL deposit, which can only go to the wallet that paid it. No secret is ever shown: reset's wallet appears by its address only. */
import crypto from 'crypto';
import { route, send, readBody, HttpError, signTicket, readTicket } from './_lib/http.js';
import { solana, rpc, resetKey, depositKey, deployKey, status, isAddress, treasuryAddress, rpcSlots, maskRpc, checkRpc, PUBLIC_RPC } from './_lib/env.js';
import { readJson, update, clearRegistry, INDEX, CLAIMS, PAYOUTS, coinPath, repo } from './_lib/store.js';
import { MIN_CLAIM, ownerShare, buildPartnerClaim } from './_lib/core.js';
import { settings, saveSettings, SETTINGS_PATH } from './_lib/settings.js';
import { houseFees, claimHouseCreator } from './_lib/house.js';
import { DEPOSITS, refund } from './_lib/deposit.js';
import { BUYBACKS, SIG as TX_SIG, makeBuyback, buybackView } from './_lib/buyback.js';
import { settle, findProp, closed, statusOf, stakeCoin } from './proposals.js';

const COOKIE = 'reset_admin';
const HOURS = 12;
const MAX_TRIES = 10, TRY_WINDOW = 15 * 60_000;
const LOCK_MS = 2 * 60_000;
const tries = new Map();                                    // where log-ins come from → { n, since } (per server instance)

const sessionKey = () => crypto.createHash('sha256').update('reset admin session\n').update(String(process.env.ADMIN_PASSWORD || ''))
  .update('\n').update(String(process.env.SESSION_SECRET || '')).digest();
export const makeSession = (now = Date.now()) => signTicket({ k: 'admin', t: now }, sessionKey());
export function validSession(token, now = Date.now()) {
  if (!process.env.ADMIN_PASSWORD || !token) return false;
  try { const t = readTicket(token, sessionKey()); return t.k === 'admin' && now - t.t >= 0 && now - t.t < HOURS * 3600_000; }
  catch { return false; }
}
export function passwordOk(given) {
  const want = String(process.env.ADMIN_PASSWORD || '');
  if (!want) return false;
  const h = s => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(h(given || ''), h(want));
}
const cookieOf = req => {
  for (const part of String((req.headers && req.headers.cookie) || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return decodeURIComponent(v.join('='));
  }
  return '';
};
const setCookie = (res, value, maxAge) => res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(value)}; Path=/api/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`);
const whereFrom = req => String((req.headers && (req.headers['x-real-ip'] || req.headers['x-forwarded-for'])) || 'here').split(',')[0].trim();

/* wallet addresses from a box: one per line, or separated by commas or spaces */
export function parseWallets(v) {
  const list = (Array.isArray(v) ? v : String(v || '').split(/[\s,]+/)).map(s => String(s).trim()).filter(Boolean);
  const bad = list.filter(s => !isAddress(s));
  if (bad.length) throw new HttpError(400, `${bad.length === 1 ? 'This isn’t a wallet address' : 'These aren’t wallet addresses'}: ${bad.slice(0, 3).join(', ')}`);
  const out = [...new Set(list)];
  if (out.length > 100) throw new HttpError(400, 'That’s more than 100 wallets.');
  return out;
}

/* ---------- the owner's buyback & burn share ---------- */
const b0Cache = new Map();                                  // mint → reset's side of its block0 tax (fixed after settle)
async function block0Partner(c) {
  if (c.block0PartnerLamports != null) return BigInt(c.block0PartnerLamports);
  if (!b0Cache.has(c.mint)) { const { data } = await readJson(coinPath(c.mint)); b0Cache.set(c.mint, BigInt((data && data.block0PartnerLamports) || 0)); }
  return b0Cache.get(c.mint);
}
/* per coin, read live from its pool: what's in reset's side, how much of it is the holders', and what's yours */
async function feeView(S, coins, ledger, house = '') {
  const rows = [], list = coins.filter(c => c.pool);
  for (let i = 0; i < list.length; i += 5) {
    rows.push(...await Promise.all(list.slice(i, i + 5).map(async c => {
      const r = await S.client().state.getPool(new S.L.w3.PublicKey(c.pool));
      const ps = r && (r.poolState || r);
      if (!ps) return { mint: c.mint, symbol: c.symbol, error: 'Pool not found' };
      const mine = (ledger.coins || {})[c.mint] || {};
      const share = c.mint === house ? { reserved: 0n, yours: BigInt(ps.partnerQuoteFee.toString()) }   // $RESET: all of it is yours, holders take no share
        : ownerShare({ partnerNow: ps.partnerQuoteFee.toString(), totalTrading: ps.metrics ? ps.metrics.totalTradingQuoteFee.toString() : 0, partnerClaimed: mine.partnerClaimed || 0, holdersPaid: mine.holders || 0, block0Partner: await block0Partner(c) });
      // amounts are in the coin's pairing token (lamports for SOL); quote says which, when it isn't SOL
      return { mint: c.mint, symbol: c.symbol, pool: c.pool, baseMint: c.mint, inPool: ps.partnerQuoteFee.toString(), forHolders: share.reserved.toString(), yours: share.yours.toString(), claimed: String(mine.yours || '0'), ...(c.quote ? { quote: c.quote } : {}) };
    })));
  }
  return rows;
}
async function feesFor(S, coins) {
  const ledger = (await readJson(CLAIMS).catch(() => ({ data: null }))).data || {};
  const rows = await feeView(S, coins, ledger, (await settings()).houseMint || '');
  const t = String(process.env.RESET_TREASURY || '').trim(), k = resetKey();
  return {
    coins: rows, min: MIN_CLAIM,
    to: treasuryAddress(), toWallet: isAddress(t) && (!k || t !== k.address),           // false: it stays in reset's wallet
    total: rows.filter(r => !r.quote).reduce((a, r) => a + BigInt(r.yours || 0), 0n).toString(),   // SOL only: other pairing tokens are listed per coin
    claimable: rows.filter(worthClaiming).length,
    log: (ledger.log || []).filter(x => x.kind !== 'holders').slice(0, 10),            // the bot's claims for holders show under Holder payouts
  };
}

/* SOL: at least MIN_CLAIM lamports. Another pairing token: anything at all (its own units can't be compared to SOL's) */
const worthClaiming = r => BigInt(r.yours || 0) >= (r.quote ? 1n : BigInt(MIN_CLAIM));

/* ---------- claims: your share, and the holders' share taken by hand ----------
   One runner for both. Each coin is its own transaction, written to the record as soon as it lands. A run starts new
   coins only in its first 15 seconds (each one may take up to 30 to confirm), so it always ends inside Vercel's 60;
   the page calls again until nothing is left. A coin that fails is reported with the reason and skipped by the page
   for the rest of that press, so one bad pool never stops the others. */
const START_WINDOW = 15_000, CONFIRM_MS = 30_000;

/* a failed claim, said plainly: never "something went wrong", never an RPC link (it can hold your API key) */
async function claimError(S, a, e) {
  if (e instanceof HttpError) return e.message;
  const logs = [].concat(e.logs || e.transactionLogs || []).map(String);
  const text = `${e.message || e}\n${logs.join('\n')}`;
  if (/insufficient (funds|lamports)|no record of a prior credit|InsufficientFunds/i.test(text)) {
    let bal = null;
    try { bal = await S.conn().getBalance(a.publicKey, 'confirmed'); } catch { /* unknown */ }
    return `reset’s wallet (RESET_KEY, ${a.publicKey.toBase58().slice(0, 4)}…) is short on SOL${bal != null ? ` (it has ${(bal / 1e9).toFixed(5)})` : ''}. It pays each claim’s network fee and, for coins paired with another token, opening the receiving wallet’s account for it (about 0.002 SOL). Put about 0.02 SOL in it.`;
  }
  // Meteora's bonding curve, error 6053 (Unauthorized): the pool's fees belong to another partner wallet
  if (/custom program error: 0x17a5\b/i.test(text)) return `This pool’s fees can only be claimed by the wallet that was reset’s key when the coin launched, and that isn’t RESET_KEY now (${a.publicKey.toBase58().slice(0, 4)}…). Claim it with that wallet, or leave it.`;
  const said = logs.filter(l => /Error|failed/i.test(l) && !/consumed \d+ of/.test(l)).pop();
  const msg = (said || String(e.message || e)).replace(/https?:\/\/\S+/g, 'the RPC').replace(/^Program log: /, '').trim();
  return msg.length > 260 ? msg.slice(0, 257) + '…' : msg;
}

async function lockClaims(label) {
  const now = Date.now();
  await update(CLAIMS, cur => {
    const c = cur || {};
    if (c.lock && now - c.lock.at < LOCK_MS) throw new HttpError(409, 'A claim is already running. Try again in a minute.');
    return { ...c, lock: { at: now } };
  }, `Admin: ${label} started`);
}
const unlockClaims = () => update(CLAIMS, cur => ({ ...(cur || {}), lock: { at: 0 } }), 'Admin: claim finished').catch(() => {});

/* kind 'yours': your buyback & burn share, to RESET_TREASURY.
   kind 'holders': the holders' share, only while payouts are off: pct of it (1–100) from each coin, to `to` (any wallet;
   RESET_TREASURY when empty). What's taken is written down as the holders' money, so the bot never counts it as still
   in the pool, and the rest stays theirs. only: one coin's mint, or every coin. skip: mints the page already saw fail. */
async function runClaims({ kind, only = '', skip = [], pct = 100, to = '' }) {
  const t0 = Date.now();
  const S = await solana(), a = S.authority();
  if (!a) throw new HttpError(503, 'Add RESET_KEY in Vercel first.');
  const holders = kind === 'holders';
  if (holders) {
    if ((await settings()).payouts === 'on') throw new HttpError(409, 'Payouts are on, so the bot is paying the holders’ share. Turn payouts off first.');
    pct = Math.floor(Number(pct));
    if (!(pct >= 1 && pct <= 100)) throw new HttpError(400, 'The percent has to be a whole number from 1 to 100.');
    if (to && !isAddress(to)) throw new HttpError(400, 'That wallet address isn’t valid.');
  }
  const skipSet = new Set((Array.isArray(skip) ? skip : []).map(String));
  await lockClaims(holders ? 'holders’ share claim' : 'claim');
  const done = [], failed = [];
  let left = 0, stop = false;
  try {
    const { data: idx } = await readJson(INDEX);
    let coins = (idx && idx.coins) || [];
    if (only) { coins = coins.filter(c => c.mint === only); if (!coins.length || !coins[0].pool) throw new HttpError(404, 'That coin isn’t one of reset’s.'); }
    const fees = await feesFor(S, coins);
    if (only && fees.coins[0] && fees.coins[0].error) throw new HttpError(502, `Couldn’t read $${fees.coins[0].symbol}’s pool: ${fees.coins[0].error}`);
    const amountOf = r => (holders ? BigInt(r.forHolders || 0) * BigInt(pct) / 100n : BigInt(r.yours || 0));
    const todo = fees.coins.filter(r => !r.error && !skipSet.has(r.mint) && (holders ? amountOf(r) > 0n : worthClaiming(r)));
    if (!todo.length) return { done, failed, left: 0, nothing: true };
    const dest = new S.L.w3.PublicKey(holders && to ? to : fees.to);
    if (!dest.equals(a.publicKey)) {
      // Solana won't send an empty wallet less than 0.00089 SOL
      const bal = await S.conn().getBalance(dest, 'confirmed');
      const sols = todo.filter(r => !r.quote);
      if (bal === 0 && sols.length && sols.every(r => amountOf(r) < 890_880n))
        throw new HttpError(400, `${holders && to ? 'That wallet' : 'Your wallet (RESET_TREASURY)'} is empty, and Solana won’t send an empty wallet less than 0.00089 SOL. Put a little SOL in it first.`);
    }
    let i = 0;
    for (; i < todo.length && Date.now() - t0 < START_WINDOW; i++) {
      const r = todo[i], amount = amountOf(r);
      try {
        const { tx, lastValidBlockHeight } = await buildPartnerClaim(S.L, { conn: S.conn(), client: S.client(), authority: a.publicKey, treasury: dest, pool: new S.L.w3.PublicKey(r.pool), baseMint: new S.L.w3.PublicKey(r.baseMint), lamports: amount, quote: r.quote || null });
        tx.sign(a);
        const sig = await S.sendAndConfirm(tx, lastValidBlockHeight, CONFIRM_MS);
        const q = r.quote ? { quote: r.quote } : {};
        done.push({ mint: r.mint, symbol: r.symbol, lamports: amount.toString(), sig, to: dest.toBase58(), ...q });
        await update(CLAIMS, cur => {
          const c = cur || {}, cs = { ...(c.coins || {}) }, m = cs[r.mint] || {};
          cs[r.mint] = holders
            ? { ...m, partnerClaimed: (BigInt(m.partnerClaimed || 0) + amount).toString(), holders: (BigInt(m.holders || 0) + amount).toString(), holderSigs: [sig, ...(m.holderSigs || [])].slice(0, 200) }
            : { ...m, partnerClaimed: (BigInt(m.partnerClaimed || 0) + amount).toString(), yours: (BigInt(m.yours || 0) + amount).toString() };
          const entry = { t: Date.now(), mint: r.mint, symbol: r.symbol, lamports: amount.toString(), sig, to: dest.toBase58(), ...q, ...(holders ? { kind: 'holdersToYou', pct } : {}) };
          return { ...c, coins: cs, log: [entry, ...(c.log || [])].slice(0, 200) };
        }, holders ? `Admin: claimed ${pct}% of $${r.symbol}'s holders' share (${amount}) to ${dest.toBase58()}` : `Admin: claimed ${amount} of $${r.symbol}'s buyback & burn share`);
      } catch (e) {
        const why = await claimError(S, a, e);
        const maybe = e instanceof HttpError && /still confirming|expired/.test(e.message);
        failed.push({ mint: r.mint, symbol: r.symbol, error: maybe ? `${why} It may still land: check the wallet before claiming $${r.symbol} again.` : why });
        if (/short on SOL/.test(why)) { i++; stop = true; break; }           // every other coin would fail the same way
      }
    }
    left = todo.length - i;
  } finally {
    await unlockClaims();
  }
  return { done, failed, left, stop };
}

/* Start over (for testing): every coin, proposal, claim record, payout report, buyback, stat and launch config goes,
   in one commit, after a copy is kept in backups/<date>/ on the meta branch. Settings stay; the hidden list is emptied
   and resetAt tells the payout bot to forget the old coins. Nothing on Solana changes: pools, fees still in them and
   deposits still held stay where they are. Waits for a running claim, and holds the claim lock while it clears. */
async function resetAll() {
  const now = Date.now();
  await update(CLAIMS, cur => {
    const c = cur || {};
    if (c.lock && now - c.lock.at < LOCK_MS) throw new HttpError(409, 'A claim is running. Try again in a minute.');
    return { ...c, lock: { at: now } };
  }, 'Admin: reset started');
  let r;
  try {
    r = await clearRegistry({ keep: [SETTINGS_PATH], stamp: new Date(now).toISOString().replace(/[:.]/g, '-'), message: 'Admin: reset every coin and stat (backup in backups/)' });
  } catch (e) {
    await update(CLAIMS, cur => ({ ...(cur || {}), lock: { at: 0 } }), 'Admin: reset failed').catch(() => {});
    throw e;
  }
  await saveSettings(s => ({ ...s, hidden: [], resetAt: now }), 'Admin: reset');
  b0Cache.clear();
  return r;
}

/* proposal deposits: what reset's wallet is holding for proposals, and every refund. Deposits of proposals that
   closed are sent back here too, a few per look, in case nobody opened the coin's page since. */
const OWED = ['held', 'sending', 'failed'];
async function depositsView(S) {
  let list = ((await readJson(DEPOSITS)).data || {}).list || [];
  const due = S && S.authority() ? list.filter(r => OWED.includes(r.state) && (r.status !== 'open' || (r.endsAt && Date.now() > r.endsAt))).slice(0, 3) : [];
  for (const r of due) {
    try {
      const coin = await stakeCoin(r.mint);
      const p = await findProp(r.mint, r.id);
      if (p) await settle(S, coin, [p], { most: 1, waitMs: 4000 });
    } catch (e) { console.error('deposit', r.id, e); }
  }
  if (due.length) list = ((await readJson(DEPOSITS)).data || {}).list || [];
  const held = list.filter(r => OWED.includes(r.state)).reduce((a, r) => a + BigInt(r.lamports || 0), 0n);
  return { held: held.toString(), count: list.filter(r => OWED.includes(r.state)).length, rows: list.filter(r => r.state !== 'unpaid').slice(0, 60) };
}

/* everything the panel shows. Each check is read live; none of them is remembered or made up. */
async function overview() {
  const set = await settings(true);
  const checks = [];

  let codeError = '';
  try { await solana(); } catch (e) { codeError = e.message; }
  checks.push({ id: 'code', title: 'Server code', state: codeError ? 'bad' : 'ok', text: codeError || 'The Solana and Meteora code loads.' });

  const k = resetKey();
  let sol = null;
  if (k) sol = await rpc('getBalance', [k.address, { commitment: 'confirmed' }]).then(r => r.value / 1e9).catch(() => null);
  checks.push({
    id: 'wallet', title: 'reset’s wallet', address: k ? k.address : null, sol,
    state: !k ? 'bad' : sol == null ? 'warn' : sol < 0.02 ? 'warn' : 'ok',
    text: !k ? (String(process.env.RESET_KEY || '').trim() ? 'RESET_KEY in Vercel isn’t a valid private key. Paste it exactly as Phantom exports it, then redeploy.' : 'Add RESET_KEY in Vercel, then redeploy.')
      : sol == null ? 'Couldn’t read its balance from Solana right now.'
      : sol < 0.02 ? 'Low on SOL. It pays the small fees after each launch and for each change, so keep about 0.1 SOL in it.'
      : 'It pays the small fees after each launch and for each change.',
  });

  let coins = [], storeError = '';
  if (!process.env.GITHUB_TOKEN) storeError = 'Add GITHUB_TOKEN in Vercel, then redeploy.';
  else {
    try { const { data } = await readJson(INDEX); coins = (data && data.coins) || []; }
    catch (e) { storeError = e.message; }
  }
  let where = '';
  try { where = repo(); } catch { /* the error above says why */ }
  checks.push({ id: 'storage', title: 'Storage', state: storeError ? 'bad' : 'ok', text: storeError || `Pictures, the coin list and proposals are saved in ${where}, on its meta branch.` });

  /* every RPC link, each asked on its own; the panel shows a link only as its host and last 4 characters */
  const slots = rpcSlots(), used = slots.filter(x => x.url);
  const seen = new Set();
  const rpcs = await Promise.all(slots.map(async x => {
    if (!x.set) return { name: x.name, state: 'unset' };
    if (!x.url) return { name: x.name, state: 'bad', text: 'Isn’t a link: it should start with https://' };
    if (seen.has(x.url)) return { name: x.name, link: maskRpc(x.url), state: 'warn', text: 'The same link as one above.' };
    seen.add(x.url);
    return { name: x.name, link: maskRpc(x.url), ...(await checkRpc(x.url)) };
  }));
  const working = rpcs.filter(x => x.state === 'ok').length;
  if (!used.length) {
    const pub = await checkRpc(PUBLIC_RPC);
    checks.push({ id: 'rpc', title: 'Solana RPC', state: pub.state === 'ok' ? 'warn' : 'bad', text: pub.state === 'ok' ? 'Using the free public RPC. Add RPC_URL in Vercel (a Helius link) for steadier launches.' : `The free public RPC: ${pub.text}` });
  } else {
    checks.push({ id: 'rpc', title: 'Solana RPC', state: !working ? 'bad' : working < used.length ? 'warn' : 'ok',
      text: !working ? 'None of your RPC links answers. See RPC links below.' : `${working} of ${seen.size} link${seen.size === 1 ? '' : 's'} answer${working === 1 ? 's' : ''}. When one runs out, calls move to the next by themselves.` });
  }

  const st = status(codeError, set);
  checks.push({
    id: 'launch', title: 'Launching', state: st.launch ? 'ok' : 'bad',
    text: st.launch ? (set.open ? 'Open to everyone.' : `Only ${set.allowed.length === 1 ? 'one wallet' : `${set.allowed.length} wallets`} can launch.`)
      : !set.open && !set.allowed.length && st.reason === 'Launching isn’t open yet.' ? 'Closed. Choose who can launch below.' : st.reason,
  });

  /* holder payouts: the bot on Railway reports to reg/payouts.json after every round (and at least hourly) */
  let report = null;
  if (!storeError) { try { report = (await readJson(PAYOUTS)).data; } catch { /* shown as no report */ } }
  const age = report && report.at ? Math.round((Date.now() - report.at) / 60_000) : null;
  const wallet = report && report.wallet ? ` Paying from ${report.wallet.slice(0, 4)}…${report.wallet.slice(-4)}.` : '';
  checks.push(set.payouts === 'off'
    ? { id: 'payouts', title: 'Holder payouts', state: 'warn', text: 'Off. The holders’ 40% builds up in each pool until you turn payouts on below.' }
    : !report ? { id: 'payouts', title: 'Holder payouts', state: 'bad', text: 'The payout bot hasn’t reported yet. Set it up on Railway (README → Holder payouts); it reports within an hour.' }
    : age > 75 ? { id: 'payouts', title: 'Holder payouts', state: 'bad', text: `No report from the payout bot for ${age} minutes. Check it on Railway.` }
    : report.error ? { id: 'payouts', title: 'Holder payouts', state: 'bad', text: report.error }
    : set.payouts === 'test' ? { id: 'payouts', title: 'Holder payouts', state: 'warn', text: `Test: every hour the bot works out who it would pay, below, and sends nothing.${wallet}` }
    : { id: 'payouts', title: 'Holder payouts', state: 'ok', text: `On: the holders’ 40% is paid out every hour.${wallet}` });

  let fees = null;
  if (!codeError && !storeError) {
    try { fees = await feesFor(await solana(), coins); }
    catch (e) { fees = { error: `Couldn’t read the pools: ${e.message}` }; }
  }

  let buybacks = null;
  if (!storeError) buybacks = buybackView((await readJson(BUYBACKS).catch(() => ({ data: null }))).data);
  let deposits = null;
  if (!storeError) {
    try { deposits = await depositsView(codeError ? null : await solana()); }
    catch (e) { deposits = { error: `Couldn’t read the deposits: ${e.message}` }; }
  }

  /* the wallets, by job. Only addresses: private keys stay in Vercel and Railway. */
  const bal = a => (a ? rpc('getBalance', [a, { commitment: 'confirmed' }]).then(r => r.value / 1e9).catch(() => null) : Promise.resolve(null));
  const t = String(process.env.RESET_TREASURY || '').trim(), dk = depositKey(), ownDeposits = !!String(process.env.PROPOSALS_KEY || '').trim();
  const hk = deployKey(), deployBad = !hk && !!String(process.env.RESET_DEPLOY_KEY || '').trim();
  const roles = [
    { id: 'launch', title: 'Launch wallet', env: 'RESET_KEY', where: 'Vercel and Railway', address: k ? k.address : null,
      text: !k ? 'Not set.' : 'Co-signs every launch and is each pool’s fee claimer: your share and the holders’ share both wait in the pool until claimed. Pays the small fees, so keep about 0.1 SOL in it.' },
    { id: 'fees', title: 'Your 10%', env: 'RESET_TREASURY', where: 'Vercel and Railway (address only)', address: treasuryAddress(),
      text: isAddress(t) ? 'Where your share goes when you press Claim, and the block0 tax.' : 'RESET_TREASURY isn’t set, so your share stays in the launch wallet.' },
    { id: 'holders', title: 'Holder payouts', env: 'PAYOUT_KEY', where: 'Railway', address: (report && report.wallet) || null,
      text: report && report.wallet ? 'The bot claims the holders’ share into this wallet and pays holders from it. Address from the bot’s last report.' : 'Shows once the bot on Railway reports.' },
    { id: 'proposals', title: 'Proposals', env: 'PROPOSALS_KEY', where: 'Vercel', address: dk ? dk.address : null,
      text: !dk ? (ownDeposits ? 'PROPOSALS_KEY in Vercel isn’t a valid private key.' : 'Not set.') : `${ownDeposits ? 'Holds' : 'PROPOSALS_KEY isn’t set, so the launch wallet holds'} proposal deposits and sends them back.${deposits && !deposits.error && BigInt(deposits.held || 0) > 0n ? ` ${(Number(deposits.held) / 1e9).toFixed(3)} SOL of it is deposits.` : ''}` },
    hk ? { id: 'deployer', title: '$RESET deployer', env: 'RESET_DEPLOY_KEY', where: 'Vercel', address: hk.address,
      text: 'The wallet $RESET is launched from. Its key lets you claim $RESET’s creator fees under $RESET below; they stay in this wallet.' }
      : { id: 'deployer', title: '$RESET deployer', env: '', where: 'set below (address only)', address: set.houseDev || null,
        text: deployBad ? 'RESET_DEPLOY_KEY in Vercel isn’t a valid private key.' : set.houseDev ? 'The wallet that launches $RESET. Add its key as RESET_DEPLOY_KEY in Vercel to claim its fees here.' : 'Paste it below, or add its key as RESET_DEPLOY_KEY in Vercel.' },
  ];
  const wallets = await Promise.all(roles.map(async r => ({ ...r, sol: await bal(r.address) })));

  /* $RESET's own pool: what its creator side holds, for the deployer to claim */
  let house = null;
  if (set.houseMint) {
    try {
      const hf = await houseFees(await solana(), set.houseMint, coins);
      house = hf ? { ...hf, deployer: hk ? hk.address : null } : { missing: true };
    } catch (e) { house = { error: `Couldn’t read $RESET’s pool: ${e.message}` }; }
  }

  const hidden = new Set(set.hidden);
  return {
    wallets, rpcs, house,
    checks, fees, deposits, buybacks,
    payouts: { mode: set.payouts, report: report && { at: report.at, mode: report.mode, wallet: report.wallet, walletLamports: report.walletLamports, books: report.books, error: report.error || '', lastRoundAt: report.lastRoundAt || 0,
      coins: Object.entries(report.coins || {}).map(([mint, c]) => ({ mint, symbol: c.symbol, paid: c.paid, waiting: String(BigInt(c.owed || 0) + BigInt(c.pot || 0)), sending: c.sending || 0, error: c.error || '', quiet: !!c.quiet, preview: c.preview || null, last: (c.recent || [])[0] || null }))
        .sort((x, y) => (!!y.error - !!x.error) || (x.quiet - y.quiet) || (BigInt(y.paid || 0) > BigInt(x.paid || 0) ? 1 : BigInt(y.paid || 0) < BigInt(x.paid || 0) ? -1 : 0)) } },   // problems first, then the coins paying most
    settings: { open: set.open, allowed: set.allowed, houseMint: set.houseMint, from: set.from, depositSol: set.depositSol, houseDev: set.houseDev, resetAt: set.resetAt },
    coins: coins.map(c => ({ mint: c.mint, name: c.name, symbol: c.symbol, image: c.image, createdAt: c.createdAt, dev: c.dev, hidden: hidden.has(c.mint) })),
    server: { node: process.version, commit: String(process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7) },
  };
}

export default route(async (req, res) => {
  const ready = !!process.env.ADMIN_PASSWORD;
  if (req.method === 'GET') {
    if (!validSession(cookieOf(req))) return send(res, 401, { error: 'Log in.', ready });
    return send(res, 200, await overview());
  }
  if (req.method !== 'POST') throw new HttpError(405, 'Use GET or POST.');
  const b = await readBody(req);

  if (b.action === 'login') {
    if (!ready) throw new HttpError(503, 'Add ADMIN_PASSWORD in Vercel, then redeploy.');
    const now = Date.now(), from = whereFrom(req), r = tries.get(from);
    if (r && now - r.since < TRY_WINDOW && r.n >= MAX_TRIES) throw new HttpError(429, 'Too many tries. Wait 15 minutes, then try again.');
    if (!passwordOk(b.password)) {
      if (!r || now - r.since >= TRY_WINDOW) tries.set(from, { n: 1, since: now }); else r.n++;
      await new Promise(ok => setTimeout(ok, 400));
      throw new HttpError(401, 'That password isn’t right.');
    }
    tries.delete(from);
    setCookie(res, makeSession(now), HOURS * 3600);
    return send(res, 200, await overview());
  }
  if (b.action === 'logout') { setCookie(res, '', 0); return send(res, 200, { ok: true }); }

  if (!validSession(cookieOf(req))) throw new HttpError(401, 'You were logged out. Log in again.');

  if (b.action === 'launches') {
    const open = b.open === true, allowed = parseWallets(b.allowed);
    await saveSettings(s => ({ ...s, open, allowed }), open ? 'Admin: launching open to everyone' : `Admin: launching for ${allowed.length} wallet(s)`);
  } else if (b.action === 'house') {
    const m = String(b.houseMint || '').trim();
    if (m && !isAddress(m)) throw new HttpError(400, 'That isn’t a coin address.');
    await saveSettings(s => ({ ...s, houseMint: m }), m ? 'Admin: $RESET CA set' : 'Admin: $RESET CA cleared');
  } else if (b.action === 'hide') {
    const m = String(b.mint || '');
    if (!isAddress(m)) throw new HttpError(400, 'That isn’t a coin address.');
    const hide = b.hidden === true;
    await saveSettings(s => {
      const list = new Set(Array.isArray(s.hidden) ? s.hidden : []);
      if (hide) list.add(m); else list.delete(m);
      return { ...s, hidden: [...list] };
    }, hide ? `Admin: hid ${m}` : `Admin: showed ${m} again`);
  } else if (b.action === 'payouts') {
    const mode = String(b.mode || '');
    if (!['off', 'test', 'on'].includes(mode)) throw new HttpError(400, 'Pick Off, Test or On.');
    await saveSettings(s => ({ ...s, payouts: mode }), `Admin: holder payouts ${mode}`);
  } else if (b.action === 'buyback-add') {
    const sigs = [...new Set((Array.isArray(b.sigs) ? b.sigs : String(b.sigs || '').split(/[\s,]+/)).map(x => String(x).trim().replace(/^https?:\/\/\S*\/tx\//, '').replace(/[?#].*$/, '')).filter(Boolean))];
    if (!sigs.length) throw new HttpError(400, 'Paste the transaction (or the buy and the burn).');
    if (sigs.length > 4) throw new HttpError(400, 'At most four transactions per buyback.');
    if (sigs.some(x => !TX_SIG.test(x))) throw new HttpError(400, 'That isn’t a transaction signature (or a Solscan link to one).');
    const mint = (await settings()).houseMint;
    if (!mint) throw new HttpError(409, 'Set $RESET’s CA above first.');
    const have = ((await readJson(BUYBACKS)).data || {}).list || [];
    if (sigs.some(x => have.some(y => y.sigs.includes(x)))) throw new HttpError(409, 'That transaction is already logged.');
    const bb = await makeBuyback(sigs, mint);
    await update(BUYBACKS, cur => {
      const list = (cur && cur.list) || [];
      if (sigs.some(x => list.some(y => y.sigs.includes(x)))) throw new HttpError(409, 'That transaction is already logged.');
      return { list: [bb, ...list].slice(0, 1000) };
    }, `Buyback logged: ${bb.burned} raw $RESET burned`);
    return send(res, 200, { ...(await overview()), added: bb });
  } else if (b.action === 'buyback-remove') {
    const id = String(b.id || '');
    await update(BUYBACKS, cur => {
      const list = (cur && cur.list) || [];
      if (!list.some(x => x.id === id)) return undefined;
      return { list: list.filter(x => x.id !== id) };
    }, `Buyback ${id} taken off the list`);
    return send(res, 200, await overview());
  } else if (b.action === 'refund') {
    const m = String(b.mint || ''), id = String(b.id || '');
    const S = await solana();
    if (!S.authority()) throw new HttpError(503, 'Add RESET_KEY in Vercel first.');
    const coin = await stakeCoin(m);
    const p = await findProp(m, id);
    if (!p || !p.deposit) throw new HttpError(404, 'That proposal has no deposit.');
    if (!closed(statusOf(p))) throw new HttpError(409, 'That proposal is still waiting for the dev. Its deposit goes back once it closes.');
    const d = await refund(S, coin, p, p.deposit.why || 'admin', { waitMs: 20_000 });
    return send(res, 200, { ...(await overview()), refunded: d ? d.state : null });
  } else if (b.action === 'deposit') {
    const v = Number(b.sol);
    if (!(v >= 0.001 && v <= 1000)) throw new HttpError(400, 'Pick an amount from 0.001 to 1000 SOL.');
    const sol = Math.round(v * 1e9) / 1e9;
    await saveSettings(s => ({ ...s, depositSol: sol }), `Admin: proposal deposit ${sol} SOL`);
  } else if (b.action === 'houseDev') {
    const a = String(b.address || '').trim();
    if (a && !isAddress(a)) throw new HttpError(400, 'That isn’t a wallet address.');
    await saveSettings(s => ({ ...s, houseDev: a }), a ? 'Admin: $RESET deployer set' : 'Admin: $RESET deployer cleared');
  } else if (b.action === 'claimHouse') {
    const set = await settings();
    if (!set.houseMint) throw new HttpError(409, 'Set $RESET’s CA first.');
    const { data } = await readJson(INDEX);
    let r;
    try { r = await claimHouseCreator(await solana(), set.houseMint, (data && data.coins) || []); }
    catch (e) { throw e instanceof HttpError ? e : new HttpError(e.status || 502, e.message); }
    return send(res, 200, { ...(await overview()), claimedHouse: r });
  } else if (b.action === 'resetAll') {
    if (b.confirm !== 'RESET') throw new HttpError(400, 'Type RESET to confirm.');
    const r = await resetAll();
    return send(res, 200, { ...(await overview()), reset: r });
  } else if (b.action === 'claimHolders') {
    // one coin (mint) or every coin; pct of the holders' share; to: any wallet ('' = RESET_TREASURY)
    const mint = String(b.mint || '');
    if (mint && !isAddress(mint)) throw new HttpError(400, 'That coin address isn’t valid.');
    const r = await runClaims({ kind: 'holders', only: mint, skip: b.skip, pct: b.pct == null ? 100 : b.pct, to: String(b.to || '').trim() });
    return send(res, 200, { ...(await overview()), run: r });
  } else if (b.action === 'claim') {
    const r = await runClaims({ kind: 'yours', skip: b.skip });
    return send(res, 200, { ...(await overview()), run: r });
  } else throw new HttpError(400, 'Unknown action.');

  return send(res, 200, await overview());
}, { cors: false });
