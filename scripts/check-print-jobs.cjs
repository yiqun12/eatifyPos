// node --test scripts/check-print-jobs.cjs
// Exercise real, isolated browser storage without contacting a printer or a store.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('@playwright/test');

test('print jobs survive tab handoff without duplicating a delayed snapshot', { timeout: 60000 }, async t => {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const source = fs.readFileSync(require.resolve('../src/components/forwardPrintJob.js'), 'utf8');
  await context.route('**/*', r => r.fulfill({
    contentType: 'text/html',
    body: '<script type="module">' + source + '\nwindow.submit = forwardPrintJob;</script>',
  }));
  const tab = async () => {
    const page = await context.newPage();
    await page.goto('http://localhost:7891/');
    await page.waitForFunction(() => !!window.submit);
    return page;
  };
  const [a, b, c] = await Promise.all([tab(), tab(), tab()]);
  const send = (page, jobs) => page.evaluate(async ids => {
    const sent = [];
    for (const id of ids) await window.submit(id, () => { sent.push(id); return true; });
    return sent;
  }, jobs);
  const jobs = Array.from({ length: 40 }, (_, n) => 'store/SendToKitchen/' + n);
  const sent = await Promise.all([send(a, jobs), send(b, jobs.slice().reverse()), send(c, jobs)]);
  assert.deepEqual(sent.flat().sort(), jobs.slice().sort());
  await a.close();
  assert.deepEqual(await send(b, jobs), []);
  await b.close();
  await context.setOffline(true);
  const reprint = 'store/SendToKitchen/newDocument';
  await c.evaluate(id => window.submit(id, () => false), reprint);
  assert.deepEqual(await send(c, [reprint]), [reprint]);
  await context.setOffline(false);
  assert.deepEqual(await send(c, [reprint]), []);
  const newTab = await tab();
  const batch = Array.from({ length: 160 }, (_, n) => 'shop/CustomerReceipt/' + n);
  assert.deepEqual(await send(newTab, batch), batch);
  assert.deepEqual(await send(c, batch.slice(-128)), []);
  const saved = await c.evaluate(() => new Promise(resolve => {
    const open = indexedDB.open('eatify-print-jobs');
    open.onsuccess = () => {
      const read = open.result.transaction('jobs').objectStore('jobs').get('recent');
      read.onsuccess = () => resolve(read.result);
      open.result.close();
    };
  }));
  assert.deepEqual(saved, batch.slice(-128));
});
