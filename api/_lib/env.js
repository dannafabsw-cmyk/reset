/* Server settings, all from Vercel environment variables (never from the page):
   RESET_KEY        reset's own wallet, as a private key (base58 like Phantom exports it, or a [1,2,…] array).
                    It co-creates every launch, takes the block0 tax, holds the rename rights on Stake coins and
                    pays the small fees for those steps. Keep a little SOL in it (0.1 is plenty to start).
   RESET_TREASURY   optional: where the block0 tax goes. Defaults to RESET_KEY's own address.
   GITHUB_TOKEN     a GitHub token with Contents: Read and write on this repo (pictures, coin list, proposals).
   GITHUB_REPO      optional "owner/name"; Vercel fills it in when the repo is linked.
   RPC_URL          optional Solana RPC (a Helius or similar link). Defaults to the free publicnode one.
   OPEN             set to 1 to let anyone launch. Until then only ALLOWED_WALLETS can.
   ALLOWED_WALLETS  wallet addresses allowed to launch and upload while OPEN isn't 1, separated by commas.
   HOUSE_MINT       optional: $RESET's address once it's live, for the Explore page.

   This file loads nothing heavy. The Solana and Meteora libraries live in sol.js, and only the routes that build or
   send transactions load them, through solana() below. So the coin list, uploads and the RPC pass-through keep
   working even if those libraries ever fail to load, and when they do, the error says why. */
import crypto from 'crypto';
import { HttpError } from './http.js';

export const RPC_URL = process.env.RPC_URL || 'https://solana-rpc.publicnode.com';

export async function rpc(method, params) {
  const r = await fetch(RPC_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json().catch(() => ({}));
  if (j.error) throw new Error(`RPC ${method}: ${j.error.message}`);
  return j.result;
}

/* the Solana and Meteora libraries (sol.js), loaded the first time a route needs them */
let solP = null;
export function solana() {
  return (solP ||= import('./sol.js').catch(e => {
    solP = null;
    console.error(e);
    const why = String((e && e.message) || e).split('\n')[0].slice(0, 240);
    throw new HttpError(500, `The server couldn’t load its Solana code (${why}).`);
  }));
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58decode(s) {
  let n = 0n;
  for (const ch of s) { const i = B58.indexOf(ch); if (i < 0) throw new Error('bad base58'); n = n * 58n + BigInt(i); }
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n & 255n)); n >>= 8n; }
  for (const ch of s) { if (ch === '1') bytes.unshift(0); else break; }
  return Uint8Array.from(bytes);
}
export function b58encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = '1' + s; else break; }
  return s;
}

/* A Solana address: base58 for exactly 32 bytes (the same test @solana/web3.js's PublicKey makes). */
export const isAddress = s => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s) && (() => { try { return b58decode(s).length === 32; } catch { return false; } })();

/* reset's wallet from RESET_KEY, checked the way Keypair.fromSecretKey checks it: a 64-byte key is the 32-byte seed
   followed by the public key, and the seed has to produce that public key. Returns { secret, address } or null. */
export function parseKey(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  try {
    const bytes = s.startsWith('[') ? Uint8Array.from(JSON.parse(s)) : b58decode(s);
    if (bytes.length !== 64) return null;
    const priv = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(bytes.subarray(0, 32))]), format: 'der', type: 'pkcs8' });
    const pub = crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32);
    return pub.equals(Buffer.from(bytes.subarray(32))) ? { secret: bytes, address: b58encode(pub) } : null;
  } catch { return null; }
}
let _key = { raw: null, v: null };
export function resetKey() {
  const s = String(process.env.RESET_KEY || '').trim();
  if (_key.raw !== s) _key = { raw: s, v: parseKey(s) };
  return _key.v;
}
/* where the block0 tax goes: RESET_TREASURY, or reset's own wallet */
export function treasuryAddress() {
  const t = String(process.env.RESET_TREASURY || '').trim();
  if (isAddress(t)) return t;
  const k = resetKey();
  return k ? k.address : null;
}

/* Who can launch and $RESET's CA, as set in Vercel. The admin panel can replace each of these (settings.js); routes
   pass the result in as `set`. */
export const allowedWallets = () => String(process.env.ALLOWED_WALLETS || '').split(/[\s,]+/).filter(Boolean);
export function envSettings() {
  const house = String(process.env.HOUSE_MINT || '').trim();
  return { open: process.env.OPEN === '1', allowed: allowedWallets(), houseMint: isAddress(house) ? house : '', hidden: [] };
}

/* what's set up. libError: why the Solana code didn't load, if it didn't (config.js passes it in) */
export function status(libError = '', set = envSettings()) {
  const reasons = [];
  if (libError) reasons.push(libError);
  if (!resetKey()) reasons.push(String(process.env.RESET_KEY || '').trim() ? 'RESET_KEY in Vercel isn’t a valid private key. Paste the key exactly as Phantom exports it, then redeploy.' : 'Add RESET_KEY (reset’s wallet private key) in Vercel, then redeploy.');
  if (!process.env.GITHUB_TOKEN) reasons.push('Add GITHUB_TOKEN in Vercel, then redeploy.');
  if (!set.open && !set.allowed.length) reasons.push('Launching isn’t open yet.');
  const keys = !!resetKey() && !!process.env.GITHUB_TOKEN && !libError;
  return { launch: !reasons.length, stake: keys, storage: !!process.env.GITHUB_TOKEN, open: set.open, reason: reasons[0] || '' };
}
export function gate(wallet, set = envSettings()) {
  if (set.open) return;
  if (!set.allowed.length) throw new HttpError(503, 'Launching is closed for now.');
  if (!set.allowed.includes(String(wallet))) throw new HttpError(403, 'Launching isn’t open to everyone yet.');
}

/* how much of a coin a wallet holds right now, in raw units (6 decimals) */
export async function balanceOf(owner, mint) {
  const r = await rpc('getTokenAccountsByOwner', [String(owner), { mint: String(mint) }, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
  return (r && r.value || []).reduce((a, x) => a + BigInt(x.account.data.parsed.info.tokenAmount.amount), 0n);
}
