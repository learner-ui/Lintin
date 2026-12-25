import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { createSearchDirectoryAudit, createSearchDirectoryFixture, installSearchDirectoryFixtureRoutes, SEARCH_DIRECTORY_QUERY } from './search-directory-fixture.mjs';
import { compare, contextOptions, MOBILE, settle, snapshot, startIsolatedWeb, WEB, widths } from './mobile-parity-helpers.mjs';

// Isolated evidence only: Web runs the current .next-preview build against the existing search fixture routes;
// iOS runs the formal routes with a fake Native transport returning the same payloads. No network, device or user data.
const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-search/', import.meta.url);
mkdirSync(folder, { recursive: true });
const server = startIsolatedWeb();
const query = encodeURIComponent(SEARCH_DIRECTORY_QUERY);

function fixture() {
  const data = createSearchDirectoryFixture({ includeLocalPodcast: true });
  data.local.episodes = [1, 2, 3].map(index => ({ id: 880 + index, podcast_id: 42, title: `${SEARCH_DIRECTORY_QUERY} 本机单集 ${index}`,
    published_at: `2026-09-2${index}T09:00:00Z`, description: '本机单集的节目说明。', match_excerpt: index === 1 ? `逐字稿里提到${SEARCH_DIRECTORY_QUERY}。` : null,
    duration_seconds: 1500, podcast_title: `${SEARCH_DIRECTORY_QUERY} Local Library Podcast`, podcast_image_url: null, completed: 0,
    transcript_status: index === 1 ? 'succeeded' : 'missing' }));
  data.local.counts.episodes = 3;
  return data;
}

async function nativeFixture(page, data) {
  await page.addInitScript(data => {
    window.CapacitorCustomPlatform = { name: 'ios' };
    const test = window.searchTest = { calls: [], unexpected: [], failDirectory: false, failResolve: false };
    const listeners = new Map(); let callbacks = 0;
    const player = { schemaVersion: 1, sessionId: '55555555-5555-4555-8555-555555555555', sequence: 1, episodeID: null, title: null,
      status: 'idle', position: 0, duration: null, rate: 1, volume: 1, error: null };
    const reply = value => ({ valueJSON: JSON.stringify(value) });
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const methods = {
      LintinLibrary: ['capabilities', 'playerState', 'queueState', 'queueMetadata', 'listDownloads', 'getEpisode', 'removeListener'],
      LintinDiscovery: ['searchLocal', 'searchDirectory', 'resolveCatalog', 'removeListener'],
      LintinKnowledge: ['models', 'episodeState'], LintinProviders: ['listProviders'], LintinASR: ['episodeState'], LintinEpisodeChat: ['history'],
      LintinClips: ['episodeClips'],
    };
    window.Capacitor = {
      PluginHeaders: Object.entries(methods).map(([name, list]) => ({ name, methods: [...list.map(method => ({ name: method, rtype: 'promise' })),
        { name: 'addListener', rtype: 'callback' }] })),
      nativeCallback: (_, __, options, callback) => { const key = String(++callbacks); listeners.set(key, { event: options.eventName, callback }); return key; },
      nativePromise: async (plugin, method, options = {}) => {
        test.calls.push({ plugin, method, options: structuredClone(options) });
        if (method === 'removeListener') { listeners.delete(options.callbackId); return {}; }
        if (plugin === 'LintinDiscovery') {
          if (method === 'searchLocal') return reply(data.local);
          if (method === 'searchDirectory') {
            await wait(450);
            if (test.failDirectory) throw Error('Apple 目录暂时不可用');
            return reply(data.directory);
          }
          if (method === 'resolveCatalog') {
            await wait(120);
            if (test.failResolve) throw Error('Apple 目录或公开 RSS 暂时无法提供可用节目，请稍后重试。');
            return reply({ kind: options.kind, podcast_id: 42, episode_id: options.kind === 'episode' ? 7777 : null, episode_count: 21, catalog_status: 'CATALOGED' });
          }
        }
        if (plugin === 'LintinLibrary') {
          if (method === 'capabilities') return { schemaVersion: 1, capabilities: ['player.snapshot.session-sequence.v1', 'player.settings.v1'] };
          if (method === 'playerState') return { state: structuredClone(player) };
          if (method === 'queueState') return { queue: { revision: 0, episodeIDs: [], currentEpisodeID: null } };
          if (method === 'queueMetadata') return { schemaVersion: 1, queue: { revision: 0, episodeIDs: [], currentEpisodeID: null }, episodes: [] };
          if (method === 'listDownloads') return { revision: 0, downloads: [], downloadedBytes: 0 };
          if (method === 'getEpisode') return { schemaVersion: 1, episode: { id: options.episodeID, podcastID: 42, title: 'Matrix Directory Episode',
            podcastTitle: 'Matrix Directory Podcast', positionSeconds: 0, hasLocalAudio: false, audioOrigin: 'rss', remoteAudioUrl: 'https://fixture.invalid/a.mp3',
            publishedAt: '2026-08-31T09:00:00.000Z', description: 'Metadata-only directory fixture', durationSeconds: 1800,
            userState: { episodeID: options.episodeID, starred: false, completed: false, isRead: false, inLibrary: false, inInbox: false, revision: 0 },
            workspaceReady: false, hasTranscript: false }, navigation: {} };
        }
        if (plugin === 'LintinKnowledge' && method === 'models') return { models: [] };
        if (plugin === 'LintinKnowledge' && method === 'episodeState') return { state: { episodeID: options.episodeID, generation: 0, sourceAvailable: false, sourceKind: null, status: 'EMPTY' } };
        if (plugin === 'LintinProviders') return { profiles: [] };
        if (plugin === 'LintinASR' && method === 'episodeState') return { state: { episodeID: options.episodeID, transcriptRevision: 0, task: null, transcript: null } };
        if (plugin === 'LintinEpisodeChat') return { episodeID: options.episodeID, revision: 0, messagesJSON: '[]' };
        if (plugin === 'LintinClips') return reply([]);
        test.unexpected.push(`${plugin}.${method}`);
        throw Error(`Unexpected fixture method ${plugin}.${method}`);
      },
    };
  }, data);
}

const route = (side, path) => side === 'web' ? WEB + path : `${MOBILE}/#${path}`;
const settled = page => page.waitForFunction(() => document.querySelector('.global-search-submit')?.getAttribute('aria-busy') === 'false');

async function parityStates(page, side) {
  const states = {};
  await page.goto(route(side, '/dashboard/search'));
  await page.locator('.global-search-empty').waitFor();
  states.empty = await snapshot(page, 'main.global-search-page');
  await page.goto(route(side, `/dashboard/search?q=${query}&tab=episodes`));
  await page.locator('.global-episode-results article').nth(9).waitFor(); await settled(page);
  states.episodes = await snapshot(page, 'main.global-search-page');
  await page.getByRole('combobox', { name: '选择页码', exact: true }).click();
  await page.getByRole('listbox').waitFor();
  states.pageSelect = await snapshot(page, 'main.global-search-page');
  await page.keyboard.press('Escape'); await page.getByRole('listbox').waitFor({ state: 'detached' });
  await page.getByRole('tab', { name: '播客', exact: true }).click();
  await page.locator('.global-directory-results').waitFor(); await settled(page);
  states.podcasts = await snapshot(page, 'main.global-search-page');
  await page.goto(route(side, '/dashboard/catalog/open?kind=episode&collection_id=abc&country=cn'));
  await page.locator('main.error-panel').waitFor();
  states.catalogError = await snapshot(page, 'main.error-panel');
  return states;
}

async function mobileJourney(browser, width) {
  const context = await browser.newContext(contextOptions(width));
  await context.route('**/*', request => new URL(request.request().url()).hostname === '127.0.0.1' ? request.continue() : request.abort());
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await nativeFixture(page, fixture());
  const calls = (method) => page.evaluate(name => window.searchTest.calls.filter(call => call.method === name).map(call => call.options), method);

  // Add Content submits into the formal search route (catalog search is no longer "unavailable").
  await page.goto(`${MOBILE}/#/dashboard/new`);
  const input = page.getByRole('searchbox', { name: '搜索播客', exact: true });
  await input.fill(SEARCH_DIRECTORY_QUERY); await input.press('Enter');
  await page.waitForFunction(q => location.hash === `#/dashboard/search?q=${q}&tab=episodes`, query);
  await page.locator('.global-episode-results article').nth(9).waitFor(); await settled(page);
  // The Vite dev server runs React StrictMode, which starts (and aborts) the first effect once more.
  const distinct = items => [...new Set(items.map(item => JSON.stringify(item)))].map(item => JSON.parse(item));
  assert.deepEqual(distinct(await calls('searchLocal')), [{ query: SEARCH_DIRECTORY_QUERY, limit: 100 }]);
  assert.deepEqual((await calls('searchDirectory')).slice(-2).map(call => call.expand), [false, true]);
  assert.ok((await calls('searchDirectory')).every(call => call.country === 'cn' && call.podcastLimit === 50 && call.episodeLimit === 100));
  assert.match(await page.locator('#episode-result-count').textContent(), /^103 条节目结果$/);
  const firstTitle = await page.locator('.global-episode-results h2').first().textContent();
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await page.waitForFunction(title => document.querySelector('.global-episode-results h2')?.textContent !== title, firstTitle);

  // Tabs replace the route; podcasts show local results and the separate iTunes section.
  const localReads = (await calls('searchLocal')).length;
  await page.getByRole('tab', { name: '播客', exact: true }).click();
  await page.waitForFunction(q => location.hash === `#/dashboard/search?q=${q}&tab=podcasts`, query);
  await page.getByText('10 个来自 iTunes 的结果').waitFor();
  assert.equal(await page.locator('.global-directory-card').first().getAttribute('href'), '#/dashboard/podcasts/42', 'a known podcast opens locally');
  assert.equal((await calls('searchLocal')).length, localReads, 'switching tabs reuses the cached search');

  // A directory episode opens through catalog resolution into the real workspace route.
  await page.getByRole('tab', { name: '节目', exact: true }).click();
  const directoryCard = page.locator(`.global-episode-results a[href*="/dashboard/catalog/open"]`).first();
  await directoryCard.waitFor();
  assert.match(await directoryCard.getAttribute('href'), /^#\/dashboard\/catalog\/open\?kind=episode&collection_id=910001&country=cn&track_id=92000\d$/);
  await directoryCard.click();
  await page.waitForFunction(() => location.hash === '#/dashboard/episodes/7777');
  await page.locator('.episode-hero h1').filter({ hasText: 'Matrix Directory Episode' }).waitFor();
  const resolved = (await calls('resolveCatalog')).at(-1);
  assert.deepEqual({ ...resolved, trackID: undefined }, { kind: 'episode', collectionID: '910001', country: 'cn', confirmed: true, trackID: undefined });

  // Resolution failure: visible error, Retry re-resolves, Back returns to search.
  await page.goBack(); await page.waitForFunction(() => location.hash.startsWith('#/dashboard/search'));
  await page.evaluate(() => { window.searchTest.failResolve = true; });
  await page.goto(`${MOBILE}/#/dashboard/catalog/open?kind=podcast&collection_id=910002&country=cn`);
  await page.getByText('Apple 目录或公开 RSS 暂时无法提供可用节目，请稍后重试。').waitFor();
  const beforeRetry = (await calls('resolveCatalog')).length;
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await page.waitForFunction(count => window.searchTest.calls.filter(call => call.method === 'resolveCatalog').length > count, beforeRetry);
  await page.getByText('Apple 目录或公开 RSS 暂时无法提供可用节目，请稍后重试。').waitFor();
  await page.getByRole('button', { name: '返回搜索', exact: true }).click();
  await page.waitForFunction(() => location.hash.startsWith('#/dashboard/search'));

  // An Apple outage keeps device results and says so; a fresh query is not served from the failed cache.
  await page.evaluate(() => { window.searchTest.failDirectory = true; });
  await page.goto(`${MOBILE}/#/dashboard/search?q=${encodeURIComponent('本机单集')}&tab=episodes`);
  await page.getByText('Apple Podcasts 的部分目录结果暂时不可用，本地结果仍可使用。').waitFor();
  assert.ok(await page.locator('.global-episode-results article').count() > 0);

  const layout = await page.evaluate(() => ({ visual: visualViewport.width, scroll: document.documentElement.scrollWidth }));
  assert.ok(layout.scroll <= width + 1, 'no horizontal overflow');
  assert.deepEqual(await page.evaluate(() => window.searchTest.unexpected), []);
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
    console.log('Search parity', width);
    const sides = {};
    for (const side of ['web', 'mobile']) {
      const context = await browser.newContext(contextOptions(width));
      await context.route('**/*', request => new URL(request.request().url()).hostname === '127.0.0.1' ? request.continue() : request.abort());
      const page = await context.newPage(), errors = [], audit = createSearchDirectoryAudit();
      page.on('pageerror', error => errors.push(String(error)));
      if (side === 'web') await installSearchDirectoryFixtureRoutes(page, fixture(), audit); else await nativeFixture(page, fixture());
      sides[side] = { states: await parityStates(page, side), errors, audit, context, page };
      await page.goto(route(side, `/dashboard/search?q=${query}&tab=episodes`));
      await page.locator('.global-episode-results article').nth(9).waitFor(); await settled(page); await settle(page);
      await page.screenshot({ path: new URL(`${width}-${side}.png`, folder).pathname });
    }
    const comparisons = Object.keys(sides.web.states).map(state => compare(`${width}:${state}`, sides.web.states[state], sides.mobile.states[state]));
    report.parity.push({ width, comparisons, webErrors: sides.web.errors, mobileErrors: sides.mobile.errors,
      webForbiddenRequests: sides.web.audit.forbiddenRequests, mobileUnexpected: await sides.mobile.page.evaluate(() => window.searchTest.unexpected) });
    await sides.web.context.close(); await sides.mobile.context.close();
  }
  for (const width of widths) { console.log('Search journey', width); report.journey.push(await mobileJourney(browser, width)); }
} finally {
  writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
  console.log(folder.pathname);
  await browser.close(); server.stop();
}
const failures = report.parity.flatMap(entry => [...entry.comparisons.filter(item => item.issueCount), ...entry.webErrors, ...entry.mobileErrors,
  ...entry.webForbiddenRequests.map(item => `${item.method} ${item.path}${item.search}`), ...entry.mobileUnexpected]);
if (failures.length) { console.error(JSON.stringify(failures, null, 2).slice(0, 6000)); process.exitCode = 1; }
