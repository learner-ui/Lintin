import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Loopback-only UI roles. No live account, mail, credits or settings are changed.
const home = JSON.parse(readFileSync('/tmp/lintin-free-preview-20261104/home.json', 'utf8'));
const output = new URL('../artifacts/2026-11-05-guest-home/', import.meta.url);
mkdirSync(output, { recursive: true });
const expected = ['free-preview', 'collections', 'popular-episodes', 'popular-podcasts', 'latest'];
let releaseHome;
let homeGate = Promise.resolve();
const upstream = createServer(async (_request, response) => {
  await homeGate;
  response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(home));
});
upstream.listen(8891, '127.0.0.1');
await once(upstream, 'listening');
const next = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '3445'], {
  cwd: fileURLToPath(new URL('../../../web/', import.meta.url)),
  env: { ...process.env, PNLAB_PREVIEW: '1', NEXT_PUBLIC_PNLAB_HOSTED: '1', PNLAB_API_ORIGIN: 'http://127.0.0.1:8891' }, stdio: ['ignore', 'pipe', 'pipe'],
});
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = [];
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Next did not start')), 15000);
    next.stdout.on('data', chunk => { if (chunk.toString().includes('Ready')) { clearTimeout(timer); resolve(); } });
    next.once('exit', code => { clearTimeout(timer); reject(new Error(`Next exited ${code}`)); });
  });
  for (const width of [320, 390, 768, 1024, 1440]) {
    homeGate = new Promise(resolve => { releaseHome = resolve; });
    let member = false;
    const context = await browser.newContext({ viewport: { width, height: width < 768 ? 844 : 900 }, isMobile: width < 1024, hasTouch: width < 1024 });
    await context.addInitScript(() => localStorage.setItem('shengzhi-home-sections', JSON.stringify(
      ['for-you', 'latest', 'popular-podcasts', 'popular-episodes', 'updates', 'podcasts', 'collections'].map(id => ({ id, visible: id === 'for-you' })),
    )));
    const page = await context.newPage(), errors = [], personalRequests = [];
    page.on('pageerror', error => errors.push(error.message));
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.hostname !== '127.0.0.1') return route.abort();
      if (url.pathname === '/api/auth/me') return route.fulfill({ status: member ? 200 : 401, json: { user: member ? { id: 999999, email: 'ui-fixture@example.test', role: 'member', status: 'active' } : null } });
      if (url.pathname === '/api/public/home') { await homeGate; return route.fulfill({ json: home }); }
      if (url.pathname.startsWith('/api/')) {
        if (!member) personalRequests.push(url.pathname);
        if (url.pathname === '/api/discovery/home') return route.fulfill({ json: home });
        if (url.pathname === '/api/user/credits') return route.fulfill({ json: { credits: { balance: 200, checked_in_today: false } } });
        if (['/api/podcasts', '/api/episodes'].includes(url.pathname)) return route.fulfill({ json: [] });
      }
      return route.continue();
    });
    await page.goto('http://127.0.0.1:3445/dashboard/home', { waitUntil: 'commit' });
    const pending = page.locator('[data-home-loading="true"]');
    await pending.waitFor();
    assert.deepEqual(await pending.locator('[data-home-section]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-home-section'))), expected);
    assert.equal(await pending.locator('[data-home-skeleton]').count(), 5);
    assert.equal(await page.locator('.loading-grid').count(), 0);
    assert.equal(await page.locator('.topbar-actions button, .topbar-actions a').count(), 0);
    if (width < 1024) {
      assert.equal(await page.locator('.mobile-nav a').last().innerText(), '登录');
      assert.equal(new URL(await page.locator('.mobile-nav a').last().getAttribute('href'), 'http://127.0.0.1:3445').pathname, '/login');
    }
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
    });
    await page.screenshot({ path: new URL(`loading-${width}.png`, output).pathname });
    releaseHome();
    await pending.waitFor({ state: 'detached' });
    await page.locator('[data-home-section="free-preview"] a[href="/dashboard/episodes/11126"]').waitFor();
    await page.evaluate(async () => {
      await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
    });
    assert.deepEqual(await page.locator('[data-home-section]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-home-section'))), expected);
    assert.equal(await page.getByRole('button', { name: '自定义首页', exact: true }).count(), 0);
    assert.equal(await page.locator('.topbar-actions button, .topbar-actions a').count(), 0);
    assert.deepEqual(personalRequests, []);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(overflow, 0);
    await page.screenshot({ path: new URL(`ready-${width}.png`, output).pathname });
    if ([390, 1440].includes(width)) {
      member = true;
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: '自定义首页', exact: true }).waitFor();
      await page.locator('[data-home-section="for-you"]').waitFor();
      assert.equal(await page.locator('.topbar-add-content').count(), 1);
      assert.equal(await page.locator('.topbar-feedback').count(), 1);
      if (width === 390) assert.equal(await page.locator('.mobile-nav a').last().innerText(), '我的');
      else assert.equal(await page.locator('.topbar-hotkeys').isVisible(), true);
    }
    assert.deepEqual(errors, []);
    report.push({ width, loadingSections: expected, readySections: expected, overflow, errors });
    writeFileSync(new URL('report.json', output), JSON.stringify(report, null, 2));
    console.log(`PASS ${width}: real Home skeleton, fixed guest order, no top actions, sign-in navigation, member customization`);
    await context.close();
  }
} finally {
  releaseHome?.();
  await browser.close();
  next.kill('SIGTERM');
  await once(next, 'exit');
  upstream.close();
  upstream.closeAllConnections();
}
