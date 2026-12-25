import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { podcastDetailNativeData, podcastNativeFixture } from './mobile-podcast-detail-fixture.mjs';
import { compare, layerAnimations, contextOptions, MOBILE, settle, snapshot as snapshotRoot, startIsolatedWeb, WEB, widths } from './mobile-parity-helpers.mjs';

// Library / Episodes: Web page vs the formal iOS route with identical rows (the device maps native rows through
// `sharedLibraryEpisode`; the Web API rows below are that same mapping), in default, overlay, empty and error states.
const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-episodes-library/', import.meta.url);
mkdirSync(folder, { recursive: true });
const snapshot = page => snapshotRoot(page, '.episodes-library-page');
const server = startIsolatedWeb();
const READ_ERROR = '资料库读取失败测试';

const nativeData = podcastDetailNativeData();
// One processed, read row so the control offers Web's "标记未读" (ready && read).
Object.assign(nativeData.episodes[1], { workspaceReady: true });
nativeData.episodes[1].userState.isRead = true;
const native = nativeData.episodes;
const ROW_PARTITIONS = new Set(['inbox', 'updates']);
// apps/mobile/src/library/shared-library-episode.ts, applied to the fixture rows.
const webRows = native.map(episode => ({
  id: episode.id, podcast_id: episode.podcastID, title: episode.title, podcast_title: episode.podcastTitle,
  episode_image_url: episode.artworkUrl, podcast_image_url: episode.podcastArtworkUrl, duration_seconds: episode.durationSeconds,
  published_at: episode.publishedAt, description: episode.description, play_position_seconds: episode.positionSeconds,
  starred: Number(episode.userState.starred), completed: Number(episode.userState.completed), is_read: Number(episode.userState.isRead),
  in_library: Number(episode.userState.inLibrary), last_played_at: null, import_source_type: 'rss', workspace_ready: episode.workspaceReady,
  transcript_status: episode.hasTranscript ? 'succeeded' : 'missing', media: { kind: 'audio', source_url: episode.remoteAudioUrl },
}));

async function installWebRoutes(page, forbidden, fault) {
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'GET' && url.pathname === '/api/episodes') {
      if (fault.fail) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ detail: READ_ERROR }) });
      const rows = ROW_PARTITIONS.has(url.searchParams.get('state')) ? webRows : [];
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) });
    }
    forbidden.push(`${route.request().method()} ${url.pathname}`);
    return route.fulfill({ status: 418, contentType: 'application/json', body: '{"detail":"not in fixture"}' });
  });
}
async function installNativePartitions(page) {
  // Only Inbox and Updates hold the rows (as the Web route above); a read can be made to fail with the same message.
  await page.addInitScript(message => {
    const original = window.Capacitor.nativePromise;
    window.Capacitor.nativePromise = async (plugin, method, options = {}) => {
      if (plugin !== 'LintinLibrary' || method !== 'listEpisodes') return original(plugin, method, options);
      window.podcastTest.calls.push({ plugin, method, options: structuredClone(options) });
      if (window.podcastTest.failRead) throw Error(message);
      return { episodes: ['inbox', 'updates'].includes(options.state) ? structuredClone(window.podcastTest.episodes) : [] };
    };
  }, READ_ERROR);
}

async function parityStates(page, side, fault) {
  const states = {}, animations = {};
  const rows = page.locator('.library-episode-row');
  await rows.first().waitFor();
  await page.locator('.episodes-status-toolbar .library-refresh[aria-busy="false"]').first().waitFor();
  await settle(page);
  states.inbox = await snapshot(page);
  await page.getByRole('combobox', { name: '筛选' }).click();
  animations.filter = await layerAnimations(page, '.library-select-listbox');
  await settle(page);
  states.filter = await snapshot(page);
  await page.keyboard.press('Escape'); await page.locator('.library-select-listbox').waitFor({ state: 'detached' });
  const control = async (name, title) => {
    await page.getByRole('button', { name: `更多操作：${title}`, exact: true }).click();
    animations[name] = await layerAnimations(page, '.library-episode-control-layer');
    await settle(page);
    states[name] = await snapshot(page);
    await page.keyboard.press('Escape'); await page.locator('.library-episode-control-layer').waitFor({ state: 'detached' });
  };
  // Inbox hides "remove" (Web `showRemove={view !== "inbox"}`); a ready, read row offers "标记未读".
  await control('control', native[0].title);
  await control('controlRead', native[1].title);
  // Phones open the sections drawer; wider layouts the help dialog (both shared Web components).
  await page.locator('.library-status-overflow-mobile:visible, .library-status-help-desktop:visible').first().click();
  animations.sections = await layerAnimations(page, '.library-episode-help-layer');
  await settle(page);
  states.sections = await snapshot(page);
  await page.keyboard.press('Escape'); await page.locator('.library-episode-help-layer').waitFor({ state: 'detached' });
  await page.locator('.library-status-tabs [role="tab"]').filter({ hasText: /^已读$/ }).click();
  await page.getByText('这里还没有节目', { exact: true }).waitFor();
  await page.locator('.episodes-status-toolbar .library-refresh[aria-busy="false"]').first().waitFor();
  await settle(page);
  states.empty = await snapshot(page);
  await page.locator('.library-status-tabs [role="tab"]').filter({ hasText: /^更新$/ }).click();
  await rows.first().waitFor();
  await page.locator('.episodes-status-toolbar .library-refresh[aria-busy="false"]').first().waitFor();
  await control('controlUpdates', native[0].title);
  await page.locator('.library-status-tabs [role="tab"]').filter({ hasText: /^收件箱$/ }).click();
  await rows.first().waitFor();
  await page.locator('.episodes-status-toolbar .library-refresh[aria-busy="false"]').first().waitFor();
  // A failed re-read keeps the last list beside the error (Web `library-list-resource`).
  if (side === 'web') fault.fail = true; else await page.evaluate(() => { window.podcastTest.failRead = true; });
  await page.getByRole('button', { name: '刷新当前节目列表', exact: true }).click();
  await page.locator('.library-inline-state.is-error').filter({ hasText: READ_ERROR }).waitFor();
  await page.locator('.episodes-status-toolbar .library-refresh[aria-busy="false"]').first().waitFor();
  await settle(page);
  states.error = await snapshot(page);
  if (side === 'web') fault.fail = false; else await page.evaluate(() => { window.podcastTest.failRead = false; });
  await page.getByRole('button', { name: '刷新当前节目列表', exact: true }).click();
  await page.locator('.library-inline-state.is-error').waitFor({ state: 'detached' }); // Next has its own route-announcer alert.
  return { states, animations };
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = { parity: [] };
try {
  await server.ready();
  for (const width of widths) {
    console.log('Episodes library parity', width);
    const pages = {};
    for (const side of ['web', 'mobile']) {
      const context = await browser.newContext(contextOptions(width));
      await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      const page = await context.newPage(), errors = [], forbidden = [], fault = { fail: false };
      page.on('pageerror', error => errors.push(String(error)));
      if (side === 'web') {
        await installWebRoutes(page, forbidden, fault);
        await page.goto(`${WEB}/dashboard/episodes`);
      } else {
        await podcastNativeFixture(page, structuredClone(nativeData));
        await installNativePartitions(page);
        await page.goto(`${MOBILE}/#/dashboard/episodes`);
      }
      await page.evaluate(() => document.fonts.ready);
      pages[side] = { ...(await parityStates(page, side, fault)), errors, forbidden, context, page };
      await page.waitForTimeout(3000); // Late page errors (AGENTS: ≥3 s idle before collecting).
    }
    const comparisons = Object.keys(pages.web.states).map(state => compare(`${width}:${state}`, pages.web.states[state], pages.mobile.states[state]));
    const animationsEqual = JSON.stringify(pages.web.animations) === JSON.stringify(pages.mobile.animations);
    await pages.web.page.screenshot({ path: new URL(`${width}-web.png`, folder).pathname, fullPage: true });
    await pages.mobile.page.screenshot({ path: new URL(`${width}-mobile.png`, folder).pathname, fullPage: true });
    const mobileCalls = await pages.mobile.page.evaluate(() => window.podcastTest.calls.map(call => call.method));
    report.parity.push({ width, comparisons, animations: { web: pages.web.animations, mobile: pages.mobile.animations }, animationsEqual,
      webErrors: pages.web.errors, mobileErrors: pages.mobile.errors, webForbiddenRequests: pages.web.forbidden,
      mobileUnexpected: await pages.mobile.page.evaluate(() => window.podcastTest.unexpected),
      mobileRefreshes: mobileCalls.filter(method => method === 'refreshSubscriptions').length,
      mobileWrites: mobileCalls.filter(method => /^(refreshFeed|addFeed|playEpisode|playerCommand|queueCommand|setEpisodeState|startDownload)$/.test(method)) });
    await pages.web.context.close(); await pages.mobile.context.close();
  }
} finally {
  writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
  console.log(folder.pathname);
  await browser.close(); server.stop();
}
const failures = report.parity.flatMap(entry => [...entry.comparisons.filter(item => item.issueCount),
  ...(entry.animationsEqual ? [] : [`${entry.width} animations differ`]), ...entry.webErrors, ...entry.mobileErrors, ...entry.mobileUnexpected,
  ...(entry.mobileRefreshes === 2 ? [] : [`${entry.width} expected 2 subscription refreshes, saw ${entry.mobileRefreshes}`]),
  ...entry.mobileWrites.map(method => `${entry.width} unexpected write ${method}`)]);
for (const entry of report.parity) console.log(entry.width, entry.comparisons.map(item => `${item.label.split(':')[1]}=${item.maxGeometry.toFixed(3)}px/${item.issueCount}`).join(' '));
if (failures.length) { console.error(JSON.stringify(failures, null, 2).slice(0, 6000)); process.exitCode = 1; }
