import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';
import { nativeFixture } from './mobile-episode-fixture.mjs';
import { contextOptions, MOBILE } from './mobile-parity-helpers.mjs';

const engine = process.env.UI_ENGINE || 'chromium';
const out = new URL(`../artifacts/2026-09-29-transcript-insets-${engine}/`, import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await (engine === 'webkit' ? webkit.launch() : chromium.launch({ channel: 'chrome' }));
const results = [];
try {
  for (const width of [320, 390, 440, 768, 1024, 1440]) {
    const context = await browser.newContext(contextOptions(width));
    await context.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
    const page = await context.newPage();
    const errors = []; page.on('pageerror', e => errors.push(String(e)));
    await nativeFixture(page, { id: 7, title: '逐字稿工具安全区回归', description: 'Local synthetic fixture' });
    await page.addInitScript(() => {
      const original = window.Capacitor.nativePromise;
      window.Capacitor.PluginHeaders.push({ name: 'Keyboard', methods: [
        { name: 'hide', rtype: 'promise' }, { name: 'addListener', rtype: 'callback' }, { name: 'removeListener', rtype: 'promise' },
      ] });
      window.Capacitor.PluginHeaders.find(p => p.name === 'LintinASR').methods.push({ name: 'segments', rtype: 'promise' });
      window.Capacitor.PluginHeaders.find(p => p.name === 'LintinKnowledge').methods.push({ name: 'content', rtype: 'promise' });
      window.Capacitor.nativePromise = async (plugin, method, options) => {
        if (plugin === 'Keyboard' && ['hide', 'removeListener'].includes(method)) return {};
        if (plugin === 'LintinKnowledge' && method === 'episodeState') return { state: { episodeID: 7, generation: 1,
          bundleID: 'fixture-bundle', sourceAvailable: true, sourceKind: 'canonical_asr', status: 'COMPLETED' } };
        if (plugin === 'LintinKnowledge' && method === 'content') return { content: { episodeID: 7, bundleID: 'fixture-bundle',
          providerID: 'fixture', model: 'fixture', promptVersion: 'fixture', inputSHA256: 'fixture', publishedAt: 1790467200,
          sourceAvailable: true, json: JSON.stringify({ summary: '隔离界面测试', takeaways: [], outline: [], mindmap: {}, keywords: [], highlights: [], qa: [], coverage: [] }) } };
        if (plugin === 'LintinASR' && method === 'episodeState') return { state: { episodeID: options.episodeID, transcriptRevision: 1,
          transcript: { episodeID: options.episodeID, taskID: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', revision: 1, rawSHA256: 'a'.repeat(64), language: 'zh', segmentCount: 100, contentBytes: 15000 } } };
        if (plugin === 'LintinASR' && method === 'segments') return { ...options, segments: Array.from({ length: 100 }, (_, index) => ({ index, start: index * 6, end: index * 6 + 5,
          text: `第${index}句。本地隔离逐字稿，用于验证持续滚动和工具位置，不发出模型请求。移动端工具应保持在页签下方，点击与滑动都不遮挡。`, speaker: 'A' })).slice(options.offset, options.offset + options.limit) };
        return original(plugin, method, options);
      };
    });
    await page.goto(`${MOBILE}/#/dashboard/episodes/7?tab=transcript&layout=content`);
    await page.locator('#transcript-sentence-99').waitFor().catch(async error => {
      console.error(await page.locator('body').innerText(), await page.evaluate(() => window.episodeTest.calls));
      throw error;
    });
    await page.evaluate(() => document.documentElement.style.setProperty('--app-safe-top', '62px'));
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
      for (const scroll of [0, 300, 900, 200, 0, 900]) {
        await page.evaluate(y => window.scrollTo({ top: y, behavior: 'instant' }), scroll);
        await page.waitForTimeout(200);
        const state = await page.evaluate(() => {
          const rail = document.querySelector('.transcript-tool-rail'), nav = document.querySelector('.episode-sticky-nav');
          return { y: scrollY, rail: rail.getBoundingClientRect().toJSON(), nav: nav.getBoundingClientRect().toJSON(),
            top: getComputedStyle(rail).top, scrollWidth: document.documentElement.scrollWidth, width: document.documentElement.clientWidth };
        });
        assert.ok(state.rail.top >= state.nav.bottom + 7, JSON.stringify({ width, theme, state }));
        assert.ok(state.scrollWidth <= state.width, JSON.stringify(state));
        if (scroll >= 900) assert.ok(Math.abs(state.rail.top - (width < 640 ? 198 : 206)) < 1, JSON.stringify(state));
        results.push({ width, theme, scroll, state });
      }
      await page.getByRole('button', { name: '更多逐字稿操作', exact: true }).click();
      const menu = await page.getByRole('menu').boundingBox();
      assert.ok(menu.x >= 0 && menu.x + menu.width <= width, JSON.stringify({ width, menu }));
      await page.screenshot({ path: new URL(`${width}-${theme}-more.png`, out).pathname });
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: '搜索逐字稿', exact: true }).click();
      await page.getByRole('textbox', { name: '搜索内容' }).fill('第20句');
      await page.getByRole('button', { name: '开始搜索', exact: true }).click();
      await page.locator('.transcript-search-list > button').first().waitFor();
      await page.keyboard.press('Escape');
      await page.locator('.transcript-search-panel').waitFor({ state: 'detached' });
      await page.screenshot({ path: new URL(`${width}-${theme}-scrolled.png`, out).pathname });
    }
    if (width >= 1024) {
      await page.goto(`${MOBILE}/#/dashboard/episodes/7?tab=summary&layout=transcript`);
      await page.locator('.episode-layout.is-split .transcript-tool-rail').waitFor();
      assert.equal(await page.locator('.transcript-tool-rail').evaluate(el => getComputedStyle(el).top), '16px');
    }
    await page.waitForTimeout(3000);
    assert.deepEqual(errors, []);
    await context.close();
    console.log('PASS', width);
  }
} finally {
  await browser.close();
  writeFileSync(new URL('report.json', out), JSON.stringify(results, null, 2));
}
