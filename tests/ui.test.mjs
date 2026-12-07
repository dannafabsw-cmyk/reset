/* The pages in a real browser, using the design-preview build (example coins, wallets off): nothing throws, nothing
   scrolls sideways on a phone, and the launch ticket, Explore tabs and coin pages behave. Needs Playwright
   (npm i -D playwright && npx playwright install chromium); skipped when it isn't installed. Run: npm test */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let chromium = null;
try { ({ chromium } = await import('playwright')); } catch {
  for (const dir of [process.env.PLAYWRIGHT_DIR, '/opt/npm-tools/node_modules/'].filter(Boolean)) {
    try { ({ chromium } = createRequire(dir)('playwright')); break; } catch { /* try the next */ }
  }
}

/* the preview build: the static pages with js/config.js set to preview */
function buildPreview() {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'reset-preview-'));
  for (const f of fs.readdirSync(ROOT)) if (f.endsWith('.html')) fs.copyFileSync(path.join(ROOT, f), path.join(out, f));
  fs.cpSync(path.join(ROOT, 'assets'), path.join(out, 'assets'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'js'), path.join(out, 'js'), { recursive: true });
  fs.writeFileSync(path.join(out, 'js/config.js'), "export default { api: '', preview: true, exampleSolUsd: 80 };\n");
  return out;
}
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.png': 'image/png', '.txt': 'text/plain' };
function serve(dir) {
  const srv = http.createServer((req, res) => {
    const p = path.join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!p.startsWith(dir) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.statusCode = 404; return res.end(); }
    res.setHeader('Content-Type', TYPES[path.extname(p)] || 'application/octet-stream');
    fs.createReadStream(p).pipe(res);
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r({ srv, base: `http://127.0.0.1:${srv.address().port}` })));
}
// a tiny PNG for the picture input
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/eL9GtQAAAABJRU5ErkJggg==', 'base64');

test('pages in a browser', { skip: !chromium && 'Playwright isn’t installed' }, async t => {
  const dir = buildPreview();
  const pic = path.join(dir, 'pic.png'); fs.writeFileSync(pic, PNG);
  const { srv, base } = await serve(dir);
  const browser = await chromium.launch();
  const errors = [];
  const open = async (w, h) => {
    const p = await browser.newPage({ viewport: { width: w, height: h } });
    p.on('pageerror', e => errors.push(`${p.url()} ${e}`));
    p.on('console', m => { if (m.type() === 'error') errors.push(`${p.url()} ${m.text()}`); });
    return p;
  };
  try {
    await t.test('home: live table and the $RESET pill without a CA yet', async () => {
      const p = await open(1280, 900);
      await p.goto(base + '/index.html');
      assert.equal(await p.locator('#live tr').count(), 5);
      assert.equal(await p.textContent('#houseCa'), 'CA soon');
      // the board flips one ticker through RESET → THE → META
      assert.equal(await p.getAttribute('#heroFlap', 'aria-label'), 'RESET');
      await p.waitForFunction(() => document.querySelector('#heroFlap').getAttribute('aria-label') === 'THE', null, { timeout: 4000 });
      await p.waitForFunction(() => document.querySelector('#heroFlap').getAttribute('aria-label') === 'META', null, { timeout: 4000 });
      assert.match(await p.textContent('#note'), /The coins and SOL’s price \(\$80\) here are examples/);
      assert.equal(await p.getAttribute('#houseCopy', 'aria-disabled'), 'true');
      await p.click('#houseCopy', { force: true });          // aria-disabled, but it still explains itself
      assert.match(await p.textContent('#note'), /isn’t live yet/);
      // the starting market cap in dollars: 55.92 SOL at the preview's example $80; where the 1% goes, Meteora included
      assert.equal(await p.textContent('#startLive'), '$4.5K');
      const split = p.locator('.split-card .split');
      assert.deepEqual(await split.locator('tbody .nm').allTextContents(), ['Holders', 'Dev', '$RESET buyback & burn', 'Meteora']);
      assert.deepEqual(await split.locator('tbody .sh').allTextContents(), ['40%', '30%', '10%', '20%']);
      assert.deepEqual(await split.locator('tbody .pt').allTextContents(), ['0.40%', '0.30%', '0.10%', '0.20%']);
      assert.equal(await split.locator('.seg').count(), 4);
      assert.match(await split.locator('.split-note').textContent(), /exactly, the dev gets 30\.4% and the burn 9\.6%/);
      assert.equal(await split.locator('.donut-c b').textContent(), '40%');
      await split.locator('tr[data-k="burn"]').hover();
      assert.equal(await split.locator('.donut-c b').textContent(), '10%');
      assert.equal(await split.locator('.donut-c span').textContent(), 'burns $RESET');
      assert.equal(await split.locator('.seg.on').getAttribute('data-k'), 'burn');
    });

    await t.test('launch: the ticket follows the form', async () => {
      const p = await open(1280, 900);
      await p.goto(base + '/launch.html');
      await p.fill('#name', 'Night Train');
      await p.type('#sym', 'night-1');
      assert.equal(await p.inputValue('#sym'), 'NIGHT1');
      assert.equal(await p.textContent('#tkName'), 'Night Train');
      assert.equal(await p.getAttribute('#tkFlap', 'aria-label'), 'NIGHT1');
      await p.setInputFiles('#pic', pic);
      assert.match(await p.textContent('#picN'), /pic\.png/);
      await p.fill('#devBuy', '0.8');
      assert.equal(await p.textContent('#payDev'), '0.8 SOL');
      await p.fill('#devBuy', 'abc');
      assert.match(await p.textContent('#devHint'), /in SOL/);
      assert.match(await p.textContent('#tkMode'), /Holders propose, you approve/);
      assert.equal(await p.textContent('#kvFee'), '1%');
      assert.equal(await p.textContent('#kvOpen'), '$4.5K');
      // the form only asks for what the dev fills in: the coin, links, dev buy. The fixed rules live on How it works.
      assert.deepEqual(await p.locator('form .step-h h2').allTextContents(), ['01 — The coin', '02 — Links', '03 — Dev buy']);
      assert.equal(await p.locator('input[type="radio"]').count(), 0);
      assert.equal(await p.locator('#feeWallet').count(), 0);              // the dev's fees go to the wallet that launches
      assert.doesNotMatch(await p.textContent('form'), /Who can change it|Starting market cap|Trading fee|Fee wallet/);
      assert.equal(await p.textContent('.kv div:has(dt:text-is("Fees to dev")) dd'), '30%');
      // where the 1% goes sits under the ticket, not in the form, and calls the dev "Dev"
      assert.equal(await p.locator('form .split').count(), 0);
      const fees = p.locator('.ticket .tk-fees .split');
      assert.deepEqual(await fees.locator('tbody .nm').allTextContents(), ['Holders', 'Dev', '$RESET buyback & burn', 'Meteora']);
      assert.deepEqual(await fees.locator('tbody .sh').allTextContents(), ['40%', '30%', '10%', '20%']);
      assert.equal(await fees.locator('.pt').count(), 0);
      assert.match(await fees.locator('.split-note').textContent(), /the dev gets 30\.4% and the burn 9\.6%/);
      await fees.locator('tr[data-k="dev"]').hover();
      assert.equal(await fees.locator('.donut-c b').textContent(), '30%');
      assert.equal(await fees.locator('.donut-c span').textContent(), 'to the dev');
      await fees.locator('tr[data-k="meteora"]').hover();
      assert.equal(await fees.locator('.donut-c span').textContent(), 'to Meteora');
      await p.mouse.move(5, 5);
      assert.equal(await fees.locator('.donut-c b').textContent(), '40%');
      // taller than the screen, so the side column sticks by its bottom edge
      const side = await p.evaluate(() => { const a = document.querySelector('.ticket'); return { top: parseFloat(a.style.top), h: a.offsetHeight }; });
      assert.equal(side.top, Math.min(92, 900 - side.h - 16));
      assert.equal(await p.locator('#tg').count(), 0);
      assert.match(await p.textContent('label.field:has(#desc) .lab'), /optional/);
      await p.click('#go');
      assert.match(await p.textContent('#status'), /design preview/);
    });

    await t.test('how it works: everything in one page', async () => {
      const p = await open(1280, 900);
      await p.goto(base + '/how.html');
      assert.equal(await p.textContent('h1'), 'How it works.');
      assert.equal(await p.getAttribute('nav a[href="how.html"]', 'aria-current'), 'page');
      for (const id of ['fees', 'fair', 'changes', 'reset-coin', 'faq']) assert.equal(await p.locator(`#${id}`).count(), 1, id);
      assert.equal(await p.textContent('#fees .big'), 'Holders and the dev both win.');
      assert.deepEqual(await p.locator('#fees tbody .sh').allTextContents(), ['40%', '30%', '10%', '20%']);
      assert.equal(await p.textContent('#startLive'), '$4.5K');
      assert.equal(await p.locator('#changes .spec-row').count(), 4);
      assert.match(await p.textContent('#changes'), /\$250 of the coin within 24 hours/);
      // every page links here
      for (const page of ['index.html', 'launch.html', 'explore.html']) {
        await p.goto(base + '/' + page);
        assert.equal(await p.locator('header nav a[href="how.html"]').count(), 1, page);
      }
    });

    await t.test('explore: tabs and search', async () => {
      const p = await open(1280, 900);
      await p.goto(base + '/explore.html');
      assert.equal(await p.locator('#coins .card').count(), 5);
      await p.click('[data-tab="final"]');
      assert.deepEqual(await p.locator('#coins .card .c-top b').allTextContents(), ['Night Train']);
      await p.click('[data-tab="grad"]');
      assert.deepEqual(await p.locator('#coins .card .c-top b').allTextContents(), ['Late Again']);
      await p.click('[data-tab="new"]');
      await p.fill('#q', '$gap');
      assert.deepEqual(await p.locator('#coins .card .c-top b').allTextContents(), ['Mind the Gap']);
      await p.fill('#q', 'nothing like this');
      assert.equal(await p.isVisible('#empty'), true);
    });

    await t.test('coin pages: proposals, the dev’s call, fees', async () => {
      const p = await open(1280, 900);
      await p.goto(base + '/coin.html#example-1');
      assert.equal(await p.textContent('#name'), 'Night Train');
      assert.equal(await p.locator('#change .prop').count(), 2);                 // ready first, then open
      assert.match(await p.textContent('#change .prop.ready .lbl2'), /Waiting for the dev/);
      assert.equal(await p.locator('#change .prop.ready button').count(), 2);    // approve and reject
      assert.match(await p.textContent('#change .prop:not(.ready) .lbl2'), /\$96 of \$250 backed/);
      assert.match(await p.textContent('#change .hist.closed'), /The dev said no/);
      assert.equal(await p.textContent('#modeV'), 'Holders · $250');
      assert.match(await p.textContent('#hist'), /Vamped by holders, approved by the dev/);
      assert.equal(await p.isVisible('#claim'), true);
      assert.match(await p.textContent('#pay'), /Paid to holders.*Example coin/s);
      await p.goto(base + '/coin.html#example-3'); await p.reload();
      assert.equal(await p.textContent('#name'), 'Late Again');
      assert.match(await p.textContent('#statusL'), /Graduated/);
      assert.equal(await p.locator('#hist li').count(), 3);
      assert.match(await p.textContent('#change h2'), /Proposals/);            // every coin takes proposals
      assert.equal(await p.locator('#change input').count(), 2);               // the CA to vamp and the reason
      assert.match(await p.textContent('#hist'), /Late is the bigger runner/);
    });

    await t.test('coin page: what its holders have been paid', async () => {
      const M = 'So11111111111111111111111111111111111111112';
      const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });   // the Solana libraries can't load here, so no console check
      const crashes = [];
      p.on('pageerror', e => crashes.push(String(e)));
      await p.route('**/js/config.js', r => r.fulfill({ contentType: 'text/javascript', body: "export default { api: '', preview: false };" }));
      let payouts = { on: true, paid: '12300000', next: Date.now() + 25 * 60_000,
        recent: [{ at: Date.now() - 5 * 60_000, wallets: 12, sent: '2100000', sig: '5'.repeat(88) }, { at: Date.now() - 65 * 60_000, wallets: 1, sent: '400000', sig: null }] };
      await p.route('**/api/coins?m=*', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ coin: { mint: M, symbol: 'TEST', name: 'Test coin', mode: 'stake', history: [] }, history: [], payouts }) }));
      await p.route('https://**', r => r.abort());
      await p.goto(base + '/coin.html?m=' + M);
      await p.waitForSelector('#pay:not([hidden])');
      assert.equal(await p.textContent('#pay .claim b'), '0.0123 SOL');
      assert.match(await p.textContent('#pay .hint'), /holding \$20 or more of the coin when the payout runs.*Next payout in about 2[45] min/);
      assert.deepEqual(await p.locator('#pay .rec span').allTextContents(), ['12 wallets · 5m ago', '1 wallet · 1h ago']);
      assert.equal(await p.getAttribute('#pay .rec a', 'href'), 'https://solscan.io/tx/' + '5'.repeat(88));
      assert.equal(await p.textContent('#pay .rec b'), '0.0004 SOL');
      payouts = { on: false, paid: '12300000', next: null, recent: [] };
      await p.reload(); await p.waitForSelector('#pay:not([hidden])');
      assert.match(await p.textContent('#pay .hint'), /paused/);
      payouts = null;
      await p.reload(); await p.waitForSelector('#name:not(:empty)');
      await p.waitForFunction(() => document.querySelector('#name').textContent === 'Test coin');
      assert.equal(await p.isHidden('#pay'), true);
      assert.deepEqual(crashes, []);
      await p.close();
    });

    await t.test('phones: nothing scrolls sideways', async () => {
      const p = await open(375, 800);
      for (const page of ['index.html', 'launch.html', 'explore.html', 'how.html', 'coin.html#example-1']) {
        await p.goto(base + '/' + page); await p.waitForTimeout(150);
        const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.equal(over, 0, `${page} is ${over}px too wide`);
      }
    });

    await t.test('admin: log in, then setup, who can launch and coins', async () => {
      const A = 'So11111111111111111111111111111111111111112';
      for (const [w, h] of [[1280, 900], [375, 800]]) {
        const p = await browser.newPage({ viewport: { width: w, height: h } });   // the 401s below are expected, so no console check
        const crashes = [];
        p.on('pageerror', e => crashes.push(String(e)));
        let authed = false, saved = null, pay = 'test';
        const view = () => ({
          checks: [{ id: 'code', title: 'Server code', state: 'ok', text: 'The Solana and Meteora code loads.' }, { id: 'launch', title: 'Launching', state: saved ? 'ok' : 'bad', text: saved ? 'Only one wallet can launch.' : 'Closed. Choose who can launch below.' }],
          settings: { open: false, allowed: saved || [], houseMint: '', from: { open: saved ? 'panel' : 'vercel', allowed: saved ? 'panel' : 'vercel', houseMint: 'vercel' } },
          coins: [{ mint: A, symbol: 'TEST', name: 'Test coin', createdAt: Date.now(), dev: A, hidden: false }], server: { node: 'v22.0.0' },
          fees: { to: A, toWallet: true, min: 100000, total: '3887713', claimable: 1, log: [],
            coins: [{ mint: A, symbol: 'TEST', inPool: '20086515', forHolders: '16198802', yours: '3887713', claimed: '0' }] },
          payouts: { mode: pay, report: { at: Date.now() - 5 * 60_000, mode: 'test', wallet: A, walletLamports: '15000000', books: '0', error: '', lastRoundAt: 0,
            coins: [{ mint: A, symbol: 'TEST', paid: '0', waiting: '0', sending: 0, error: '', quiet: false, preview: { at: Date.now(), holders: 3, wallets: 3, sending: '16100000' }, last: null }] } },
        });
        await p.route('**/api/admin', r => {
          const q = r.request(), json = (status, body) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
          if (q.method() === 'GET') return authed ? json(200, view()) : json(401, { error: 'Log in.', ready: true });
          const body = JSON.parse(q.postData());
          if (body.action === 'login') { if (body.password !== 'right') return json(401, { error: 'That password isn’t right.' }); authed = true; }
          if (body.action === 'launches') saved = String(body.allowed).split(/\s+/).filter(Boolean);
          if (body.action === 'payouts') pay = body.mode;
          return json(200, view());
        });
        await p.goto(base + '/admin.html');
        await p.waitForSelector('#login:not([hidden])');
        assert.equal(await p.isVisible('#dash'), false);
        await p.fill('#pw', 'wrong'); await p.click('#go');
        await p.waitForFunction(() => /isn’t right/.test(document.querySelector('#loginMsg').textContent));
        await p.fill('#pw', 'right'); await p.click('#go');
        await p.waitForSelector('#dash:not([hidden])');
        assert.equal(await p.locator('#checks li').count(), 2);
        assert.match(await p.textContent('#launchFrom'), /in Vercel say/);
        await p.check('input[name=who][value=list]');
        await p.fill('#allowed', A);
        await p.click('#launches .btn');
        await p.waitForFunction(() => document.querySelector('#launchMsg').textContent === 'Saved.');
        assert.match(await p.textContent('#launchFrom'), /no longer apply/);
        assert.equal(await p.locator('.adm-coin:not(.head-row)').count(), 1);
        assert.equal(await p.textContent('#claimBtn'), 'Claim 0.0039 SOL');
        assert.equal(await p.locator('#feeRows .adm-fee:not(.head-row) .yours').textContent(), '0.0039 SOL');
        assert.equal(await p.isChecked('input[name=pay][value=test]'), true);
        assert.match(await p.textContent('#payWhen'), /Bot reported 5 min ago/);
        assert.match(await p.textContent('#payWallet'), /holds 0\.0150 SOL/);
        assert.equal(await p.textContent('#payRows .adm-fee:not(.head-row) .yours'), '3 wallets · 0.0161 SOL');
        await p.check('input[name=pay][value=on]');
        await p.click('#payMode .btn');
        await p.waitForFunction(() => /^Saved\./.test(document.querySelector('#payMsg').textContent));
        assert.equal(pay, 'on');
        assert.equal(await p.isChecked('input[name=pay][value=on]'), true);
        assert.equal(await p.textContent('#payRows .adm-fee:not(.head-row) .yours'), 'First payout within the hour');
        assert.match(await p.textContent('#feeTo'), /Claims go to your wallet/);
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, `admin is too wide at ${w}px`);
        assert.deepEqual(crashes, []);
        await p.close();
      }
    });

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
