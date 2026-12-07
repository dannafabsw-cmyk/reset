/* GET /api/config: the public settings the pages need (no secrets). */
import { route, send } from './_lib/http.js';
import { solana, status, resetKey, treasuryAddress } from './_lib/env.js';
import { RULES, SUPPLY, PUMP_START_SOL, curveParams, maxDevBuyLamports } from './_lib/core.js';
import { solUsd } from './_lib/price.js';
import { settings } from './_lib/settings.js';

let maxDev = null;                                          // the most a dev can buy (4% of the supply), in SOL
export default route(async (req, res) => {
  let libError = '';
  if (maxDev == null) {
    try { const S = await solana(); maxDev = maxDevBuyLamports(S.L, S.client(), curveParams(S.L.d)) / 1e9; }
    catch (e) { libError = e.message || 'The server couldn’t load its Solana code.'; }
  }
  const set = await settings();
  const st = status(libError, set), k = resetKey();
  send(res, 200, {
    ready: st, reason: st.reason,
    authority: k ? k.address : null, treasury: treasuryAddress(),
    rules: { taxPct: RULES.taxBps / 100, devMaxPct: RULES.devMaxPct, feePct: RULES.feeBps / 100, protocolPct: RULES.protocolPct, creatorPct: RULES.creatorPct, holdersPct: RULES.holdersPct, barUsd: RULES.barUsd, windowH: RULES.windowH },
    curve: { supply: SUPPLY, startMcapSol: RULES.startMcapSol, pumpStartSol: Math.round(PUMP_START_SOL * 100) / 100, migrationMcapSol: RULES.migrationMcapSol },
    maxDevBuySol: maxDev,
    solUsd: await solUsd(),
    houseMint: set.houseMint || null,
  }, libError ? 'no-store' : 'public, s-maxage=30');
});
