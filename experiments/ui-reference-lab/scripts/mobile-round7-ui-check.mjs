import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';
import { nativeFixture } from './mobile-episode-fixture.mjs';
import { discoveryNativeFixture } from './mobile-discovery-fixture.mjs';
import { contextOptions, widths, MOBILE } from './mobile-parity-helpers.mjs';

const engine = process.env.UI_ENGINE || 'chromium';
const out = new URL(`../artifacts/2026-09-29-round7-${engine}/`, import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await (engine === 'webkit' ? webkit.launch({ headless: true }) : chromium.launch({ channel: 'chrome', headless: true }));
const results = [];
try {
  for (const width of widths) {
    const context = await browser.newContext(contextOptions(width));
    await context.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
    const page = await context.newPage();
    await nativeFixture(page, { id: 7, title: '界面回归节目', description: 'Original notes' });
    await page.addInitScript(() => {
      const original = window.Capacitor.nativePromise;
      window.Capacitor.PluginHeaders.push({ name: 'LintinEpisodeChat', methods: [{ name: 'history', rtype: 'promise' }] });
      window.Capacitor.PluginHeaders.find(p => p.name === 'LintinASR').methods.push({ name: 'segments', rtype: 'promise' });
      window.Capacitor.nativePromise = async (plugin, method, options) => {
        if (plugin === 'LintinEpisodeChat' && method === 'history') return { episodeID: options.episodeID, revision: 0, messagesJSON: '[]' };
        if (plugin === 'LintinASR' && method === 'episodeState') return { state: { episodeID: options.episodeID, transcriptRevision: 1, transcript: { episodeID: options.episodeID, taskID: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', revision: 1, rawSHA256: 'a'.repeat(64), language: 'zh', segmentCount: 1, contentBytes: 60 } } };
        if (plugin === 'LintinASR' && method === 'segments') return { ...options, segments: [{ index: 0, start: 0, end: 10, text: '本地隔离测试逐字稿，不发出任何模型请求。', speaker: null }] };
        const reply = await original(plugin, method, options);
        if (method === 'listEpisodes') reply.episodes = Array.from({ length: 40 }, (_, i) => ({ ...reply.episodes[0], id: i + 1, userState: { ...reply.episodes[0].userState, episodeID: i + 1 }, title: `节目 ${i}`, publishedAt: new Date(Date.UTC(2026, 8, 29 - i)).toISOString() }));
        return reply;
      };
    });
    const safe = async () => page.evaluate(() => {
      document.documentElement.style.setProperty('--app-safe-top', '62px');
      document.documentElement.style.setProperty('--app-safe-bottom', '34px');
    });
    await page.goto(`${MOBILE}/#/dashboard/ask`);
    await page.locator('.ask-welcome').waitFor();
    await safe();
    await page.waitForTimeout(300);
    const ask = await page.evaluate(() => ({ height: innerHeight, scrollHeight: document.documentElement.scrollHeight, width: innerWidth }));
    results.push({ width, ask });
    assert.ok(ask.scrollHeight <= ask.height + 1, JSON.stringify({ width, ask }));
    await page.evaluate(() => window.Capacitor.nativePromise('LintinLibrary', 'playEpisode', { episodeID: 7 }));
    await page.locator('.global-player').waitFor();
    await page.waitForTimeout(300);
    const playingAsk = await page.evaluate(() => ({ height: innerHeight, scrollHeight: document.documentElement.scrollHeight,
      historyBottom: document.querySelector('.ask-history-button')?.getBoundingClientRect().bottom,
      playerTop: document.querySelector('.global-player').getBoundingClientRect().top }));
    assert.ok(playingAsk.scrollHeight <= playingAsk.height + 1, JSON.stringify({ width, playingAsk }));
    results.push({ width, playingAsk });
    if (width === 390) await page.screenshot({ path: new URL('ask-390.png', out).pathname });
    if (width < 1024) {
      const input = page.locator('.ask-welcome input');
      const before = await input.boundingBox();
      const originalSize = page.viewportSize();
      // Native binder is unit tested. Model its will-show edge before WebView resize.
      await page.evaluate(() => {
        const root = document.documentElement, style = getComputedStyle(root);
        root.style.setProperty('--native-layout-height', `${innerHeight}px`);
        root.style.setProperty('--native-rest-nav-height', style.getPropertyValue('--mobile-nav-height'));
        root.style.setProperty('--native-rest-player-height', style.getPropertyValue('--compact-player-height'));
        root.dataset.nativeKeyboard = 'open';
      });
      await page.setViewportSize({ width, height: 500 });
      await input.focus();
      await page.waitForTimeout(300);
      const after = await input.boundingBox();
      results.push({ width, keyboard: { before, after } });
      assert.ok(Math.abs(before.y - after.y) < 1, JSON.stringify({ width, before, after }));
      if (width === 390) await page.screenshot({ path: new URL('ask-keyboard-390.png', out).pathname });
      await input.blur();
      await page.evaluate(() => { delete document.documentElement.dataset.nativeKeyboard; });
      await page.setViewportSize(originalSize);
    }
    await page.goto(`${MOBILE}/#/dashboard/episodes`);
    await page.locator('.library-scroll-toolbar').waitFor();
    await page.waitForTimeout(700);
    await page.locator('.library-scrollarea').evaluate(el => el.scrollTop = 400);
    await page.waitForTimeout(500);
    const library = await page.evaluate(() => {
      const scrim = document.querySelector('.dashboard-scroll-scrim');
      const bar = document.querySelector('.library-scroll-toolbar').getBoundingClientRect();
      return { visible: scrim.hasAttribute('data-visible'), scrimTop: scrim.getBoundingClientRect().top, scrollportTop: document.querySelector('.library-scrollarea').getBoundingClientRect().top, scrimBottom: scrim.getBoundingClientRect().bottom, toolbarTop: bar.top, toolbarBottom: bar.bottom, header: document.querySelector('.dashboard-topbar').getBoundingClientRect().toJSON() };
    });
    results.push({ width, library });
    assert.ok(library.visible && library.scrimBottom >= library.toolbarBottom - 1, JSON.stringify({ width, library }));
    assert.ok(library.scrimTop === 0 && library.scrollportTop === 0, JSON.stringify({ width, library }));
    await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
    if (width === 390) await page.screenshot({ path: new URL('library-dark-390.png', out).pathname });
    // Enable hit testing temporarily: an opaque pointer-events:none scrim can hide
    // controls visually while their click boxes still appear usable.
    await page.locator('.dashboard-scroll-scrim').evaluate(el => el.style.pointerEvents = 'auto');
    const visibleButtons = await page.locator('.library-scroll-toolbar button').evaluateAll(buttons => buttons.filter(el => {
      const r = el.getBoundingClientRect(), rail = el.closest('.library-status-tabs')?.getBoundingClientRect();
      const overflow = document.querySelector('.episodes-status-toolbar > .library-status-overflow-mobile')?.getBoundingClientRect();
      const right = rail ? Math.min(rail.right, overflow?.width ? overflow.left : innerWidth) : innerWidth;
      const style = getComputedStyle(el);
      return style.visibility !== 'hidden' && style.pointerEvents !== 'none' && r.left >= 0 && r.right <= right && r.width > 0 && (!rail || r.left >= rail.left);
    }).map(el => {
      const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { label: el.textContent, unblocked: hit === el || el.contains(hit), hit: hit?.className, parent: el.parentElement.className, rect: r.toJSON() };
    }));
    await page.screenshot({ path: new URL(`library-${width}.png`, out).pathname });
    assert.ok(visibleButtons.length > 0 && visibleButtons.every(b => b.unblocked), JSON.stringify({ width, visibleButtons }));
    await page.locator('.dashboard-scroll-scrim').evaluate(el => el.style.removeProperty('pointer-events'));
    results.push({ width, visibleButtons });
    if (width === 390) await page.screenshot({ path: new URL('library-390.png', out).pathname });
    await page.locator('.dashboard-go-top').click();
    await page.waitForFunction(() => document.querySelector('.library-scrollarea').scrollTop < 1);
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.dashboard-go-top').evaluate(el => el.classList.contains('is-visible')), false);
    results.push({ width, libraryReturnToTop: true });
    await page.goto(`${MOBILE}/#/dashboard/episodes/7`);
    await page.locator('.episode-ask-fab').waitFor();
    await page.locator('.episode-ask-fab').click();
    await page.locator('.episode-chat-panel').waitFor();
    await page.waitForTimeout(400);
    if (width < 1024) {
      for (const height of [844, 430]) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(300);
        const chat = await page.locator('.episode-chat-panel').boundingBox();
        assert.ok(Math.abs(chat.y - 62) < 1 && chat.y + chat.height <= height + 1, JSON.stringify({ width, height, chat }));
        results.push({ width, height, chat });
      }
      if (width === 390) await page.screenshot({ path: new URL('chat-keyboard-390.png', out).pathname });
    }
    await context.close();
    const collectionContext = await browser.newContext(contextOptions(width));
    await collectionContext.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
    const collectionPage = await collectionContext.newPage();
    await discoveryNativeFixture(collectionPage);
    await collectionPage.goto(`${MOBILE}/#/dashboard/collections/nvidia-ai-infrastructure`);
    await collectionPage.locator('.editorial-collection-hero').waitFor();
    await collectionPage.evaluate(() => {
      document.documentElement.style.setProperty('--app-safe-top', '62px');
      document.documentElement.dataset.theme = 'dark';
    });
    const hero = await collectionPage.locator('.editorial-collection-hero').boundingBox();
    assert.ok(Math.abs(hero.y) <= 1, JSON.stringify({ width, hero }));
    results.push({ width, collectionHero: hero });
    if (width === 390) await collectionPage.screenshot({ path: new URL('collection-dark-390.png', out).pathname });
    await collectionContext.close();
    console.log('PASS', width);
  }
} finally { await browser.close(); writeFileSync(new URL('report.json', out), JSON.stringify(results, null, 2)); }
