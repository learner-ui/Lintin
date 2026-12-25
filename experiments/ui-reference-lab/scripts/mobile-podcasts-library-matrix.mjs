import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { libraryPodcastsData, podcastDetailNativeData, podcastNativeFixture } from './mobile-podcast-detail-fixture.mjs';
import { animationTiming, compare, contextOptions, MOBILE, snapshot as snapshotRoot, startIsolatedWeb, WEB, widths } from './mobile-parity-helpers.mjs';

// Library / Podcasts: Web page vs the formal iOS route with identical rows, then an iOS interaction journey.
const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-podcasts-library/', import.meta.url);
mkdirSync(folder, { recursive: true });
const snapshot = page => snapshotRoot(page, '.podcasts-library-page');
const server = startIsolatedWeb();
const titles = page => page.locator('.library-podcast-row h3').allTextContents();

async function installWebRoutes(page, rows, forbidden) {
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'GET' && url.pathname === '/api/podcasts') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) });
    }
    forbidden.push(`${route.request().method()} ${url.pathname}`);
    return route.fulfill({ status: 418, contentType: 'application/json', body: '{"detail":"not in fixture"}' });
  });
}
function nativeData() {
  return { ...podcastDetailNativeData(), libraryPodcasts: libraryPodcastsData().native };
}

async function parityStates(page) {
  const states = {};
  await page.locator('.library-podcast-row').first().waitFor();
  states.following = await snapshot(page);
  await page.getByRole('tab', { name: '收藏', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.library-podcast-row h3')?.textContent === 'Delta Starred Only');
  states.stars = await snapshot(page);
  await page.getByRole('tab', { name: '关注', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.library-podcast-row h3')?.textContent === 'Beta Deep Dive');
  await page.getByRole('combobox', { name: '排序' }).click();
  const selectAnimation = await animationTiming(page, '.library-select-listbox');
  states.sort = await snapshot(page);
  await page.keyboard.press('Escape'); await page.locator('.library-select-listbox').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '更多操作：Beta Deep Dive', exact: true }).click();
  const controlAnimation = await animationTiming(page, '.library-episode-control-layer, .library-episode-control-dialog');
  states.control = await snapshot(page);
  await page.keyboard.press('Escape'); await page.locator('.library-episode-control-layer').waitFor({ state: 'detached' });
  return { states, animations: { selectAnimation, controlAnimation } };
}

async function mobileJourney(browser, width) {
  const context = await browser.newContext(contextOptions(width));
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await podcastNativeFixture(page, nativeData());
  await page.goto(`${MOBILE}/#/dashboard/podcasts`);
  const calls = method => page.evaluate(name => window.podcastTest.calls.filter(call => call.method === name).map(call => call.options), method);
  await page.locator('.library-podcast-row').first().waitFor();
  assert.deepEqual(await titles(page), ['Beta Deep Dive', 'Alpha Morning Brief', 'Gamma Interviews', 'Epsilon Weekly']);
  await page.getByRole('combobox', { name: '排序' }).click();
  await page.getByRole('option', { name: '关注', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.library-podcast-row h3')?.textContent === 'Alpha Morning Brief');
  assert.deepEqual(await titles(page), ['Alpha Morning Brief', 'Beta Deep Dive', 'Epsilon Weekly', 'Gamma Interviews']);
  const search = page.locator('.podcast-search-row input');
  await search.fill('beta'); await page.getByRole('button', { name: '提交搜索', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.library-podcast-row').length === 1);
  await search.fill(''); await page.getByRole('button', { name: '提交搜索', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.library-podcast-row').length === 4);
  await page.getByRole('tab', { name: '私密', exact: true }).click();
  await page.getByText('这里还没有播客').waitFor();
  await page.getByRole('tab', { name: '关注', exact: true }).click();
  await page.locator('.library-podcast-row').first().waitFor();

  // Row control: star keeps the dialog open; unfollow closes it and removes the row from Following.
  const dialog = page.getByRole('dialog', { name: '播客控制', exact: true });
  await page.getByRole('button', { name: '更多操作：Alpha Morning Brief', exact: true }).click();
  await dialog.getByRole('button', { name: '收藏', exact: true }).click();
  await dialog.getByRole('button', { name: '取消收藏', exact: true }).waitFor();
  await dialog.getByRole('button', { name: '取消关注', exact: true }).click();
  await page.locator('.library-episode-control-layer').waitFor({ state: 'detached' });
  await page.waitForFunction(() => ![...document.querySelectorAll('.library-podcast-row h3')].some(title => title.textContent === 'Alpha Morning Brief'));
  assert.deepEqual((await calls('podcastState')).map(({ id, confirmed, ...update }) => [id, confirmed, update]),
    [[930_001, true, { starred: true }], [930_001, true, { following: false }]]);
  await page.getByRole('tab', { name: '收藏', exact: true }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.library-podcast-row h3')].some(title => title.textContent === 'Alpha Morning Brief'));
  await page.getByRole('tab', { name: '关注', exact: true }).click();
  await page.locator('.library-podcast-row').first().waitFor();
  await page.getByRole('button', { name: '更多操作：Beta Deep Dive', exact: true }).click();
  await dialog.getByRole('button', { name: '分享', exact: true }).click();
  await page.locator('.library-episode-control-layer').waitFor({ state: 'detached' });
  assert.deepEqual(await calls('sharePodcast'), [{ id: 930_002 }]);

  const before = (await calls('listPodcasts')).length;
  await page.getByRole('button', { name: '刷新当前播客列表', exact: true }).click();
  await page.waitForFunction(count => window.podcastTest.calls.filter(call => call.method === 'listPodcasts').length > count, before);

  // Row link opens the formal detail route for the same identity; Back returns to the index.
  await page.locator('.library-podcast-main', { hasText: 'Gamma Interviews' }).click();
  await page.waitForFunction(() => location.hash === '#/dashboard/podcasts/930003');
  await page.locator('.podcast-detail-hero h1', { hasText: 'Gamma Interviews' }).waitFor();
  await page.goBack();
  await page.locator('.library-podcast-row').first().waitFor();
  const layout = await page.evaluate(() => ({ visual: visualViewport.width, scroll: document.documentElement.scrollWidth }));
  assert.ok(layout.scroll <= width + 1, 'no horizontal overflow');
  assert.deepEqual(await page.evaluate(() => window.podcastTest.unexpected), []);
  assert.deepEqual(errors, []);
  await page.screenshot({ path: new URL(`${width}-mobile-journey.png`, folder).pathname });
  await context.close();
  return { width, layout, passed: true };
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = { parity: [], journey: [] };
try {
  await server.ready();
  for (const width of widths) {
    console.log('Podcasts library parity', width);
    const pages = {};
    for (const side of ['web', 'mobile']) {
      const context = await browser.newContext(contextOptions(width));
      await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      const page = await context.newPage(), errors = [], forbidden = [];
      page.on('pageerror', error => errors.push(String(error)));
      if (side === 'web') {
        await installWebRoutes(page, libraryPodcastsData().web, forbidden);
        await page.goto(`${WEB}/dashboard/podcasts`);
      } else {
        await podcastNativeFixture(page, nativeData());
        await page.goto(`${MOBILE}/#/dashboard/podcasts`);
      }
      pages[side] = { ...(await parityStates(page)), errors, forbidden, context, page };
    }
    const comparisons = Object.keys(pages.web.states).map(state => compare(`${width}:${state}`, pages.web.states[state], pages.mobile.states[state]));
    const animationsEqual = JSON.stringify(pages.web.animations) === JSON.stringify(pages.mobile.animations);
    await pages.web.page.screenshot({ path: new URL(`${width}-web.png`, folder).pathname });
    await pages.mobile.page.screenshot({ path: new URL(`${width}-mobile.png`, folder).pathname });
    report.parity.push({ width, comparisons, animations: { web: pages.web.animations, mobile: pages.mobile.animations }, animationsEqual,
      webErrors: pages.web.errors, mobileErrors: pages.mobile.errors, webForbiddenRequests: pages.web.forbidden,
      mobileUnexpected: await pages.mobile.page.evaluate(() => window.podcastTest.unexpected) });
    await pages.web.context.close(); await pages.mobile.context.close();
  }
  for (const width of widths) { console.log('Podcasts library journey', width); report.journey.push(await mobileJourney(browser, width)); }
} finally {
  writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
  console.log(folder.pathname);
  await browser.close(); server.stop();
}
const failures = report.parity.flatMap(entry => [...entry.comparisons.filter(item => item.issueCount), ...(entry.animationsEqual ? [] : [`${entry.width} animations differ`]),
  ...entry.webErrors, ...entry.mobileErrors, ...entry.mobileUnexpected]);
if (failures.length) { console.error(JSON.stringify(failures, null, 2).slice(0, 4000)); process.exitCode = 1; }
