import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { createPodcastDetailAudit, installPodcastDetailFixtureRoutes, PODCAST_DETAIL_FIXTURE_ID } from './podcast-detail-fixture.mjs';
import { podcastDetailNativeData, podcastNativeFixture } from './mobile-podcast-detail-fixture.mjs';
import { animationTiming, compare, MOBILE, snapshot as snapshotRoot, startIsolatedWeb, viewport, WEB, widths } from './mobile-parity-helpers.mjs';

// Isolated evidence only: Web runs from the current .next-preview build with every /api request answered by the
// Web fixture; Mobile runs the formal route with a fake Native transport. Neither is an iOS device or user data.
const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-podcast-detail/', import.meta.url);
mkdirSync(folder, { recursive: true });
const snapshot = page => snapshotRoot(page, '.podcast-detail-page');
const server = startIsolatedWeb();
async function filtersVisible(page) {
  const toggle = page.getByRole('button', { name: '筛选节目', exact: true });
  if (await toggle.isVisible()) { await toggle.click(); }
  await page.locator('.podcast-detail-search input').waitFor({ state: 'visible' });
}
async function parityStates(page) {
  const states = {};
  await page.locator('.podcast-detail-episode').first().waitFor();
  states.initial = await snapshot(page);
  await page.getByRole('button', { name: '展开播客简介', exact: true }).click();
  states.expanded = await snapshot(page);
  await page.getByRole('button', { name: '收起播客简介', exact: true }).click();
  await page.getByRole('button', { name: '更多播客操作', exact: true }).click();
  const menuAnimation = await animationTiming(page, '.podcast-more-menu');
  states.more = await snapshot(page);
  await page.keyboard.press('Escape'); await page.locator('.podcast-more-menu').waitFor({ state: 'detached' });
  await filtersVisible(page);
  await page.getByRole('combobox', { name: '处理状态', exact: true }).click();
  const selectAnimation = await animationTiming(page, '.podcast-detail-select-listbox');
  states.select = await snapshot(page);
  await page.keyboard.press('Escape'); await page.locator('.podcast-detail-select-listbox').waitFor({ state: 'detached' });
  await page.locator('.podcast-followed').click();
  const dialogAnimation = await animationTiming(page, '.podcast-unfollow-layer, .podcast-unfollow-dialog');
  states.unfollow = await snapshot(page);
  await page.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click();
  await page.locator('.podcast-unfollow-layer').waitFor({ state: 'detached' });
  return { states, animations: { menuAnimation, selectAnimation, dialogAnimation } };
}

function journeyData() {
  const data = podcastDetailNativeData();
  const [template] = data.episodes;
  data.episodes = Array.from({ length: 45 }, (_, index) => ({
    ...template, id: 920_000 + index, title: `Catalog Episode ${index + 1}`, description: `Row ${index + 1}`,
    publishedAt: new Date(Date.UTC(2026, 7, 29) - index * 86_400_000).toISOString(), hasTranscript: index % 3 === 0, workspaceReady: index === 3,
    userState: { ...template.userState, episodeID: 920_000 + index },
  }));
  data.podcast.episode_count = 45; data.podcast.library_episode_count = 45;
  return data;
}

async function mobileJourney(browser, width) {
  const context = await browser.newContext({ viewport: viewport(width), isMobile: width < 1024, hasTouch: width < 1024 });
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  const data = journeyData();
  await podcastNativeFixture(page, data);
  await page.goto(`${MOBILE}/#/dashboard/podcasts/${PODCAST_DETAIL_FIXTURE_ID}`);
  const rows = page.locator('.podcast-detail-episode');
  const titles = () => page.locator('.podcast-detail-episode h2').allTextContents();
  const calls = (method) => page.evaluate(name => window.podcastTest.calls.filter(call => call.method === name).map(call => call.options), method);
  await rows.first().waitFor();
  assert.equal(await page.locator('.podcast-detail-hero h1').textContent(), 'Matrix Podcast');
  assert.equal((await page.locator('.podcast-detail-author').textContent()).trim(), 'Fixture Studio');
  assert.equal(await rows.count(), 20);
  // Infinite paging: the footer sentinel requests one look-ahead row per page and stops at the saved feed.
  for (const expected of [40, 45]) {
    await page.locator('[data-catalog-footer]').scrollIntoViewIfNeeded();
    await page.waitForFunction(count => document.querySelectorAll('.podcast-detail-episode').length === count, expected);
  }
  await page.waitForFunction(() => !document.querySelector('[data-catalog-footer]'));
  assert.deepEqual((await calls('podcastEpisodes')).map(call => [call.offset, call.limit, call.oldestFirst]), [[0, 21, false], [21, 21, false], [42, 21, false]]);
  await page.evaluate(() => window.scrollTo(0, 0));

  await filtersVisible(page);
  const search = page.locator('.podcast-detail-search input');
  await search.fill('Episode 4'); await search.press('Enter');
  await page.waitForFunction(() => { const found = [...document.querySelectorAll('.podcast-detail-episode h2')]; return found.length > 0 && found.every(title => title.textContent.includes('Episode 4')); });
  assert.deepEqual(await titles(), ['Catalog Episode 4', 'Catalog Episode 40', 'Catalog Episode 41', 'Catalog Episode 42', 'Catalog Episode 43', 'Catalog Episode 44', 'Catalog Episode 45']);
  await search.fill(''); await search.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.podcast-detail-episode').length === 20);
  await page.getByRole('combobox', { name: '处理状态', exact: true }).click();
  await page.getByRole('option', { name: '已就绪', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.podcast-detail-episode').length === 15);
  assert.ok((await titles()).every(title => (Number(title.split(' ').pop()) - 1) % 3 === 0));
  await page.getByRole('combobox', { name: '处理状态', exact: true }).click();
  await page.getByRole('option', { name: '全部', exact: true }).click();
  await page.getByRole('combobox', { name: '节目排序', exact: true }).click();
  await page.getByRole('option', { name: '最早', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.podcast-detail-episode h2')?.textContent === 'Catalog Episode 45');
  assert.ok((await calls('podcastEpisodes')).some(call => call.oldestFirst === true && call.offset === 0));
  await page.getByRole('combobox', { name: '节目排序', exact: true }).click();
  await page.getByRole('option', { name: '最新', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.podcast-detail-episode h2')?.textContent === 'Catalog Episode 1');

  // Follow: cancel is zero-write; confirm unfollows; Follow restores.
  await page.locator('.podcast-followed').click();
  await page.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click();
  await page.locator('.podcast-unfollow-layer').waitFor({ state: 'detached' });
  assert.equal((await calls('podcastState')).length, 0);
  await page.locator('.podcast-followed').click();
  await page.getByRole('alertdialog').getByRole('button', { name: '取消关注', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.podcast-followed')?.textContent.includes('关注') && !document.querySelector('.podcast-followed')?.textContent.includes('已关注'));
  await page.locator('.podcast-followed').click();
  await page.waitForFunction(() => document.querySelector('.podcast-followed')?.textContent.includes('已关注'));
  // The shared Web CSS hides Star and Add to List in the phone action rail; exercise them only where visible.
  const skipped = [];
  const starVisible = await page.locator('.podcast-star').isVisible();
  if (starVisible) {
    await page.locator('.podcast-star').click();
    await page.waitForFunction(() => document.querySelector('.podcast-star')?.getAttribute('aria-pressed') === 'false');
  } else skipped.push('star (hidden by shared phone CSS)');
  assert.deepEqual((await calls('podcastState')).map(({ id, confirmed, ...update }) => [id, confirmed, update]), [
    [PODCAST_DETAIL_FIXTURE_ID, true, { following: false }], [PODCAST_DETAIL_FIXTURE_ID, true, { following: true }],
    ...(starVisible ? [[PODCAST_DETAIL_FIXTURE_ID, true, { starred: false }]] : [])]);

  // More: notification preference, native copy, share and share cancellation.
  const more = page.getByRole('button', { name: '更多播客操作', exact: true });
  await more.click();
  assert.equal(await page.getByRole('menuitemcheckbox').getAttribute('aria-checked'), 'true');
  await page.getByRole('menuitemcheckbox').click();
  await page.locator('.podcast-more-menu').waitFor({ state: 'detached' });
  await more.click();
  assert.equal(await page.getByRole('menuitemcheckbox').getAttribute('aria-checked'), 'false');
  await page.getByRole('menuitem', { name: /RSS/ }).click();
  await page.getByText('RSS 地址已复制。').waitFor();
  await more.click(); await page.getByRole('menuitem', { name: '分享', exact: true }).click();
  await page.locator('.podcast-more-menu').waitFor({ state: 'detached' });
  await page.evaluate(() => { window.podcastTest.shareCompleted = false; });
  await more.click(); await page.getByRole('menuitem', { name: '分享', exact: true }).click();
  await page.waitForFunction(() => window.podcastTest.calls.filter(call => call.method === 'sharePodcast').length === 2);
  await page.waitForTimeout(250);
  assert.equal(await page.locator('.podcast-more-menu').count(), 1, 'a dismissed Share Sheet must leave the menu open like Web AbortError');
  await page.keyboard.press('Escape'); await page.locator('.podcast-more-menu').waitFor({ state: 'detached' });
  assert.deepEqual(await calls('copyPodcastFeed'), [{ id: PODCAST_DETAIL_FIXTURE_ID }]);
  assert.deepEqual(await calls('sharePodcast'), [{ id: PODCAST_DETAIL_FIXTURE_ID }, { id: PODCAST_DETAIL_FIXTURE_ID }]);

  // Lists: move, clear, and create+assign through the shared dialog.
  const dialog = page.getByRole('dialog', { name: '加入列表', exact: true });
  if (await page.locator('.podcast-add-list').isVisible()) {
  await page.locator('.podcast-add-list').click(); await dialog.waitFor();
  await dialog.getByRole('combobox').click(); await page.getByRole('option', { name: 'Matrix Podcast List', exact: true }).click();
  await dialog.getByRole('button', { name: '添加', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
  await page.locator('.podcast-add-list').click(); await dialog.waitFor();
  await dialog.getByRole('combobox').click(); await page.getByRole('option', { name: '不属于任何列表', exact: true }).click();
  await dialog.getByRole('button', { name: '添加', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
  await page.locator('.podcast-add-list').click(); await dialog.waitFor();
  await dialog.getByRole('button', { name: '新建列表', exact: true }).click();
  await page.locator('#list-editor-name').fill('新播客列表');
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await dialog.getByRole('button', { name: '添加', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual([...(await calls('movePodcast')), ...(await calls('removePodcast'))].map(call => [call.podcastID, call.listID]),
    [[PODCAST_DETAIL_FIXTURE_ID, 918_290], [PODCAST_DETAIL_FIXTURE_ID, 918_292], [PODCAST_DETAIL_FIXTURE_ID, 918_290]]);
  assert.equal(await page.evaluate(() => window.podcastTest.podcast.list_name), '新播客列表');
  } else skipped.push('add to list (hidden by shared phone CSS)');

  // Pull latest: success reloads with the new item; failure is visible and keeps the list.
  const pull = { async click() {
    for (const candidate of [page.locator('.podcast-detail-action-mobile button[aria-label="拉取最新节目"]'), page.locator('.podcast-pull-latest')]) {
      if (await candidate.isVisible()) return candidate.click();
    }
    throw new Error('no visible Pull Latest control');
  } };
  await pull.click();
  await page.getByText('最新节目已拉取，列表已更新。').waitFor();
  await page.waitForFunction(() => document.querySelector('.podcast-detail-episode h2')?.textContent === 'Newly fetched public episode');
  await page.evaluate(() => { window.podcastTest.failRefresh = true; });
  await pull.click();
  await page.getByText('RSS temporarily unavailable').waitFor();
  assert.equal(await rows.count(), 20);

  // Episode row actions use native playback and state; the row link opens the workspace and Back returns.
  await page.locator('.podcast-row-more').first().click();
  const control = page.getByRole('dialog', { name: '节目控制', exact: true });
  await control.getByRole('button', { name: '立即播放', exact: true }).click();
  await page.waitForFunction(() => window.podcastTest.calls.some(call => call.method === 'playEpisode'));
  await page.locator('.library-episode-control-layer').waitFor({ state: 'detached' });
  await page.locator('.podcast-row-more').nth(1).click();
  await control.getByRole('button', { name: '收藏', exact: true }).click();
  await page.locator('.library-episode-control-layer').waitFor({ state: 'detached' });
  assert.deepEqual((await calls('setEpisodeState')).map(call => [call.episodeID, call.field, call.value]), [[920_000, 'starred', true]]);
  // Row share: the Share Sheet carries the episode itself; completion closes, dismissal keeps the control open.
  await page.evaluate(() => { window.podcastTest.shareCompleted = true; });
  await page.locator('.podcast-row-more').nth(2).click();
  await control.getByRole('button', { name: '分享', exact: true }).click();
  await page.locator('.library-episode-control-layer').waitFor({ state: 'detached' });
  await page.evaluate(() => { window.podcastTest.shareCompleted = false; });
  await page.locator('.podcast-row-more').nth(2).click();
  await control.getByRole('button', { name: '分享', exact: true }).click();
  await page.waitForFunction(() => window.podcastTest.calls.filter(call => call.method === 'shareEpisode').length === 2);
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.library-episode-control-layer').count(), 1, 'a dismissed Share Sheet keeps the control open, like Web AbortError');
  assert.equal(await control.getByRole('alert').count(), 0);
  await page.keyboard.press('Escape'); await page.locator('.library-episode-control-layer').waitFor({ state: 'detached' });
  await page.evaluate(() => { window.podcastTest.shareCompleted = true; });
  await page.locator('.podcast-row-main').nth(1).click();
  await page.waitForFunction(() => location.hash === '#/dashboard/episodes/920000');
  await page.locator('.episode-hero').waitFor();
  // A ready row exports through the same dialog; PDF from a row asks to open the workspace, as on Web.
  await page.goBack(); await page.locator('.podcast-detail-episode').first().waitFor();
  const readyRow = page.locator('.podcast-detail-episode').filter({ hasText: 'Catalog Episode 4' });
  await readyRow.locator('.podcast-row-more').click();
  await control.getByRole('button', { name: '导出', exact: true }).click();
  await page.locator('.episode-export-dialog[data-state="open"]').waitFor();
  await page.locator('.episode-export-options').getByRole('button', { name: 'PDF', exact: true }).click();
  await page.getByText('请先打开节目详情，再选择 PDF 导出。').waitFor();
  await page.locator('.episode-export-options').getByRole('button', { name: 'Markdown', exact: true }).click();
  await page.getByText('Markdown 已导出。').waitFor();
  assert.deepEqual((await calls('exportEpisode')).map(call => [call.episodeID, call.kind]), [[920_003, 'markdown']]);
  await page.locator('.episode-export-cancel').click(); await page.locator('.episode-export-backdrop').waitFor({ state: 'detached' });
  await page.locator('.podcast-row-main').nth(1).click();
  await page.waitForFunction(() => location.hash === '#/dashboard/episodes/920000');
  await page.locator('.episode-hero').waitFor();
  // Workspace share from More: same native Share Sheet, then the Web notice.
  await page.getByRole('button', { name: '更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '分享', exact: true }).click();
  await page.getByText('分享面板已打开。').waitFor();
  assert.deepEqual((await calls('shareEpisode')).map(call => call.episodeID), [920_001, 920_001, 920_000], 'row 2 follows the pulled episode at the top');
  // The workspace byline is a formal entry into the same detail route (previously an unavailable route).
  await page.locator('.podcast-byline').first().click();
  await page.waitForFunction(id => location.hash === `#/dashboard/podcasts/${id}`, PODCAST_DETAIL_FIXTURE_ID);
  await page.locator('.podcast-detail-episode').first().waitFor();
  await page.goBack(); await page.locator('.episode-hero').waitFor();
  await page.goBack();
  await page.locator('.podcast-detail-episode').first().waitFor();
  assert.equal(await page.locator('.podcast-detail-hero h1').textContent(), 'Matrix Podcast');
  const layout = await page.evaluate(() => ({ visual: visualViewport.width, scroll: document.documentElement.scrollWidth }));
  assert.ok(layout.scroll <= width + 1, 'no horizontal overflow');
  assert.deepEqual(await page.evaluate(() => window.podcastTest.unexpected), []);
  assert.deepEqual(errors, []);
  await page.screenshot({ path: new URL(`${width}-mobile-journey.png`, folder).pathname });
  await context.close();

  // A failed detail read shows the shared loader error and never renders rows.
  const failed = await browser.newContext({ viewport: viewport(width), isMobile: width < 1024, hasTouch: width < 1024 });
  const failedPage = await failed.newPage(), failedErrors = []; failedPage.on('pageerror', error => failedErrors.push(String(error)));
  await podcastNativeFixture(failedPage, journeyData());
  await failedPage.addInitScript(() => { window.podcastTest.failPodcast = true; });
  await failedPage.goto(`${MOBILE}/#/dashboard/podcasts/${PODCAST_DETAIL_FIXTURE_ID}`);
  await failedPage.getByRole('alert').filter({ hasText: '本机播客读取失败' }).waitFor();
  assert.equal(await failedPage.locator('.podcast-detail-episode').count(), 0);
  assert.deepEqual(failedErrors, []);
  await failed.close();
  return { width, layout, skipped, episodes: data.episodes.length, passed: true };
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = { parity: [], journey: [] };
try {
  await server.ready();
  for (const width of widths) {
    console.log('Podcast detail parity', width);
    const pages = {};
    for (const side of ['web', 'mobile']) {
      const context = await browser.newContext({ viewport: viewport(width), isMobile: width < 1024, hasTouch: width < 1024 });
      await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      const page = await context.newPage(), errors = []; page.on('pageerror', error => errors.push(String(error)));
      let audit = null;
      if (side === 'web') {
        const data = podcastDetailNativeData();
        audit = createPodcastDetailAudit(data.web);
        await installPodcastDetailFixtureRoutes(page, data.web, audit);
        await page.goto(`${WEB}/dashboard/podcasts/${PODCAST_DETAIL_FIXTURE_ID}`);
      } else {
        await podcastNativeFixture(page);
        await page.goto(`${MOBILE}/#/dashboard/podcasts/${PODCAST_DETAIL_FIXTURE_ID}`);
      }
      pages[side] = { ...(await parityStates(page)), errors, context, page, audit };
    }
    const comparisons = Object.keys(pages.web.states).map(state => compare(`${width}:${state}`, pages.web.states[state], pages.mobile.states[state]));
    const animationsEqual = JSON.stringify(pages.web.animations) === JSON.stringify(pages.mobile.animations);
    await pages.mobile.page.screenshot({ path: new URL(`${width}-mobile.png`, folder).pathname });
    await pages.web.page.screenshot({ path: new URL(`${width}-web.png`, folder).pathname });
    const forbidden = pages.web.audit.forbiddenRequests;
    report.parity.push({ width, comparisons, animations: { web: pages.web.animations, mobile: pages.mobile.animations }, animationsEqual,
      webErrors: pages.web.errors, mobileErrors: pages.mobile.errors, webForbiddenRequests: forbidden,
      mobileUnexpected: await pages.mobile.page.evaluate(() => window.podcastTest.unexpected) });
    await pages.web.context.close(); await pages.mobile.context.close();
  }
  for (const width of widths) { console.log('Podcast detail journey', width); report.journey.push(await mobileJourney(browser, width)); }
} finally {
  writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
  console.log(folder.pathname);
  await browser.close(); server.stop();
}
const failures = report.parity.flatMap(entry => [...entry.comparisons.filter(item => item.issueCount), ...(entry.animationsEqual ? [] : [`${entry.width} animations differ`]),
  ...entry.webErrors, ...entry.mobileErrors, ...entry.mobileUnexpected]);
if (failures.length) { console.error(JSON.stringify(failures, null, 2).slice(0, 4000)); process.exitCode = 1; }
