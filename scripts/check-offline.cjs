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

test('seat board reuses only unchanged customer layouts and refreshes occupancy', {timeout:15000}, async t => {
  const root = path.resolve(process.env.BUILD_PATH || 'build');
  const browser = await chromium.launch({channel:'chrome'});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === 'http://pos.test' && /^\/(seat\.html|pos-assets\/)/.test(url.pathname)
      ? route.fulfill({path:path.join(root, url.pathname)}) : route.abort();
  });
  await page.goto('http://pos.test/seat.html');
  const result = await page.evaluate(async () => {
    const key = 'one_restaurant_seat_arrangement';
    const show = (name = key) => new Promise(resolve => {
      function ready(event) {
        if (event.data !== 'customer mode active') return;
        window.removeEventListener('message', ready);
        resolve(canvas);
      }
      window.addEventListener('message', ready);
      window.postMessage(name, '*');
    });
    const layout = {table:[{type:'rect', tableName:'A', width:60, height:60, left:60, top:60},
      {type:'circle', tableName:'B', radius:25, left:140, top:60}], chair:[], wall:[]};
    const fill = name => canvas.getObjects().find(o => o.tableName === name).item(0).fill;
    localStorage.setItem(key, JSON.stringify(layout));
    const first = await show();
    const vacant = fill('A');
    const table = first.getObjects().find(o => o.tableName === 'A');
    widthEl.value = 0;
    const hidden = await show() === first;
    widthEl.value = 720;
    heightEl.value = 450;
    const resized = await show() === first && first.getObjects().includes(table) &&
      first.getObjects('line').length === 39 && first.getObjects()[0].type === 'line';
    localStorage.setItem('one-A', '[{}]');
    const occupied = await show() === first && fill('A') !== vacant;
    localStorage.removeItem('one-A');
    localStorage.setItem('one-B', '[{}]');
    const moved = await show() === first && fill('A') === vacant && fill('B') !== vacant;
    localStorage.setItem('one-B', '[]');
    const paid = await show() === first && fill('B') === vacant;
    layout.table[0].tableName = 'C';
    localStorage.setItem(key, JSON.stringify(layout));
    const changed = await show() !== first && fill('C') === vacant;
    localStorage.setItem(key + '_viewport_state', JSON.stringify({viewportTransform:[2,0,0,2,0,0], zoom:2}));
    const zoomed = (await show()).getZoom() === 2;
    const other = 'two_restaurant_seat_arrangement';
    localStorage.setItem(other, localStorage.getItem(key));
    localStorage.setItem('two-C', '[{}]');
    const switched = (await show(other)).getZoom() === 1 && fill('C') !== vacant;
    const before = canvas;
    document.querySelector('.admin-mode').click();
    const reset = await show(other) !== before;
    return {hidden, resized, occupied, moved, paid, changed, zoomed, switched, reset};
  });
  for (const [step, passed] of Object.entries(result)) assert.equal(passed, true, step);
});
