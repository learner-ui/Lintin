import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const fixtures = '/tmp/lintin-free-preview-20261104';
const output = new URL('../artifacts/2026-11-04-episode-navigation/', import.meta.url);
mkdirSync(output, { recursive: true });
const home = JSON.parse(readFileSync(`${fixtures}/home.json`, 'utf8'));
const details = Object.fromEntries([11126, 10732].map(id => [id, readFileSync(`${fixtures}/episodes-${id}.json`, 'utf8')]));
let release;
let gate = Promise.resolve();
let detailRequests = 0;
let failure = false;
const upstream = createServer(async (request, response) => {
  const id = Number(new URL(request.url, 'http://127.0.0.1').pathname.split('/').pop());
  if (details[id]) { detailRequests++; await gate; }
  if (details[id] && failure) {
    response.writeHead(503, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ detail: 'isolated detail outage' }));
    return;
  }
  response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(details[id] || JSON.stringify(home));
});
upstream.listen(8891, '127.0.0.1');
await once(upstream, 'listening');
const cwd = fileURLToPath(new URL('../../../web/', import.meta.url));
const next = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '3445'], {
  cwd, env: { ...process.env, PNLAB_PREVIEW: '1', NEXT_PUBLIC_PNLAB_HOSTED: '1', PNLAB_API_ORIGIN: 'http://127.0.0.1:8891' }, stdio: ['ignore', 'pipe', 'pipe'],
});
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = [];
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Next fixture did not start')), 15000);
    next.stdout.on('data', chunk => { if (chunk.toString().includes('Ready')) { clearTimeout(timer); resolve(); } });
    next.once('exit', code => { clearTimeout(timer); reject(new Error(`Next fixture exited: ${code}`)); });
  });
  for (const width of (process.env.BASELINE ? [390] : [320, 390, 768, 1024, 1440])) {
    gate = new Promise(resolve => { release = resolve; });
    detailRequests = 0;
    const context = await browser.newContext({ viewport: { width, height: width < 768 ? 844 : 900 }, isMobile: width < 1024, hasTouch: width < 1024 });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.hostname !== '127.0.0.1') return route.abort();
      if (url.pathname === '/api/auth/me') return route.fulfill({ status: 401, json: { user: null } });
      if (url.pathname === '/api/public/home') return route.fulfill({ json: home });
      const id = Number(url.pathname.split('/').pop());
      if (url.pathname.startsWith('/api/public/episodes/') && url.pathname.endsWith('/related')) {
        return route.fulfill({ json: [] });
      }
      if (url.pathname.startsWith('/api/public/episodes/') && details[id]) {
        await gate;
        if (failure) return route.fulfill({ status: 503, json: { detail: 'isolated detail outage' } });
        return route.fulfill({ contentType: 'application/json', body: details[id] });
      }
      return route.continue();
    });
    await page.goto('http://127.0.0.1:3445/dashboard/home', { waitUntil: 'domcontentloaded' });
    const link = page.locator('[data-home-section="free-preview"] a[href="/dashboard/episodes/11126"]');
    await link.waitFor();
    const clickedAt = Date.now();
    await link.click({ noWaitAfter: true });
    const navigated = await page.waitForURL('**/dashboard/episodes/11126', { timeout: 1500, waitUntil: 'commit' }).then(() => true, () => false);
    const skeleton = await page.locator('.episode-workspace-loading').waitFor({ state: 'visible', timeout: 750 }).then(() => true, () => false);
    const entry = { width, navigatedBeforeData: navigated, skeletonBeforeData: skeleton, elapsedMs: Date.now() - clickedAt, detailRequests };
    report.push(entry);
    console.log(JSON.stringify(entry));
    if (!process.env.BASELINE) {
      assert.equal(navigated, true, 'navigation must commit without the full episode response');
      assert.equal(skeleton, true, 'existing episode skeleton must show while server data is held');
      const pending = await page.locator('.episode-workspace-loading').getAttribute('aria-busy');
      assert.equal(pending, 'true');
      await page.evaluate(async () => {
        await Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity)
          .map(animation => animation.finished.catch(() => {})));
      });
      const painted = await page.locator('.episode-loading-cover').evaluate(element => ({
        width: element.getBoundingClientRect().width,
        height: element.getBoundingClientRect().height,
        background: getComputedStyle(element).backgroundColor,
        frameOpacity: getComputedStyle(element.closest('.episode-layout')).opacity,
      }));
      assert.ok(painted.width >= 80 && painted.height >= 80);
      assert.notEqual(painted.background, 'rgba(0, 0, 0, 0)');
      assert.equal(painted.frameOpacity, '1');
      entry.skeletonPaintedMs = Date.now() - clickedAt;
      await page.screenshot({ path: new URL(`loading-${width}.png`, output).pathname });
      if (width === 390) {
        // The shared shell stays interactive while a route's data is pending.
        await page.locator('.topbar-back').click();
        await page.waitForURL('**/dashboard/home', { timeout: 1500, waitUntil: 'commit' });
        release();
        await page.waitForTimeout(300);
        assert.equal(new URL(page.url()).pathname, '/dashboard/home', 'old response must not navigate back into the abandoned episode');
      } else {
        release();
        await page.locator('.episode-workspace-loading').waitFor({ state: 'detached' });
        await page.locator('.workspace-content-summary').waitFor();
        assert.equal(await page.locator('.episode-hero h1').textContent(), home.samples[0].title);
        if (width === 1440) {
          failure = true;
          await page.goto('http://127.0.0.1:3445/dashboard/home', { waitUntil: 'domcontentloaded' });
          await page.locator('[data-home-section="free-preview"] a[href="/dashboard/episodes/10732"]').click({ noWaitAfter: true });
          await page.locator('.episode-workspace-loading.is-error [role="alert"]').waitFor();
          assert.equal(new URL(page.url()).pathname, '/dashboard/episodes/10732');
          assert.equal(await page.locator('.episode-workspace-loading').getAttribute('aria-busy'), 'false');
          console.log('PASS detail failure: destination shows an error instead of an endless skeleton');
        }
      }
      assert.deepEqual(errors, []);
    } else release();
    await context.close();
  }
  writeFileSync(process.env.BASELINE ? '/tmp/lintin-episode-loading-before.json' : '/tmp/lintin-episode-loading-after.json', JSON.stringify(report, null, 2));
} finally {
  release?.();
  await browser.close();
  next.kill('SIGTERM');
  await once(next, 'exit');
  upstream.close();
  upstream.closeAllConnections();
}
