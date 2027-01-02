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
  const ctx = await browser.newContext({serviceWorkers:'allow', locale:'zh-TW'});
  await ctx.route('**/*', route => new URL(route.request().url()).origin === origin
    ? route.continue() : route.abort());
  const p = await ctx.newPage();
  await p.goto(origin + '/account');
  await p.locator('#password').waitFor();
  assert.equal(await p.locator('html').getAttribute('lang'), 'zh-Hans');
  await p.locator('button[value="en"]').click();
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
  assert.equal(await p.locator('html').getAttribute('lang'), 'en');
  await p.locator('button[value="auto"]').click();
  await p.getByText('一次性登录', { exact: true }).waitFor();
  const next = await ctx.newPage();
  await p.close();
  assert((await next.goto(origin + '/account#charts')).fromServiceWorker());
  await next.locator('#password').waitFor();
  assert.equal(await next.locator('html').getAttribute('lang'), 'zh-Hans');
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
    // An order snapshot for the same shop must leave the draft open.
    localStorage.setItem('two-C', '[]');
    window.dispatchEvent(new MessageEvent('message', {source: window, origin: location.origin, data: other}));
    const editing = canvas === before && current_mode === 'admin' && fill('C') === vacant;
    const reset = await show(key) !== before && current_mode === 'customer';
    return {hidden, resized, occupied, moved, paid, changed, zoomed, switched, editing, reset};
  });
  for (const [step, passed] of Object.entries(result)) assert.equal(passed, true, step);
});

test('touch swipes across the seat iframe scroll without opening a table', {timeout: 20000}, async t => {
  const root = path.resolve(process.env.BUILD_PATH || 'build');
  const browser = await chromium.launch({channel:'chrome'});
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport:{width:390, height:480}, isMobile:true, hasTouch:true, deviceScaleFactor:2
  });
  await page.route('http://pos.test/**', route => {
    const name = new URL(route.request().url()).pathname;
    if (name === '/') return route.fulfill({contentType:'text/html', body:`
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <body style="margin:0"><script>
        window.events = [];
        window.onmessage = e => events.push(e.data);
      </script><iframe src="/seat.html" width="390" height="380" style="border:0"></iframe>`});
    return /^\/(seat\.html|pos-assets\/)/.test(name)
      ? route.fulfill({path:path.join(root, name)}) : route.abort();
  });
  await page.goto('http://pos.test/');
  await page.evaluate(() => {
    const key = 'demo_restaurant_seat_arrangement';
    localStorage.setItem(key, JSON.stringify({chair:[], wall:[], table:[
      {type:'rect', tableName:'C', left:98, top:80, width:80, height:80},
      {type:'rect', tableName:'A', left:180, top:80, width:80, height:80},
      {type:'circle', tableName:'B', left:1400, top:516, radius:29}
    ]}));
    document.querySelector('iframe').contentWindow.postMessage(key, '*');
  });
  await page.waitForFunction(() => events.includes('customer mode active'));
  const frame = page.frames()[1];
  const point = name => frame.evaluate(id => {
    const rect = canvas.upperCanvasEl.getBoundingClientRect();
    const center = canvas.getObjects().find(o => o.tableName === id).getCenterPoint();
    return [rect.left + center.x, rect.top + center.y];
  }, name);
  const cdp = await page.context().newCDPSession(page);
  async function swipe([x, y], dx, dy) {
    for (let i = 0; i <= 8; i++) {
      await cdp.send('Input.dispatchTouchEvent', {type:i ? 'touchMove' : 'touchStart',
        touchPoints:[{x:x + dx * i / 8, y:y + dy * i / 8}]});
    }
    await cdp.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
  }
  // Move less than the browser's swipe threshold, across the gap from A to C.
  const [x, y] = await point('A');
  await swipe([x - 37, y], -8, 0);
  // Reproduce the ordering of a tap that arrests momentum without depending
  // on the speed or duration of a particular device's inertial scroll.
  await frame.evaluate(() => {
    const host = document.querySelector('#canvas-container');
    document.addEventListener('touchstart', () => {
      host.dispatchEvent(new Event('scroll'));
      host.addEventListener('touchstart', () => host.dispatchEvent(new Event('scrollend')),
        { once:true, capture:true });
    }, { once:true, capture:true });
  });
  await page.touchscreen.tap(x, y);
  assert.deepEqual(await page.evaluate(() => events), ['customer mode active']);
  await page.touchscreen.tap(x, y);
  await page.waitForFunction(() => events.includes('selected_table A'));
  assert.deepEqual(await page.evaluate(() => events.splice(1)), ['selected_table A']);
  await swipe(await point('A'), -165, 0);
  await frame.waitForFunction(() => document.querySelector('#canvas-container').scrollLeft > 80);
  for (let i = 0; i < 5; i++) await swipe([345, 200], -295, 0);
  await frame.waitForFunction(() => {
    const host = document.querySelector('#canvas-container');
    return host.scrollLeft + host.clientWidth >= host.scrollWidth - 1;
  });
  await frame.evaluate(() => {
    window.stopped = false;
    document.addEventListener('scrollend', () => { window.stopped = true; }, {once:true});
  });
  await swipe([210, 330], 0, -295);
  await frame.waitForFunction(() => window.stopped && canvas.upperCanvasEl.getBoundingClientRect().bottom <= innerHeight);
  assert.deepEqual(await page.evaluate(() => events), ['customer mode active']);
  await page.touchscreen.tap(...await point('B'));
  await page.waitForFunction(() => events.includes('selected_table B'));
  assert.deepEqual(await page.evaluate(() => events), ['customer mode active', 'selected_table B']);
});

test('editing on a phone zooms the visible map without changing the table', {timeout: 20000}, async t => {
  const root = path.resolve(process.env.BUILD_PATH || 'build');
  const browser = await chromium.launch({channel:'chrome'});
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport:{width:390, height:844}, isMobile:true, hasTouch:true, deviceScaleFactor:2
  });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === 'http://pos.test' && /^\/(seat\.html|pos-assets\/)/.test(url.pathname)
      ? route.fulfill({path:path.join(root, url.pathname)}) : route.abort();
  });
  await page.goto('http://pos.test/seat.html');
  await page.evaluate(() => {
    const key = 'shop_restaurant_seat_arrangement';
    localStorage.setItem(key, JSON.stringify({chair:[], wall:[], table:[
      {type:'rect', tableName:'A', width:60, height:60, left:120, top:135}
    ]}));
    window.postMessage(key, location.origin);
  });
  await page.waitForFunction(() => canvas.getObjects('rect').length === 1);
  await page.tap('.admin-mode');
  const view = () => page.evaluate(() => canvas.viewportTransform);
  await page.tap('#zoom-in');
  await page.tap('#zoom-in');
  const zoomed = await view();
  assert(Math.abs(195 * zoomed[0] + zoomed[4] - 195) < 1);
  await page.tap('#reset-zoom');

  const y = await page.evaluate(() => canvas.upperCanvasEl.getBoundingClientRect().top + 165);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, ...xs) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints:xs.map((x, id) => ({id, x, y}))
  });
  await touch('touchStart', 150);
  await touch('touchMove', 165);
  await touch('touchStart', 165, 255);
  await touch('touchMove', 120, 300);
  await touch('touchEnd', 120);
  await touch('touchMove', 90);
  await touch('touchEnd');
  const pinched = await view();
  assert.equal(pinched[0], 2);
  assert.equal(pinched[4], -210);
  const table = await page.evaluate(() => JSON.parse(serializeLayout()).table[0]);
  assert.deepEqual([table.left, table.top, table.scaleX, table.scaleY], [120, 135, 1, 1]);

  // A fresh single-finger drag still works after the gesture ends.
  await touch('touchStart', 90);
  await touch('touchMove', 150);
  await touch('touchEnd');
  assert.equal(await page.evaluate(() => canvas.getObjects('rect')[0].left), 150);
});

test('late seat saves keep the draft locked and recover an empty viewport', {timeout: 15000}, async t => {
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
  await page.evaluate(() => {
    const key = 'shop_restaurant_seat_arrangement';
    localStorage.setItem(key, JSON.stringify({table:[
      {type:'rect', tableName:'A', width:60, height:60, left:120, top:90}
    ]}));
    window.postMessage(key, location.origin);
  });
  await page.waitForFunction(() => canvas.getObjects('rect').length === 1);
  await page.click('.admin-mode');
  const result = await page.evaluate(() => {
    window.alert = () => {};
    canvas.setViewportTransform([4,0,0,4,-1500,-900]);
    const original = window.setTimeout;
    let timeout;
    window.setTimeout = (fn, delay, ...args) => {
      if (delay === 30000) timeout = fn;
      return original(fn, delay, ...args);
    };
    saveButton.click();
    window.setTimeout = original;
    const {id, layout} = pendingLayout;
    timeout();
    document.querySelector('.customer-mode').click();
    const locked = current_mode === 'admin' && document.body.inert && pendingLayout?.id === id;
    const reply = data => window.dispatchEvent(new MessageEvent('message', {
      source:window, origin:location.origin, data
    }));
    reply({type:'seatLanguage', language:'zh'});
    const localized = saveButton.textContent.includes('仍在保存') &&
      document.querySelector('.rectangle').textContent.includes('添加方桌') &&
      document.body.inert && pendingLayout?.id === id && pendingLayout.layout === layout;
    reply({type:'seatLayoutResult', store, id, cached:false});
    const restoredLabel = saveButton.textContent.includes('保存更改');
    reply({type:'seatLanguage', language:'en'});
    const english = saveButton.textContent.includes('Save Change');
    const confirmed = current_mode === 'customer' && !document.body.inert && !pendingLayout;
    reply({type:'seatLayoutFallback', store, layout});
    const table = canvas.getObjects('rect')[0];
    const box = table.getBoundingRect();
    const view = visibleCanvas();
    return {locked, localized, restoredLabel, english, confirmed, unchanged:table.left === 120 && table.top === 90,
      visible:box.left >= view.left && box.top >= view.top &&
        box.left + box.width <= view.right && box.top + box.height <= view.bottom};
  });
  for (const [step, passed] of Object.entries(result)) assert.equal(passed, true, step);
});
