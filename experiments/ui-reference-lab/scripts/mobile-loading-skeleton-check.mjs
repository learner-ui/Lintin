import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';
import { nativeFixture } from './mobile-episode-fixture.mjs';
import { contextOptions, MOBILE, widths } from './mobile-parity-helpers.mjs';

// Deliberately hold local bridge reads. No provider requests or user data are used.
const engine = process.env.UI_ENGINE || 'chromium';
const out = new URL(`../artifacts/2026-09-30-mobile-loading-${engine}/`, import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await (engine === 'webkit' ? webkit.launch() : chromium.launch({ channel: 'chrome' }));
const results = [];
async function fixture(page) {
  await nativeFixture(page, { id: 7, title: '加载过渡回归', description: 'Synthetic local episode' });
  await page.addInitScript(() => {
    const original = window.Capacitor.nativePromise;
    const test = window.loadingTest = { holds: ['metadata', 'asr', 'knowledge', 'document', 'segments'], calls: [], processed: true };
    const methods = { Keyboard: ['setAccessoryBarVisible', 'hide', 'removeListener'],
      LintinDiscovery: ['home', 'collections', 'resolveCatalog', 'addListener', 'removeListener'],
      LintinLibraryAsk: ['saved'] };
    Object.entries(methods).forEach(([name, names]) => window.Capacitor.PluginHeaders.push({ name,
      methods: names.map(name => ({ name, rtype: 'promise' })) }));
    window.Capacitor.PluginHeaders.find(p => p.name === 'Keyboard').methods.push({ name: 'addListener', rtype: 'callback' });
    window.Capacitor.PluginHeaders.find(p => p.name === 'LintinLibrary').methods.push(...['getPodcast', 'listPodcasts', 'podcastEpisodes'].map(name => ({ name, rtype: 'promise' })));
    window.Capacitor.PluginHeaders.find(p => p.name === 'LintinASR').methods.push({ name: 'segments', rtype: 'promise' });
    window.Capacitor.PluginHeaders.find(p => p.name === 'LintinKnowledge').methods.push({ name: 'content', rtype: 'promise' });
    window.Capacitor.nativePromise = async (plugin, method, options = {}) => {
      test.calls.push({ plugin, method, options });
      if (plugin === 'Keyboard') return {};
      if (plugin === 'LintinDiscovery' && ['addListener', 'removeListener'].includes(method)) return {};
      if (['LintinDiscovery', 'LintinLibraryAsk'].includes(plugin) || ['getPodcast', 'listPodcasts', 'podcastEpisodes'].includes(method)) return new Promise(() => {});
      const key = method === 'getEpisode' ? 'metadata' : method === 'segments' ? 'segments' : method === 'content' ? 'document'
        : method === 'episodeState' ? (plugin === 'LintinASR' ? 'asr' : 'knowledge') : null;
      const id = options.episodeID;
      while (key && (test.holds.includes(key) || test.holds.includes(`${key}:${id}`))) await new Promise(r => setTimeout(r, 20));
      if (test.fail === key) throw Error('Synthetic read failure');
      if (test.processed && plugin === 'LintinKnowledge' && method === 'episodeState') return { state: {
        episodeID: id, generation: 1, bundleID: `bundle-${id}`, sourceAvailable: true, sourceKind: 'canonical_asr', status: 'COMPLETED' } };
      if (test.processed && method === 'content') return { content: { episodeID: id, bundleID: `bundle-${id}`,
        providerID: 'fixture', model: 'fixture', promptVersion: 'fixture', inputSHA256: 'fixture', publishedAt: 1790467200,
        sourceAvailable: true, json: JSON.stringify({ summary: `已保存摘要 ${id}`, takeaways: [], outline: [], mindmap: {}, keywords: [], highlights: [], qa: [], coverage: [] }) } };
      if (test.processed && plugin === 'LintinASR' && method === 'episodeState') return { state: { episodeID: id, transcriptRevision: 1,
        transcript: { episodeID: id, taskID: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', revision: 1, rawSHA256: 'a'.repeat(64), language: 'zh', segmentCount: 1, contentBytes: 100 } } };
      if (method === 'segments') return { ...options, segments: [{ index: 0, start: 0, end: 5, text: `第 ${id} 集逐字稿`, speaker: 'A' }] };
      return original(plugin, method, options);
    };
  });
}
const loading = page => page.locator('.episode-workspace-loading[aria-busy="true"]');
async function waitReady(page, id) {
  await page.locator(`.episode-workspace:not(.episode-workspace-loading) .episode-navigation a[href$="/dashboard/episodes/${id + 1}"]`).waitFor();
  assert.equal(await loading(page).count(), 0);
}
try {
  for (const width of widths) {
    const context = await browser.newContext(contextOptions(width));
    await context.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
    const page = await context.newPage(), errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await fixture(page);
    await page.goto(`${MOBILE}/#/dashboard/episodes/7?layout=content`);
    await loading(page).waitFor();
    await page.evaluate(() => { window.initialFrame = document.querySelector('.episode-layout'); });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      const geometry = await page.locator('.episode-workspace-loading').evaluate(root => {
        const box = selector => root.querySelector(selector).getBoundingClientRect().toJSON();
        return { cover: box('.episode-loading-cover'), lead: box('.episode-loading-lead'),
          animation: getComputedStyle(root.querySelector('.episode-loading-block')).animationName,
          hidden: getComputedStyle(root.querySelector('.episode-loading-sr')).clip,
          disabled: [...root.querySelectorAll('[role="tab"]')].every(tab => tab.disabled),
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      assert.equal(geometry.cover.width, width < 640 ? 80 : width < 1024 ? 112 : 144);
      assert.equal(geometry.lead.height, width < 1024 ? 16 : 18);
      assert.equal(geometry.lead.y, width < 640 ? 282 : width < 1024 ? 330 : 367);
      assert.equal(geometry.animation, 'episode-workspace-pulse');
      assert.equal(geometry.disabled, true); assert.ok(geometry.hidden.startsWith('rect('));
      assert.ok(geometry.overflow <= 1); results.push({ width, theme, geometry });
      await page.screenshot({ path: new URL(`${width}-${theme}-episode.png`, out).pathname });
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await page.locator('.episode-loading-cover').evaluate(el => getComputedStyle(el).animationName), 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    for (const key of ['metadata', 'asr', 'knowledge', 'document']) {
      await page.evaluate(key => { window.loadingTest.holds = window.loadingTest.holds.filter(value => value !== key); }, key);
      await page.waitForTimeout(120);
      assert.equal(await loading(page).count(), 1, `partial ${key} snapshot must not flash unprocessed UI`);
      assert.equal(await page.locator('.episode-unprocessed-state').count(), 0);
    }
    await page.evaluate(() => { window.loadingTest.holds = []; });
    await waitReady(page, 7);
    assert.equal(await page.evaluate(() => window.initialFrame === document.querySelector('.episode-layout')), true);
    const reads = await page.evaluate(() => window.loadingTest.calls.filter(c => c.method === 'getEpisode').length);
    await page.getByRole('tab', { name: '节目说明', exact: true }).click();
    await page.getByRole('tab', { name: '摘要', exact: true }).click();
    assert.equal(await page.evaluate(() => window.loadingTest.calls.filter(c => c.method === 'getEpisode').length), reads);
    // Real next-episode link, then a fast route replacement while the old read is outstanding.
    await page.evaluate(() => { window.loadingTest.holds = ['metadata:8']; });
    await page.locator('.episode-navigation a').last().click();
    await loading(page).waitFor();
    await page.evaluate(() => { location.hash = '/dashboard/episodes/9?layout=content'; });
    await waitReady(page, 9);
    await page.evaluate(() => { window.loadingTest.holds = []; });
    await page.waitForTimeout(150);
    assert.ok(await page.locator('.episode-navigation a[href*="episodes/10"]').count());
    // Each required local read can fail; explicit retry restores the skeleton then content.
    for (const fail of ['metadata', 'asr', 'knowledge']) {
      await page.evaluate(fail => { window.loadingTest.fail = fail; location.hash = `/dashboard/episodes/${10 + ['metadata', 'asr', 'knowledge'].indexOf(fail)}?layout=content`; }, fail);
      await page.locator('.episode-loading-status[role="alert"]').waitFor();
      assert.equal(await loading(page).count(), 0);
      const retry = await page.getByRole('button', { name: '重试读取', exact: true }).boundingBox();
      assert.ok(retry.y >= 0 && retry.y + retry.height < 600, 'retry stays next to the visible error, above the skeleton');
      await page.evaluate(fail => { window.loadingTest.fail = null; window.loadingTest.holds = [fail]; }, fail);
      await page.getByRole('button', { name: '重试读取', exact: true }).click();
      await loading(page).waitFor();
      await page.evaluate(() => { window.loadingTest.holds = []; });
      await waitReady(page, 10 + ['metadata', 'asr', 'knowledge'].indexOf(fail));
    }
    // Missing provider settings must never trap ordinary, unprocessed episodes in a skeleton.
    await page.evaluate(() => { window.loadingTest.processed = false; window.episodeTest.failProvider = true; location.hash = '/dashboard/episodes/20?layout=transcript'; });
    await waitReady(page, 20);
    assert.equal(await page.locator('.episode-layout.is-split').count(), 0);
    if (width >= 1024) {
      await page.evaluate(() => { window.loadingTest.processed = true; window.loadingTest.holds = ['metadata']; location.hash = '/dashboard/episodes/21?layout=transcript'; });
      await page.locator('.episode-layout.is-split .episode-workspace-loading').waitFor();
      await page.evaluate(() => { window.loadingTest.holds = []; });
      await waitReady(page, 21); assert.equal(await page.locator('.episode-layout.is-split').count(), 1);
    }
    assert.equal(await page.evaluate(() => window.loadingTest.calls.filter(c => /^(start|process|generate|submit|transcribe)$/.test(c.method)).length), 0);
    await page.waitForTimeout(3000); assert.deepEqual(errors, []);
    // Audit every existing Web skeleton family through its formal Mobile route.
    for (const [route, selector] of [
      ['/dashboard/home', '[data-home-skeleton]'],
      ['/dashboard/podcasts', '[data-library-loading="podcasts"]'],
      ['/dashboard/podcasts/3', '[data-podcast-loading="metadata"]'],
      ['/dashboard/collections', '[data-discovery-loading="collections"]'],
      ['/dashboard/ask/q?q=synthetic', '.ask-query-loading'],
      ['/dashboard/catalog/open?kind=podcast&collection_id=3', '[data-podcast-loading="metadata"]'],
      ['/dashboard/catalog/open?kind=episode&collection_id=3&track_id=7', '.episode-workspace-loading'],
    ]) {
      await page.goto(`${MOBILE}/#${route}`);
      await page.locator(selector).first().waitFor();
      const boxes = await page.locator(selector).evaluateAll(nodes => nodes.map(el => {
        const rect = el.getBoundingClientRect(); return { width: rect.width, height: rect.height };
      }));
      assert.ok(boxes.every(box => box.width > 0 && box.height > 0), `${route}: missing skeleton styles`);
      if (route.includes('kind=episode')) assert.equal(await page.locator('.episode-loading-cover').evaluate(el => el.getBoundingClientRect().width), width < 640 ? 80 : width < 1024 ? 112 : 144);
      results.push({ width, route, boxes });
    }
    await page.waitForTimeout(3000); assert.deepEqual(errors, []);
    await context.close(); console.log('PASS episode lifecycle', width);
  }
} finally {
  await browser.close(); writeFileSync(new URL('report.json', out), JSON.stringify(results, null, 2));
}
