import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';

const origin = 'http://127.0.0.1:3444';
const out = new URL('../artifacts/2026-11-09-online-player/', import.meta.url);
await mkdir(out, { recursive: true });
const results = [];
for (const engine of ['chromium', 'webkit']) {
  const browser = await (engine === 'webkit' ? webkit.launch({ headless: true }) : chromium.launch({ channel: 'chrome', headless: true }));
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await context.route('**/*', r => ['127.0.0.1', 'localhost'].includes(new URL(r.request().url()).hostname) ? r.continue() : r.abort());
    const email = `navigation-${engine}-${Date.now()}@example.test`;
    assert.equal((await context.request.post(`${origin}/api/auth/request-code`, { data: { email } })).status(), 202);
    const mail = JSON.parse(await readFile('/tmp/lintin-guest-takeover-20261104/test-mail.json', 'utf8'));
    assert.equal(mail.email, email);
    assert.equal((await context.request.post(`${origin}/api/auth/verify`, { data: { email, code: mail.code } })).status(), 200);
    let authReads = 0, authFailures = 1, expired = false;
    await context.route('**/api/auth/me', async route => {
      authReads++;
      if (expired) return route.fulfill({ status: 401, json: { login_required: true } });
      if (authFailures > 0) { authFailures--; return route.fulfill({ status: 503, json: { detail: 'Simulated identity outage' } }); }
      return route.continue();
    });
    const page = await context.newPage();
    let documents = 0, loginNavigations = 0;
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => {
      if (r.resourceType() === 'document') {
        documents++;
        if (new URL(r.url()).pathname === '/login') loginNavigations++;
      }
    });
    await page.goto(`${origin}/dashboard/episodes/90102`);
    await page.locator('.episode-workspace:not(.episode-workspace-loading)').waitFor();
    assert.equal(authReads, 2, 'one failed identity read followed by a successful retry');
    assert.equal(loginNavigations, 0, 'temporary network errors must not navigate to login');
    assert.equal(documents, 1);
    console.log('PASS', engine, 'initial identity failure recovers in place without login navigation');

    await page.goto(`${origin}/dashboard/episodes/102`);
    await page.getByRole('main').getByRole('button', { name: '播放', exact: true }).click();
    const playing = () => page.waitForFunction(() => {
      const a = document.querySelector('audio'); return a && !a.paused && a.readyState >= 2 && a.duration > 0;
    });
    await playing();
    await page.evaluate(() => { window.__originalAudio = document.querySelector('audio'); });
    const initialDocuments = documents;
    const widths = [];
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.getByRole('link', { name: '首页', exact: true }).click();
      await page.waitForURL('**/dashboard/home');
      await page.goBack();
      await page.waitForURL('**/dashboard/episodes/102');
      await page.locator('.episode-workspace:not(.episode-workspace-loading)').waitFor();
      await playing();
      assert.equal(await page.evaluate(() => document.querySelector('audio') === window.__originalAudio), true);
      assert.equal(documents, initialDocuments, 'internal navigation must not request another document');
      widths.push(width);
    }
    const beforeFocus = authReads;
    await page.evaluate(() => {
      for (let i = 0; i < 8; i++) { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); }
    });
    await page.waitForTimeout(250);
    assert.ok(authReads - beforeFocus <= 1, 'focus/visibility event burst is coalesced');
    authFailures = 1;
    await page.evaluate(() => window.dispatchEvent(new Event('pnlab:session-expired')));
    await page.waitForTimeout(1400);
    await playing();
    assert.equal(await page.evaluate(() => document.querySelector('audio') === window.__originalAudio), true);
    assert.equal(documents, initialDocuments);
    assert.equal(loginNavigations, 0);
    console.log('PASS', engine, 'five widths, internal navigation, focus burst and stale expiry retain the same playing audio');

    // Add through the production podcast-row action, then fail only the list
    // refresh following a successful authoritative advance.
    await page.locator('a[href="/dashboard/podcasts/1"]').first().click();
    const row = page.locator('a[href="/dashboard/episodes/90102"]').first().locator('xpath=ancestor::article');
    await row.getByRole('button', { name: /更多|More/ }).click();
    await page.getByRole('dialog', { name: /节目控制/ }).getByRole('button', { name: /接着播放|Play Next/ }).click();
    await page.waitForFunction(() => !document.querySelector('[role="dialog"][aria-label*="节目控制"]'));
    let advanced = false, failedQueueReads = 0;
    page.on('response', r => { if (new URL(r.url()).pathname === '/api/episodes/102/playback/advance' && r.status() === 200) advanced = true; });
    await context.route(url => url.pathname === '/api/episodes' && url.searchParams.get('state') === 'queued', route => {
      if (advanced) { failedQueueReads++; return route.fulfill({ status: 503, json: { detail: 'Simulated queue-list outage after advance' } }); }
      return route.continue();
    });
    const failedQueueResponse = page.waitForResponse(r => new URL(r.url()).pathname === '/api/episodes'
      && new URL(r.url()).searchParams.get('state') === 'queued' && r.status() === 503);
    await page.evaluate(() => {
      const a = document.querySelector('audio'); window.__ended = 0;
      a.addEventListener('ended', () => window.__ended++);
      a.currentTime = a.duration - .6;
    });
    await page.waitForFunction(() => document.querySelector('audio')?.src.includes('/90102/audio'), null, { timeout: 20000 });
    await playing();
    await failedQueueResponse;
    assert.equal(await page.evaluate(() => window.__ended), 1);
    assert.equal(await page.evaluate(() => document.querySelector('audio') === window.__originalAudio), true);
    assert.ok(failedQueueReads >= 1);
    const queue = await (await context.request.get(`${origin}/api/episodes?state=queued`)).json();
    assert.deepEqual(queue.map(x => x.id), [90102]);
    const media = await page.evaluate(() => { const a = document.querySelector('audio'); return { paused: a.paused, time: a.currentTime, duration: a.duration, readyState: a.readyState }; });
    console.log('PASS', engine, 'natural end plays next even when post-advance queue refresh fails', media);

    expired = true;
    await page.evaluate(() => window.dispatchEvent(new Event('pnlab:session-expired')));
    await page.waitForFunction(() => window.__originalAudio.paused && !window.__originalAudio.getAttribute('src'));
    assert.deepEqual(errors, []);
    results.push({ engine, widths, loginNavigations, initialIdentityRetry: true, noNavigationReload: true,
      staleExpiryKeepsPlayer: true, failedQueueReads, naturalEnded: true, trueExpiryStopsAudio: true, media });
    await context.close();
  } finally { await browser.close(); }
}
await writeFile(new URL('report.json', out), JSON.stringify(results, null, 2));
