import assert from 'node:assert/strict';
import { nativeFixture } from './mobile-episode-fixture.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { createEpisodeRouteCssFixture, createEpisodeRouteCssAudit, installEpisodeRouteCssFixtureRoutes } from './episode-route-css-fixture.mjs';

const folder = new URL('../artifacts/2026-09-27-p2-episode-surface/', import.meta.url);
mkdirSync(folder, { recursive: true });
const baselineOnly = process.argv.includes('--baseline');
const webOrigin = baselineOnly ? 'http://127.0.0.1:3000' : 'http://127.0.0.1:3419';
const mobileOrigin = 'http://127.0.0.1:5174';
const fixture = createEpisodeRouteCssFixture();
const id = fixture.ids.unprocessed;
const detail = fixture.unprocessed;
detail.title = '移动端保留原单集布局与动画的验证节目';
Object.assign(detail.episode, { title: detail.title, podcast_id: 3, podcast_title: '测试播客', episode_image_url: null,
  podcast_image_url: null, published_at: '2026-09-27T00:00:00.000Z', duration_seconds: 600, episode_url: null });
detail.state = { starred: 0, completed: 0, is_read: 0, in_library: 1, queued: 0, play_position_seconds: 42 };
detail.navigation = { previous: { id: id - 1, title: '上一集' }, next: { id: id + 1, title: '下一集' } };
detail.media = { kind: 'audio' };
Object.assign(detail.quality, { can_stream: true, has_audio: false, audio_source: 'remote' });
detail.related = [];
function geometry() {
  const root = document.querySelector('.episode-hero');
  const nodes = [...root.querySelectorAll('*'), root, ...document.querySelector('.episode-primary-actions').querySelectorAll('*')]
    .filter(node => !node.closest('[data-parity-excluded]'));
  return nodes.map(node => {
    const r = node.getBoundingClientRect(), s = getComputedStyle(node);
    return { tag: node.tagName, class: node.getAttribute('class'), x: r.x, y: r.y, width: r.width, height: r.height,
      display: s.display, font: s.font, color: s.color, background: s.backgroundColor, padding: s.padding,
      gap: s.gap, radius: s.borderRadius, border: s.border, transition: s.transition };
  });
}
function compare(actual, expected) {
  assert.equal(actual.length, expected.length);
  let max = 0;
  for (let i = 0; i < actual.length; i++) for (const key of Object.keys(actual[i])) {
    if (typeof actual[i][key] === 'number') { const delta = Math.abs(actual[i][key] - expected[i][key]); max = Math.max(max, delta); assert.ok(delta < 0.6, `${i}.${key}: ${actual[i][key]} vs ${expected[i][key]}`); }
    else assert.equal(actual[i][key], expected[i][key], `${i}.${key}`);
  }
  return max;
}
async function openMenu(page) {
  // Match the pointer state of the preserved baseline's locator.click().
  await page.locator('.episode-actions .more-button').hover();
  const frames = await page.evaluate(async () => {
    document.querySelector('.episode-actions .more-button').click();
    const samples = []; const start = performance.now();
    // Keep sampling through the real end even when the test host misses frames.
    while (performance.now() - start < 2000) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const node = document.querySelector('#episode-action-menu');
      if (node) { const style = getComputedStyle(node); samples.push({ ms: performance.now() - start, opacity: Number(style.opacity), transform: style.transform }); }
      if (samples.length > 1 && samples.at(-1).opacity === 1 && performance.now() - start >= 220) break;
    }
    return samples;
  });
  await page.locator('#episode-action-menu[data-state="open"]').waitFor();
  assert.ok(frames.length > 1);
  assert.equal(frames.at(-1).opacity, 1);
  assert.ok(frames.some(frame => frame.opacity < 1), 'must observe actual More entry motion');
  return frames;
}
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 768, hasTouch: width <= 768 });
    const page = await context.newPage(); const audit = createEpisodeRouteCssAudit();
    await installEpisodeRouteCssFixtureRoutes(page, fixture, audit, webOrigin);
    try {
      await page.goto(`${webOrigin}/dashboard/episodes/${id}`);
      await page.locator('.episode-hero h1').filter({ hasText: detail.title }).waitFor();
      await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(250);
      const resting = await page.evaluate(geometry);
      const webMotion = await openMenu(page); const opened = await page.evaluate(geometry);
      await page.keyboard.press('Escape'); await page.locator('#episode-action-menu').waitFor({ state: 'detached' });
      const baselineFile = new URL(`fixture-web-before-${width}.json`, folder);
      if (baselineOnly) { writeFileSync(baselineFile, JSON.stringify({ resting, opened }, null, 2)); results.push({ width, passed: true, baseline: true }); continue; }
      const prior = JSON.parse(readFileSync(baselineFile));
      const webDelta = Math.max(compare(resting, prior.resting), compare(opened, prior.opened));
      const mobile = await context.newPage(); const errors = []; mobile.on('pageerror', e => errors.push(String(e)));
      await mobile.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      await nativeFixture(mobile, { id, title: detail.title });
      await mobile.goto(`${mobileOrigin}/#/dashboard/episodes/${id}`);
      await mobile.locator('.episode-hero h1').filter({ hasText: detail.title }).waitFor();
      await mobile.evaluate(() => document.fonts.ready); await mobile.waitForTimeout(250);
      const mobileRest = await mobile.evaluate(geometry);
      const restDelta = compare(mobileRest, resting);
      const mobileMotion = await openMenu(mobile);
      // P4 (documented): only the Native consumer passes the More-menu content-management callback. Compare the
      // shared menu with that one item taken out of layout, then restore it; every other node must still match.
      const manage = mobile.getByRole('menuitem', { name: '管理本集内容', exact: true });
      assert.equal(await manage.count(), 1);
      const manageItem = await manage.elementHandle(); // a hidden item leaves the accessibility tree
      await manageItem.evaluate(item => { item.style.display = 'none'; item.dataset.parityExcluded = ''; });
      const menuDelta = compare(await mobile.evaluate(geometry), opened);
      await manageItem.evaluate(item => { item.style.removeProperty('display'); delete item.dataset.parityExcluded; });
      await mobile.keyboard.press('Escape'); await mobile.locator('#episode-action-menu').waitFor({ state: 'detached' });
      assert.equal(await mobile.locator('.more-button').evaluate(n => n === document.activeElement), true);
      const action = async name => { if (width < 1024) { await openMenu(mobile); await mobile.getByRole('menuitem', { name, exact: true }).click(); } else await mobile.getByRole('button', { name, exact: true }).click(); };
      await mobile.evaluate(() => { window.episodeTest.failState = true; });
      await action('收藏'); await mobile.getByRole('alert').filter({ hasText: '状态保存失败' }).waitFor();
      assert.equal(await mobile.locator('.episode-action-star').getAttribute('aria-pressed'), 'false');
      await mobile.evaluate(() => { window.episodeTest.failState = false; });
      await action('收藏'); await mobile.waitForFunction(() => document.querySelector('.episode-action-star').getAttribute('aria-pressed') === 'true');
      await mobile.evaluate(() => { window.episodeTest.delay = 200; });
      if (width < 1024) await openMenu(mobile);
      const beforeWrites = await mobile.evaluate(() => window.episodeTest.calls.filter(c => c.method === 'setEpisodeState').length);
      const complete = width < 1024 ? mobile.getByRole('menuitem', { name: '标记完成', exact: true }) : mobile.locator('.episode-action-complete');
      await complete.evaluate(button => { button.click(); button.click(); });
      await mobile.locator('.episode-completed-meta').waitFor();
      assert.equal(await mobile.evaluate(() => window.episodeTest.calls.filter(c => c.method === 'setEpisodeState').length), beforeWrites + 1);
      await mobile.evaluate(() => { window.episodeTest.delay = 0; });
      // Lists shipped after this matrix: the action opens the shared Add to List dialog over the device lists.
      await action('加入列表'); const picker = mobile.getByRole('dialog').filter({ hasText: '节目收藏' });
      await picker.waitFor(); await mobile.keyboard.press('Escape'); await picker.waitFor({ state: 'detached' });
      await mobile.evaluate(() => { window.episodeTest.failPlay = true; });
      await mobile.locator('.episode-actions .play-button').click(); await mobile.getByRole('alert').filter({ hasText: '播放失败' }).first().waitFor();
      await mobile.evaluate(() => { window.episodeTest.failPlay = false; });
      await mobile.locator('.episode-actions .play-button').click();
      await mobile.waitForFunction(() => document.querySelector('.episode-actions .play-button').textContent.includes('暂停'));
      await mobile.locator('.episode-actions .play-button').click();
      await mobile.waitForFunction(() => document.querySelector('.episode-actions .play-button').textContent.includes('播放'));
      await action('接着播放'); await mobile.locator('.episode-queue-meta').waitFor();
      await mobile.locator('.episode-navigation a').last().click(); await mobile.locator('.episode-hero h1').filter({ hasText: /^下一集$/ }).waitFor();
      await mobile.locator('.episode-topbar-back').click(); await mobile.locator('.episode-hero h1').filter({ hasText: detail.title }).waitFor();
      const safeArea = [];
      for (const inset of [54, 62]) {
        await mobile.evaluate(inset => document.documentElement.style.setProperty('--app-safe-top', `${inset}px`), inset);
        // Share (More menu at every width) reports through the same action notice.
        await openMenu(mobile); await mobile.getByRole('menuitem', { name: '分享', exact: true }).click();
        await mobile.locator('.episode-action-notice').filter({ hasText: '分享面板已打开。' }).waitFor();
        await mobile.waitForFunction(() => document.querySelector('.episode-action-notice')?.getAnimations().every(animation => animation.playState === 'finished'));
        const noticeTop = await mobile.locator('.episode-action-notice').evaluate(node => node.getBoundingClientRect().top);
        assert.equal(noticeTop, inset + (width < 640 ? 20 : 32));
        await mobile.evaluate(inset => {
          document.documentElement.style.setProperty('--app-safe-top', `${inset}px`);
          const spacer = document.createElement('div'); spacer.id = 'scroll-fixture'; spacer.style.height = '2000px';
          document.querySelector('.episode-workspace').append(spacer); window.scrollTo(0, 500);
        }, inset);
        // Scroll and the shared scrim height transition settle asynchronously.
        await mobile.waitForFunction(() => Math.abs(
          document.querySelector('.dashboard-scroll-scrim').getBoundingClientRect().bottom
          - document.querySelector('.episode-primary-actions').getBoundingClientRect().bottom,
        ) < 0.6);
        const bounds = await mobile.evaluate(() => ({ action: document.querySelector('.episode-primary-actions').getBoundingClientRect().top,
          bottom: document.querySelector('.episode-primary-actions').getBoundingClientRect().bottom,
          scrimBottom: document.querySelector('.dashboard-scroll-scrim').getBoundingClientRect().bottom,
          chrome: document.querySelector('.topbar.dashboard-topbar').getBoundingClientRect().bottom }));
        safeArea.push({ inset, noticeTop, ...bounds });
        assert.ok(Math.abs(bounds.scrimBottom - bounds.bottom) < 0.6, `scrim ends at docked actions: ${JSON.stringify(bounds)}`);
        assert.ok(Math.abs(bounds.action - bounds.chrome) < 0.6, `safe top ${inset}: ${JSON.stringify(bounds)}`);
        await mobile.evaluate(() => { document.getElementById('scroll-fixture').remove(); window.scrollTo(0, 0); });
      }
      await mobile.evaluate(() => document.documentElement.style.removeProperty('--app-safe-top'));
      assert.equal(await mobile.locator('audio,video').count(), 0);
      assert.deepEqual(errors, []);
      const calls = await mobile.evaluate(() => window.episodeTest.calls);
      assert.ok(calls.every(c => !['start', 'importFeed', 'startDownload'].includes(c.method)));
      await mobile.screenshot({ path: new URL(`mobile-${width}.png`, folder).pathname });
      results.push({ width, passed: true, nodes: resting.length, webDelta, restDelta, menuDelta, commands: calls.length, safeArea, webMotion, mobileMotion });
      console.log('PASS', width);
    } catch (error) { results.push({ width, passed: false, error: String(error) }); console.error('FAIL', width, error); }
    finally { await context.close(); writeFileSync(new URL(baselineOnly ? 'baseline-report.json' : 'report.json', folder), JSON.stringify(results, null, 2)); }
  }
} finally { await browser.close(); }
if (results.some(r => !r.passed)) process.exitCode = 1;
console.log(JSON.stringify(results));
