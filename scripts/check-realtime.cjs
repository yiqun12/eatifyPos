// Run with node --test scripts/check-realtime.cjs after npm ci.
// Use the browser SDK and a local handshake only. No Firebase credentials or network.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {chromium} = require('@playwright/test');
const {buildSync} = require('esbuild');

test('Realtime Database reconnects without adding window listeners', {timeout:30000}, async t => {
  const browser = await chromium.launch({channel:'chrome'});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', route => route.request().url() === 'http://pos.test/'
    ? route.fulfill({contentType:'text/html', body:'<!doctype html>'}) : route.abort());
  await page.goto('http://pos.test/');
  await page.evaluate(() => {
    window.states = [];
    window.WebSocket = class {
      constructor() {
        this.timer = setTimeout(() => {
          this.onopen();
          const data = {ts:Date.now(), v:'5', h:'demo-test.firebaseio.com', s:'local'};
          this.onmessage({data:JSON.stringify({t:'c', d:{t:'h', d:data}})});
        }, 10);
      }
      send() {}
      close() { clearTimeout(this.timer); }
    };
  });
  const bundle = buildSync({bundle:true, write:false, platform:'browser', stdin:{
    resolveDir:process.cwd(),
    contents:`
      import {initializeApp} from 'firebase/app';
      import {forceWebSockets, getDatabase, onValue, ref} from 'firebase/database';
      forceWebSockets();
      const db = getDatabase(initializeApp({databaseURL:'https://demo-test.firebaseio.com'}));
      onValue(ref(db, '.info/connected'), snap => window.states.push(snap.val()));
    `
  }});
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const cdp = await page.context().newCDPSession(page);
  async function count() {
    const {result} = await cdp.send('Runtime.evaluate', {
      expression:'["online","offline"].map(k => getEventListeners(window)[k]?.length || 0)',
      includeCommandLineAPI:true, returnByValue:true
    });
    return result.value;
  }
  const connected = expected => page.waitForFunction(value => window.states.at(-1) === value, expected, {timeout:3000});
  await connected(true);
  const initial = await count();
  assert.ok(initial.every(n => n > 0));
  for (let i = 0; i < 20; i++) {
    await page.context().setOffline(true);
    await connected(false);
    await page.context().setOffline(false);
    await connected(true);
  }
  assert.deepEqual(await count(), initial);
});
