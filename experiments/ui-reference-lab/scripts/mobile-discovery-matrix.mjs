import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { discoveryNativeFixture, installWebDiscoveryRoutes } from './mobile-discovery-fixture.mjs';
import { compare, contextOptions, layerAnimations, MOBILE, settle, snapshot, startIsolatedWeb, WEB, widths } from './mobile-parity-helpers.mjs';

// Isolated evidence only: Web runs from the current .next-preview build with every /api request answered by the
// Discovery fixture; iOS runs the formal routes with a fake Native transport. Neither is an iOS device or user data.
const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-discovery/', import.meta.url);
mkdirSync(folder, { recursive: true });
const server = startIsolatedWeb();
const paths = { home: '/dashboard/home', episodes: '/dashboard/trending/episodes', podcasts: '/dashboard/trending/podcasts',
  latest: '/dashboard/trending/latest', collections: '/dashboard/collections', collection: '/dashboard/collections/ai-agents-openclaw' };
const url = (side, key) => side === 'web' ? WEB + paths[key] : `${MOBILE}/#${paths[key]}`;

async function parityStates(page, side) {
  const states = {}, motion = {};
  await page.goto(url(side, 'home'));
  await page.locator('.podwise-home-popular-card').first().waitFor();
  states.home = await snapshot(page, '.podwise-home-page');
  await page.getByRole('button', { name: '自定义首页', exact: true }).click();
  await page.locator('.podwise-home-customize-drawer').waitFor();
  motion.customize = await layerAnimations(page, '[role="dialog"], [role="presentation"]');
  states.customize = await snapshot(page, '.podwise-home-page');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.locator('.podwise-home-customize-drawer').waitFor({ state: 'detached' });
  for (const kind of ['episodes', 'podcasts', 'latest']) {
    await page.goto(url(side, kind));
    await page.locator('.discovery-grid a').first().waitFor();
    states[kind] = await snapshot(page, 'main.discovery-page');
  }
  await page.goto(url(side, 'collections'));
  await page.locator('.editorial-collection-card').first().waitFor();
  states.collections = await snapshot(page, 'main.editorial-collections-page');
  await page.goto(url(side, 'collection'));
  await page.locator('.editorial-collection-episode').first().waitFor();
  states.collection = await snapshot(page, 'main.editorial-collection-detail');
  return { states, motion };
}

async function mobileJourney(browser, width) {
  const context = await browser.newContext(contextOptions(width));
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await discoveryNativeFixture(page);
  const calls = (plugin, method) => page.evaluate(([p, m]) => window.discoveryTest.calls.filter(call => call.plugin === p && call.method === m).map(call => call.options), [plugin, method]);
  const texts = selector => page.locator(selector).allTextContents();

  // Home: three independent device sources; My Podcasts shows followed podcasts only.
  await page.goto(url('mobile', 'home'));
  await page.locator('.podwise-home-popular-card').first().waitFor();
  assert.deepEqual(await texts('.podwise-home-podcasts strong'), ['Alpha Morning Brief', 'Beta Deep Dive', 'Gamma Interviews', 'Epsilon Weekly']);
  assert.deepEqual(await texts('.podwise-home-updates h3'), ['关注更新 1', '关注更新 2', '关注更新 3', '关注更新 4', '关注更新 5']);
  assert.equal(await page.locator('.podwise-home-collection-card').count(), 3);
  assert.equal(await page.locator('.podwise-home-latest .podwise-home-popular-card').count(), 4);
  assert.deepEqual(await calls('LintinLibrary', 'listEpisodes'), [{ state: 'updates' }]);
  assert.equal((await calls('LintinDiscovery', 'home')).length, 1);

  // Customize: hide For you, save, persist across reload, then restore.
  const customize = page.getByRole('button', { name: '自定义首页', exact: true });
  await customize.click();
  await page.getByRole('button', { name: '隐藏为你推荐', exact: true }).click();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('.podwise-home-customize-drawer').waitFor({ state: 'detached' });
  assert.equal(await page.locator('[data-home-section="for-you"]').count(), 0);
  await page.reload(); await page.locator('.podwise-home-popular-card').first().waitFor();
  assert.equal(await page.locator('[data-home-section="for-you"]').count(), 0, 'the Home layout preference persists');
  await customize.click();
  await page.getByRole('button', { name: '显示为你推荐', exact: true }).click();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('[data-home-section="for-you"]').waitFor();

  // A finished native metadata refresh re-reads the open Home snapshot.
  const before = (await calls('LintinDiscovery', 'home')).length;
  await page.evaluate(() => window.discoveryTest.emit('discoveryChanged', {}));
  await page.waitForFunction(count => window.discoveryTest.calls.filter(call => call.method === 'home').length > count, before);

  // Return position on hash routes: a Home card records its app route destination.
  await page.locator('.podwise-home-popular-card').first().dispatchEvent('pointerdown', { button: 0 });
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('shengzhi-home-return-position-v2')));
  assert.equal(saved.destination, '/dashboard/episodes/950001');

  // Trending: header link, native limits and language, card routes, return position on the hash route.
  await page.locator('.podwise-home-popular-episodes header a').click();
  await page.waitForFunction(() => location.hash === '#/dashboard/trending/episodes');
  await page.locator('.discovery-episode-card').nth(23).waitFor();
  assert.deepEqual((await calls('LintinDiscovery', 'episodes')).at(-1), { kind: 'popular', limit: 100, language: 'all' });
  assert.equal(await page.locator('.discovery-episode-card').first().getAttribute('href'), '#/dashboard/episodes/950001');
  await page.evaluate(() => { localStorage.setItem('pnlab-preferred-content-language', 'zh'); window.dispatchEvent(new Event('pnlab-content-language-change')); });
  await page.waitForFunction(() => window.discoveryTest.calls.some(call => call.method === 'episodes' && call.options.language === 'zh'));
  await page.evaluate(() => { localStorage.setItem('pnlab-preferred-content-language', 'all'); window.dispatchEvent(new Event('pnlab-content-language-change')); });
  await page.evaluate(() => window.scrollTo(0, 400));
  await page.waitForFunction(() => window.scrollY > 0);
  const scrolled = await page.evaluate(() => window.scrollY);
  await page.locator('.discovery-episode-card').nth(6).dispatchEvent('pointerdown', { button: 0 });
  const position = await page.evaluate(() => JSON.parse(sessionStorage.getItem('shengzhi-discovery-return-position-v1:episodes')));
  assert.equal(position.source, '/dashboard/trending/episodes'); assert.equal(position.destination, '/dashboard/episodes/950007');
  await page.goto(url('mobile', 'home')); await page.locator('.podwise-home-popular-card').first().waitFor();
  await page.goto(url('mobile', 'episodes'));
  await page.waitForFunction(top => Math.abs(window.scrollY - top) < 2, scrolled);
  await page.goto(url('mobile', 'podcasts'));
  await page.locator('.discovery-podcast-card').nth(11).waitFor();
  assert.equal(await page.locator('.discovery-podcast-card').first().getAttribute('href'), '#/dashboard/podcasts/940001');
  await page.goto(url('mobile', 'latest'));
  await page.locator('.discovery-episode-card').nth(3).waitFor();
  assert.deepEqual((await calls('LintinDiscovery', 'episodes')).at(-1), { kind: 'latest', limit: 60, language: 'all' });

  // Collections: index → detail, queue all in order, play, share (and a dismissed sheet stays silent).
  await page.goto(url('mobile', 'home')); await page.locator('.podwise-home-collections header a').click();
  await page.waitForFunction(() => location.hash === '#/dashboard/collections');
  await page.locator('.editorial-collection-card').first().click();
  await page.waitForFunction(() => location.hash === '#/dashboard/collections/ai-agents-openclaw');
  await page.locator('.editorial-collection-episode').nth(4).waitFor();
  await page.getByRole('button', { name: '全部加入队列', exact: true }).click();
  await page.getByText('已将 5 集加入队列。').waitFor();
  assert.deepEqual((await calls('LintinLibrary', 'queueCommand')).map(call => [call.action, call.episodeID]),
    [952001, 952002, 952003, 952004, 952005].map(id => ['end', id]));
  await page.getByRole('button', { name: '播放AI Agent 与 OpenClaw · 第 1 期', exact: true }).click();
  await page.waitForFunction(() => window.discoveryTest.calls.some(call => call.method === 'playEpisode'));
  assert.deepEqual((await calls('LintinLibrary', 'playEpisode')).map(call => call.episodeID), [952001]);
  await page.getByRole('button', { name: '分享合集', exact: true }).click();
  await page.evaluate(() => { window.discoveryTest.shareCompleted = false; });
  await page.getByRole('button', { name: '分享合集', exact: true }).click();
  await page.waitForFunction(() => window.discoveryTest.calls.filter(call => call.method === 'shareCollection').length === 2);
  await page.waitForTimeout(200);
  assert.equal(await page.getByText('暂时无法分享。').count(), 0, 'a dismissed Share Sheet is not an error');
  assert.deepEqual(await calls('LintinDiscovery', 'shareCollection'), [{ id: 'ai-agents-openclaw' }, { id: 'ai-agents-openclaw' }]);
  await page.goto(`${MOBILE}/#/dashboard/collections/missing-topic`);
  await page.getByRole('alert').filter({ hasText: '没有找到这个合集' }).waitFor();

  // Partial failure keeps the other sources and the last discovery snapshot; Retry recovers.
  await page.goto(url('mobile', 'home')); await page.locator('.podwise-home-popular-card').first().waitFor();
  await page.evaluate(() => { window.discoveryTest.failHome = true; window.discoveryTest.emit('discoveryChanged', {}); });
  await page.getByText('部分首页内容暂时不可用，已保留可用内容。').waitFor();
  assert.ok(await page.locator('.podwise-home-popular-card').count() > 0, 'the last snapshot remains visible');
  await page.evaluate(() => { window.discoveryTest.failHome = false; });
  await page.locator('.podwise-home-retry').click();
  await page.getByText('部分首页内容暂时不可用，已保留可用内容。').waitFor({ state: 'detached' });

  const layout = await page.evaluate(() => ({ visual: visualViewport.width, scroll: document.documentElement.scrollWidth }));
  assert.ok(layout.scroll <= width + 1, 'no horizontal overflow');
  assert.deepEqual(await page.evaluate(() => window.discoveryTest.unexpected), []);
  assert.deepEqual(errors, []);
  await settle(page);
  await page.screenshot({ path: new URL(`${width}-mobile-journey.png`, folder).pathname });
  await context.close();
  return { width, layout, passed: true };
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = { parity: [], journey: [] };
try {
  await server.ready();
  for (const width of widths) {
    console.log('Discovery parity', width);
    const pages = {};
    for (const side of ['web', 'mobile']) {
      const context = await browser.newContext(contextOptions(width));
      await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      const page = await context.newPage(), errors = [], forbidden = [];
      page.on('pageerror', error => errors.push(String(error)));
      if (side === 'web') await installWebDiscoveryRoutes(page, forbidden); else await discoveryNativeFixture(page);
      pages[side] = { ...(await parityStates(page, side)), errors, forbidden, context, page };
      await page.goto(url(side, 'home')); await page.locator('.podwise-home-popular-card').first().waitFor(); await settle(page);
      await page.screenshot({ path: new URL(`${width}-${side}.png`, folder).pathname });
    }
    const comparisons = Object.keys(pages.web.states).map(state => compare(`${width}:${state}`, pages.web.states[state], pages.mobile.states[state]));
    const motionDiff = Object.keys(pages.web.motion).filter(key => JSON.stringify(pages.web.motion[key]) !== JSON.stringify(pages.mobile.motion[key]));
    report.parity.push({ width, comparisons, motion: { web: pages.web.motion, mobile: pages.mobile.motion }, motionDiff,
      webErrors: pages.web.errors, mobileErrors: pages.mobile.errors, webForbiddenRequests: pages.web.forbidden,
      mobileUnexpected: await pages.mobile.page.evaluate(() => window.discoveryTest.unexpected) });
    await pages.web.context.close(); await pages.mobile.context.close();
  }
  for (const width of widths) { console.log('Discovery journey', width); report.journey.push(await mobileJourney(browser, width)); }
} finally {
  writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
  console.log(folder.pathname);
  await browser.close(); server.stop();
}
const failures = report.parity.flatMap(entry => [...entry.comparisons.filter(item => item.issueCount), ...entry.motionDiff.map(key => `${entry.width} ${key} motion differs`),
  ...entry.webErrors, ...entry.mobileErrors, ...entry.webForbiddenRequests, ...entry.mobileUnexpected]);
if (failures.length) { console.error(JSON.stringify(failures, null, 2).slice(0, 6000)); process.exitCode = 1; }
