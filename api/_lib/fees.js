/* The priority fee for reset's own transactions (a launch, a new config): what the network is paying right now, so a
   launch doesn't sit in line when Solana is busy. Helius's own estimate when the RPC is Helius ("High": above most of
   the recent fees on Meteora's bonding curve program), otherwise the 75th percentile of the recent fees on that
   program. Always between FEE_FLOOR (the old fixed fee) and FEE_CAP, in micro-lamports per compute unit: at the cap,
   a launch's ~300k units cost about 0.001 SOL more. Anything slow or failing falls back to the floor, never an error. */
import { rpc } from './env.js';

const DBC = 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN';
export const FEE_FLOOR = 150_000, FEE_CAP = 3_000_000;

export async function priorityFee({ call = rpc, timeoutMs = 1500 } = {}) {
  const within = v => Math.min(FEE_CAP, Math.max(FEE_FLOOR, Math.round(v)));
  const timed = p => {
    let t;
    return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error('timed out')), timeoutMs); })]).finally(() => clearTimeout(t));
  };
  try {
    const r = await timed(call('getPriorityFeeEstimate', [{ accountKeys: [DBC], options: { priorityLevel: 'High' } }]));
    const v = Number(r && r.priorityFeeEstimate);
    if (Number.isFinite(v) && v >= 0) return within(v);
  } catch { /* not Helius, or slow: the next way */ }
  try {
    const list = await timed(call('getRecentPrioritizationFees', [[DBC]]));
    const fees = (Array.isArray(list) ? list : []).map(x => Number(x && x.prioritizationFee) || 0).sort((a, b) => a - b);
    if (fees.length) return within(fees[Math.min(fees.length - 1, Math.floor(fees.length * 0.75))]);
  } catch { /* fall through */ }
  return FEE_FLOOR;
}
