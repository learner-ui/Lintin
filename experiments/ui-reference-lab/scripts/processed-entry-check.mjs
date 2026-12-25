import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';

// Isolated localhost regression. Only synthetic login mail and real sample audio;
// unlock outcomes are injected, so no credits or provider work are purchased.
const origin = 'http://127.0.0.1:3444';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const out = new URL('../artifacts/2026-11-11-processing-entry/', import.meta.url);
await mkdir(out, { recursive: true });
const results = [];
for (const engine of ['chromium', 'webkit']) {
  const browser = engine === 'webkit' ? await webkit.launch({ headless: true }) : await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    await context.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
    const email = `processed-entry-${engine}-${Date.now()}@example.test`;
    const sent = await context.request.post(`${origin}/api/auth/request-code`, { data: { email } });
    assert.equal(sent.status(), 202, await sent.text());
    const mail = JSON.parse(await readFile('/tmp/lintin-guest-takeover-20261104/test-mail.json', 'utf8'));
    assert.equal(mail.email, email);
    assert.equal((await context.request.post(`${origin}/api/auth/verify`, { data: { email, code: mail.code } })).status(), 200);
    const response = await context.request.get(`${origin}/api/episodes/102?include_related=false`);
    assert.equal(response.status(), 200);
    const readable = await response.json();
    assert.ok(readable.quality.workspace_ready && readable.sentences.length);
    const locked = JSON.parse(execFileSync(`${root}.venv/bin/python`, ['-c',
      'import sys,json; from podcast_news_lab.episodes.detail_service import _without_processed_content; d=_without_processed_content(json.load(sys.stdin)); d["access"]={"locked":True,"unlock_cost":3}; print(json.dumps(d))'],
    { cwd: root, input: JSON.stringify(readable), encoding: 'utf8' }));
    for (const width of [320, 390, 768, 1024, 1440]) {
      const page = await context.newPage();
      await page.setViewportSize({ width, height: 900 });
      let unlocked = false, unlockCalls = 0, translationCalls = 0, blockedReads = 0, documents = 0;
      let releaseDetail;
      const detailGate = new Promise(resolve => { releaseDetail = resolve; });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => { if (request.resourceType() === 'document') documents++; });
      await page.route(url => url.pathname === '/api/episodes/102', async route => {
        await detailGate;
        await route.fulfill({ json: unlocked ? readable : locked });
      });
      await page.route('**/api/episodes/102/processing', route => route.fulfill({ json: null }));
      await page.route('**/api/episodes/102/translations', route => {
        translationCalls++;
        if (!unlocked) { blockedReads++; return route.fulfill({ status: 402, json: { detail: '这期节目已有人处理完成，解锁后才能使用。', unlock_required: true } }); }
        return route.fulfill({ json: [] });
      });
      await page.route('**/api/episodes/102/unlock', async route => {
        unlockCalls++;
        // Leave time for a second click before the first response arrives.
        await new Promise(resolve => setTimeout(resolve, 200));
        if (width === 320 && unlockCalls === 1) return route.fulfill({ status: 503, json: { detail: '测试：解锁服务暂时不可用' } });
        unlocked = true;
        return route.fulfill({ json: { charged: 3 } });
      });
      await page.addInitScript(() => {
        window.entryObservations = [];
        new MutationObserver(() => {
          const layout = document.querySelector('.episode-layout');
          const value = { loading: !!document.querySelector('.episode-workspace-loading'), error: !!document.querySelector('.episode-action-notice.is-error'), width: Math.round(layout?.getBoundingClientRect().width ?? 0) };
          const previous = window.entryObservations.at(-1);
          if (JSON.stringify(previous) !== JSON.stringify(value)) window.entryObservations.push(value);
        }).observe(document, { subtree: true, childList: true, attributes: true });
      });
      await page.goto(`${origin}/dashboard/episodes/102`);
      await page.locator('.episode-workspace-loading:visible').waitFor();
      assert.equal(await page.locator('.episode-workspace-loading:visible').count(), 1);
      await page.waitForTimeout(300);
      assert.equal(translationCalls, 0, 'unknown access must not request protected translations');
      releaseDetail();
      const unlock = page.getByRole('button', { name: '解锁（3 积分）', exact: true });
      await unlock.waitFor();
      await page.waitForTimeout(250);
      assert.equal(translationCalls, 0, 'locked content must not request translations');
      assert.equal(await page.locator('.episode-action-notice').count(), 0, 'entry must not show a redundant access error');
      const frames = await page.evaluate(() => window.entryObservations);
      assert.ok(frames.every(frame => !frame.error), 'entry must not switch to an error skeleton');
      await page.getByRole('button', { name: '播放', exact: true }).first().click();
      await page.waitForFunction(() => [...document.querySelectorAll('audio')].some(a => !a.paused && a.readyState >= 2 && a.currentTime > 0));
      await page.evaluate(() => { window.entryAudio = [...document.querySelectorAll('audio')].find(a => !a.paused); window.entryDocument = document; window.entryFrame = document.querySelector('.episode-layout'); });
      if (width === 320) {
        await unlock.click();
        await page.getByText('测试：解锁服务暂时不可用', { exact: true }).waitFor();
        assert.equal(documents, 1);
        assert.equal(translationCalls, 0);
        await unlock.waitFor({ state: 'visible' });
      }
      await unlock.dblclick();
      await page.getByRole('tab', { name: '摘要', exact: true }).waitFor();
      await page.waitForFunction(() => document.querySelector('audio')?.readyState >= 2);
      assert.equal(documents, 1, 'unlock must update in place without reloading the document');
      assert.equal(unlockCalls, width === 320 ? 2 : 1, 'rapid clicks must submit only once');
      assert.equal(blockedReads, 0);
      assert.equal(translationCalls, 1, 'read translations once after access is confirmed');
      assert.equal(await page.locator('.episode-action-notice').count(), 0, 'successful retry must clear the previous error');
      const continuity = await page.evaluate(() => ({ document: document === window.entryDocument, frame: document.querySelector('.episode-layout') === window.entryFrame, audio: window.entryAudio.isConnected, playing: !window.entryAudio.paused, time: window.entryAudio.currentTime, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
      assert.ok(continuity.document && continuity.frame && continuity.audio && continuity.playing);
      assert.ok(continuity.overflow <= 1);
      assert.deepEqual(errors, []);
      await page.waitForTimeout(250); // Let the existing content entrance animation settle.
      await page.screenshot({ path: fileURLToPath(new URL(`${engine}-${width}.png`, out)) });
      results.push({ engine, width, documents, unlockCalls, blockedReads, translationCalls, continuity, frames, passed: true });
      await page.close();
      console.log(`PASS ${engine} ${width}: delayed access, no popup, in-place unlock and uninterrupted audio`);
    }
    const guest = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await guest.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
    const guestPage = await guest.newPage();
    let publicTranslationReads = 0;
    const guestErrors = [];
    guestPage.on('pageerror', error => guestErrors.push(error.message));
    guestPage.on('request', request => { if (new URL(request.url()).pathname === '/api/public/episodes/102/translations') publicTranslationReads++; });
    await guestPage.goto(`${origin}/dashboard/episodes/102`);
    await guestPage.getByRole('tab', { name: '摘要', exact: true }).waitFor();
    await guestPage.getByRole('button', { name: '翻译', exact: true }).click();
    await guestPage.getByRole('dialog', { name: '翻译', exact: true }).waitFor();
    assert.equal(publicTranslationReads, 1, 'public sample translations remain available without signing in');
    assert.deepEqual(guestErrors, []);
    assert.equal(await guestPage.locator('.episode-action-notice').count(), 0);
    results.push({ engine, scenario: 'guest-sample-translations', publicTranslationReads, passed: true });
    await guest.close();
  } finally { await context.close(); await browser.close(); }
}
await writeFile(new URL('report.json', out), JSON.stringify(results, null, 2));
