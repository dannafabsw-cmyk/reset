/* GET /api/config: the public settings the pages need (no secrets). */
import { route, send } from './_lib/http.js';
import { solana, status, resetKey, treasuryAddress } from './_lib/env.js';
import { RULES, SUPPLY, curveParams, maxDevBuyLamports, startMcapSolFor } from './_lib/core.js';
import { solUsd } from './_lib/price.js';
import { settings } from './_lib/settings.js';
import { coinCard } from './_lib/card.js';

const maxDev = new Map();                                   // the most a dev can buy (4% of the supply), in SOL, per starting point
export default route(async (req, res) => {
  let libError = '';
  const [set, sol] = await Promise.all([settings(), solUsd()]);
  const start = startMcapSolFor(sol) || RULES.startMcapSol;  // a $5K start, in SOL at today's price
  if (!maxDev.has(start)) {
    try { const S = await solana(); maxDev.set(start, maxDevBuyLamports(S.L, S.client(), curveParams(S.L.d, RULES.feeBps, start)) / 1e9); }
    catch (e) { libError = e.message || 'The server couldn’t load its Solana code.'; }
  }
  const st = status(libError, set), k = resetKey();
  const house = set.houseMint || null;
  send(res, 200, {
    ready: st, reason: st.reason,
    authority: k ? k.address : null, treasury: treasuryAddress(),
    rules: { taxPct: RULES.taxBps / 100, devMaxPct: RULES.devMaxPct, feePct: RULES.feeBps / 100, protocolPct: RULES.protocolPct, creatorPct: RULES.creatorPct, holdersPct: RULES.holdersPct, depositSol: RULES.depositSol, windowH: RULES.windowH },
    curve: { supply: SUPPLY, startUsd: RULES.startUsd },
    maxDevBuySol: maxDev.get(start) ?? null,
    solUsd: sol,
    houseMint: house,
    houseCoin: house ? await coinCard(house) : null,         // $RESET's ticker and picture, for the pill on the home page
  }, libError ? 'no-store' : 'public, s-maxage=30');
});
