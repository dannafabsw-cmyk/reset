/* GET /api/token?m=<mint>   a coin's name, ticker, picture, description and links, for the page of a coin reset didn't
   launch (reset's own launches come from /api/coins). Read from Solana and DexScreener (api/_lib/token.js), and kept at
   Vercel's edge for 10 minutes. */
import { route, send, query, HttpError } from './_lib/http.js';
import { isAddress } from './_lib/env.js';
import { tokenInfo } from './_lib/token.js';

export default route(async (req, res) => {
  if (req.method !== 'GET') throw new HttpError(405, 'Use GET.');
  const m = query(req, 'm');
  if (!isAddress(m)) throw new HttpError(400, 'That isn’t a coin address.');
  const v = await tokenInfo(m);
  send(res, 200, v || { mint: m }, v && v.name ? 'public, s-maxage=600, stale-while-revalidate=86400' : 'public, s-maxage=30');
});
