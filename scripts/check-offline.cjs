// Run after npm run build. Uses an isolated Chrome profile and no store credentials.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('@playwright/test');

test('offline account navigation, seat iframe resources and interrupted update', {timeout: 90000}, async t => {
  const root = path.resolve(process.env.BUILD_PATH || 'build');
  const types = {'.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.json':'application/json'};
  let broken = false;
  let disconnected = false;
  const server = http.createServer((req, res) => {
    if (disconnected) return res.writeHead(503).end();
    const url = new URL(req.url, 'http://localhost');
    const name = url.pathname === '/account' ? '/index.html' : url.pathname;
    const file = path.resolve(root, '.' + name);
    if (!file.startsWith(root + path.sep) || !fs.statSync(file, {throwIfNoEntry:false})?.isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', types[path.extname(name)] || 'application/octet-stream');
    if (broken && name === '/service-worker.js') {
      const code = fs.readFileSync(file, 'utf8');
      res.end(code.replace('"version":"', '"version":"partial-').replace('"/seat.html":', '"/missing-seat.html":'));
      return;
    }
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({channel:'chrome'});
  t.after(() => browser.close());
  const ctx = await browser.newContext({serviceWorkers:'allow'});
  await ctx.route('**/*', route => new URL(route.request().url()).origin === origin
    ? route.continue() : route.abort());
  const p = await ctx.newPage();
  await p.goto(origin + '/account');
  await p.locator('#password').waitFor();
  await p.waitForFunction(() => navigator.serviceWorker.controller !== null);
  const assets = await p.evaluate(async () => {
    const name = (await caches.keys()).find(k => k.startsWith('eatify-pos-shell-'));
    return (await (await caches.open(name)).keys()).map(r => new URL(r.url).pathname);
  });
  assert(assets.some(a => a.startsWith('/static/js/main.')));
  assert(assets.includes('/seat.html'));
  assert(!assets.some(a => a.includes('firestore') || a.startsWith('/api/')));
  broken = true;
  await p.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    await reg.update();
    const worker = reg.installing;
    if (!worker) throw Error('Expected an installing worker');
    await new Promise(resolve => {
      worker.onstatechange = () => {
        if (worker.state !== 'installing') resolve();
      };
    });
    if (worker.state !== 'redundant' || reg.waiting) throw Error('Incomplete build installed');
  });
  disconnected = true;
  await ctx.setOffline(true);
  assert((await p.reload()).fromServiceWorker());
  await p.locator('#password').waitFor();
  const next = await ctx.newPage();
  await p.close();
  assert((await next.goto(origin + '/account#charts')).fromServiceWorker());
  await next.locator('#password').waitFor();
  for (const file of fs.readdirSync(path.join(root, 'static/media'))) {
    if (!file.endsWith('.map')) assert(assets.includes('/static/media/' + file), file);
  }
  const audio = assets.find(a => a.endsWith('.mp3'));
  const status = await next.evaluate(async name =>
    (await fetch(name, {headers:{Range:'bytes=0-9'}})).status, audio);
  assert.equal(status, 206);
  assert((await next.goto(origin + '/seat.html')).fromServiceWorker());
  assert(await next.evaluate(() => !!(window.fabric && window.jQuery)));
  await next.locator('.table-legend-container').waitFor();
  await next.locator('canvas.upper-canvas').waitFor();
  assert.equal(await next.locator('#slider, #slider-value, .noUi-target').count(), 0);
  assert(!assets.some(name => name.includes('nouislider')));
});
