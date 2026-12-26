// Run with node --test scripts/check-home.cjs after building the production bundle.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('@playwright/test');

async function openHomepageContext(t) {
  const root = path.resolve(process.env.BUILD_PATH || 'build');
  const browser = await chromium.launch({channel: 'chrome'});
  t.after(() => browser.close());
  const ctx = await browser.newContext({viewport: {width: 1420, height: 880}, serviceWorkers: 'block'});
  const origin = 'http://127.0.0.1:3380';
  let documents = 0;
  await ctx.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const doc = route.request().isNavigationRequest();
    if (doc) documents++;
    return route.fulfill({path: path.join(root, doc ? 'index.html' : url.pathname)});
  });
  return {ctx, origin, documentCount: () => documents};
}

test('homepage keeps its first mount while auth and Google Translate initialize', async t => {
  const {ctx, origin, documentCount} = await openHomepageContext(t);
  await ctx.addInitScript(() => {
    window.homeChanges = [];
    new MutationObserver(records => {
      for (const record of records) {
        if (record.target.id !== 'root') continue;
        for (const node of record.addedNodes) window.homeChanges.push(node.className);
      }
    }).observe(document, {subtree: true, childList: true});
    // The namespace may exist before the constructor is available.
    window.google = {translate: {}};
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  for (const [index, url] of ['/', '/home?store=demo#pricing'].entries()) {
    await page.setViewportSize({width: index ? 390 : 1280, height: 850});
    await page.goto(origin + url);
    await page.locator('nav a').filter({hasText: /Log ?In/}).first().waitFor({state:'attached'});
    assert.equal(await page.locator('#google_translate_element').count(), 1);
    await page.evaluate(() => {
      window.initCount = 0;
      window.google.translate.TranslateElement = function (options, id) {
        window.initCount++;
        document.getElementById(id).appendChild(document.createElement('select'));
      };
      window.eatifyHomeTranslateReady();
      window.eatifyHomeTranslateReady();
    });
    await page.setViewportSize({width: index ? 1280 : 390, height: 850});
    if (!index) await page.getByRole('button', {name: 'Open menu'}).click();
    await page.locator('#google_translate_element select').waitFor();
    assert.equal(await page.evaluate(() => window.initCount), 1);
    assert.deepEqual(await page.evaluate(() => window.homeChanges), ['App']);
    assert.equal(documentCount(), index + 1);
  }
  assert.deepEqual(errors, []);
  await page.goto(origin + '/account');
  await page.locator('#password').waitFor();
  assert.equal(await page.evaluate(() => window.homeChanges.includes('pan-loader')), true);
  assert.equal(await page.locator('#home-translate-script').count(), 0);
});

test('homepage releases the globe and scroll sections when navigating away', async t => {
  const {ctx, origin, documentCount} = await openHomepageContext(t);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(12000);
  const cdp = await ctx.newCDPSession(page);
  await page.addInitScript(() => {
    window.google = {translate: {TranslateElement: function () {}}};
    window.homeProbe = {draws: 0, releases: 0, old: []};
    for (const proto of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
      const draw = proto.drawElements;
      proto.drawElements = function (...args) {
        window.homeProbe.draws++;
        return draw.apply(this, args);
      };
    }
  });
  await page.goto(origin, {waitUntil: 'domcontentloaded'});
  const checkCanvas = async () => {
    await page.waitForFunction(() => {
      const canvas = document.querySelector('canvas');
      return canvas && canvas.width === (innerWidth >= 1280 ? innerWidth / 2 : 320) && canvas.height > 0 &&
        Math.abs(canvas.width - canvas.parentElement.clientWidth) <= 1 &&
        Math.abs(canvas.height - canvas.parentElement.clientHeight) <= 1;
    });
    assert.equal(await page.locator('canvas').count(), 1);
    await page.locator('canvas').evaluate(canvas => {
      canvas.addEventListener('webglcontextlost', () => window.homeProbe.releases++, {once: true});
    });
    const draws = await page.evaluate(() => window.homeProbe.draws);
    await page.waitForFunction(before => window.homeProbe.draws > before, draws);
  };
  await checkCanvas();
  for (const width of [1320, 390, 1420]) {
    await page.setViewportSize({width, height: 880});
    await page.evaluate(() => scrollTo(0, 0));
    await checkCanvas();
  }
  await page.locator('#faq').scrollIntoViewIfNeeded();
  await page.waitForTimeout(600);
  const offscreen = await page.evaluate(() => window.homeProbe.draws);
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(() => window.homeProbe.draws), offscreen);
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForFunction(before => window.homeProbe.draws > before, offscreen);
  for (const path of ['/scan', '/sendmessage']) {
    const releases = await page.evaluate(path => {
      const probe = window.homeProbe;
      probe.old.push(new WeakRef(document.querySelector('#features')));
      const before = probe.releases;
      document.querySelector('a[href="' + path + '"]:not(nav a)').click();
      return before;
    }, path);
    await page.waitForFunction(before => !document.querySelector('canvas') && window.homeProbe.releases > before, releases);
    const stopped = await page.evaluate(() => window.homeProbe.draws);
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => window.homeProbe.draws), stopped);
    await page.goBack();
    await checkCanvas();
  }
  await page.waitForTimeout(1300);
  assert.equal(documentCount(), 1);
  await cdp.send('Runtime.discardConsoleEntries');
  await cdp.send('HeapProfiler.collectGarbage');
  assert.equal(await page.evaluate(() => window.homeProbe.old.filter(ref => ref.deref()).length), 0);
  assert.deepEqual(errors, []);
});
