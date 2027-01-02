// Run with node --test scripts/check-home.cjs after building the production bundle.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('@playwright/test');

async function openHomepageContext(t) {
  const root = path.resolve(process.env.BUILD_PATH || 'build');
  const browser = await chromium.launch({channel: 'chrome'});
  t.after(() => browser.close());
  const ctx = await browser.newContext({locale: 'en-US', viewport: {width: 1420, height: 880}, serviceWorkers: 'block'});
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

test('homepage keeps its first mount through language changes and screen resizing', async t => {
  const {ctx, origin, documentCount} = await openHomepageContext(t);
  await ctx.addInitScript(() => {
    window.homeChanges = [];
    new MutationObserver(records => {
      for (const record of records) {
        if (record.target.id !== 'root') continue;
        for (const node of record.addedNodes) window.homeChanges.push(node.className);
      }
    }).observe(document, {subtree: true, childList: true});
    sessionStorage.setItem('translations', '{corrupt');
    localStorage.setItem('Google-language', 'Chinese');
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  for (const [index, url] of ['/', '/home?store=demo#pricing'].entries()) {
    await page.setViewportSize({width: index ? 390 : 1280, height: 850});
    await page.goto(origin + url);
    await page.locator('nav a').filter({hasText: /Log ?In/}).first().waitFor({state:'attached'});
    const picker = page.locator('select[aria-label*="Language"]:visible');
    if (index) await page.getByRole('button', {name: 'Open menu'}).click();
    await picker.selectOption('zh');
    await page.getByText('现代餐厅', {exact: true}).waitFor();
    assert.equal(await page.locator('html').getAttribute('lang'), 'zh-Hans');
    await page.setViewportSize({width: index ? 1280 : 390, height: 850});
    if (!index) await page.getByRole('button', {name: '打开菜单'}).click();
    assert.equal(await picker.inputValue(), 'zh');
    await picker.selectOption('auto');
    assert.equal(await page.locator('html').getAttribute('lang'), 'en');
    assert.equal(await page.locator('script[src*="translate_a/element.js"]').count(), 0);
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

test('public pages translate in place and keep drafts, code samples and application values', async t => {
  const {ctx, origin, documentCount} = await openHomepageContext(t);
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const picker = page.locator('select[aria-label*="Language"]:visible');
  const see = text => page.getByText(text, {exact: true}).first().waitFor();
  for (const [route, english, chinese] of [
    ['/career', 'Sales Specialist (0026)', '销售专员 (0026)'],
    ['/scan_article', 'From hackathon to real-world implementation', '从编程马拉松到餐厅实际应用'],
    ['/SendMessage', 'Send SMS', '发送短信'],
  ]) {
    await page.goto(origin + route);
    await see(english);
    if (route === '/SendMessage') await page.locator('#message').fill('Draft 123');
    const code = await page.locator('code').allTextContents();
    await picker.selectOption('zh');
    await see(chinese);
    assert.deepEqual(await page.locator('code').allTextContents(), code);
    if (route === '/SendMessage') assert.equal(await page.locator('#message').inputValue(), 'Draft 123');
    await picker.selectOption('auto');
    await see(english);
  }

  await page.goto(origin + '/forgotpassword');
  await page.getByRole('button', {name: 'Confirm'}).click();
  await see('Please enter your email address');
  await page.locator('button[value="zh"]').click();
  await see('请输入邮箱');
  await page.locator('button[value="auto"]').click();

  await page.goto(origin + '/resume');
  const locale = lang => page.evaluate(language => {
    Object.defineProperty(navigator, 'language', {value: language, configurable: true});
    window.dispatchEvent(new Event('languagechange'));
  }, lang);
  await see('Upload Resume');
  await locale('zh-TW');
  await see('上传简历');
  const next = () => page.getByRole('button', {name: '下一步'}).click();
  await next();
  const permit = page.locator('select[name="workAuthorization"]');
  await permit.selectOption({label: '美国公民'});
  assert.equal(await page.locator('input[name="sponsorship"]').count(), 0);
  await locale('en-US');
  await see('Work Authorization');
  assert.equal(await permit.inputValue(), 'US Citizen');
  await locale('zh-HK');
  await next();
  for (const [label, option] of [['选择期望工作状态', '全职'], ['选择职位级别', '初级']]) {
    const placeholder = await page.getByText(label, {exact: true}).getAttribute('id');
    await page.locator('input[aria-describedby~="' + placeholder + '"]').click();
    await page.getByText(option, {exact: true}).click();
  }
  await page.getByPlaceholder('输入职位').fill('Barista');
  await page.getByRole('button', {name: '添加'}).click();
  await see('初级 Barista (全职)');
  await locale('en-US');
  await see('entry Barista (full-time)');
  await locale('zh-CN');
  for (const title of ['个人信息', '教育经历', '选择套餐']) {
    await next();
    await see(title);
  }
  assert.equal(documentCount(), 5);
  assert.deepEqual(errors, []);
});
