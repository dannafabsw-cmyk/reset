/* POST /api/meta: stores a coin's picture and info file in this GitHub repo (branch "meta") and returns permanent
   jsDelivr links pinned to the commit. The page has the wallet sign the exact upload first. */
import crypto from 'crypto';
import { route, send, readBody, HttpError, signedPayload } from './_lib/http.js';
import { isAddress, b58decode, gate } from './_lib/env.js';
import { putFile } from './_lib/store.js';
import { LIMIT } from './_lib/core.js';
import { settings } from './_lib/settings.js';

const TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const bytes = s => Buffer.byteLength(String(s || ''), 'utf8');
const decode = s => { if (!isAddress(s)) throw new HttpError(400, 'That wallet address isn’t valid.'); return b58decode(s); };

export default route(async (req, res) => {
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST.');
  const body = await readBody(req);
  const p = signedPayload(body, 'Upload coin info', decode);
  gate(p.wallet, await settings());
  const name = String(p.name || '').trim(), symbol = String(p.symbol || '').trim(), description = String(p.description || '').slice(0, 500);
  if (!name || bytes(name) > LIMIT.name) throw new HttpError(400, 'The name needs 1 to 32 characters.');
  if (!symbol || bytes(symbol) > LIMIT.symbol) throw new HttpError(400, 'The ticker needs 1 to 10 characters.');
  const links = {};
  for (const [k, field] of [['x', 'twitter'], ['web', 'website']]) {
    const v = String((p.links && p.links[k]) || '').trim();
    if (v) links[field] = (/^https?:\/\//i.test(v) ? v : 'https://' + v).slice(0, 200);
  }
  const id = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  let image;
  if (p.image) {
    const ext = TYPES[p.imageType];
    if (!ext) throw new HttpError(400, 'Use a PNG, JPG, WebP or GIF picture.');
    const buf = Buffer.from(String(p.image), 'base64');
    if (!buf.length || buf.length > 3_000_000) throw new HttpError(413, 'The picture has to be under 3 MB.');
    image = await putFile(`coins/${id}.${ext}`, buf.toString('base64'), `Picture for ${symbol}`);
  } else {
    image = String(p.imageUrl || '');
    if (!/^https:\/\/\S{8,300}$/.test(image)) throw new HttpError(400, 'Choose a picture.');
  }
  const info = { name, symbol, description, image, ...links };
  const uri = await putFile(`coins/${id}.json`, Buffer.from(JSON.stringify(info, null, 2)).toString('base64'), `Info for ${symbol}`);
  if (bytes(uri) > LIMIT.uri) throw new HttpError(500, 'The info link came out longer than 200 characters. Use a shorter repo name.');
  send(res, 200, { uri, image });
});
