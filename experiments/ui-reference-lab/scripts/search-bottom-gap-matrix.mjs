import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createSearchDirectoryFixture, createSearchDirectoryAudit, installSearchDirectoryFixtureRoutes } from './search-directory-fixture.mjs';
const out = new URL('../artifacts/20260919-search-bottom-gap/', import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const results = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width < 1024, hasTouch: width < 1024 });
    const page = await context.newPage();
    await installSearchDirectoryFixtureRoutes(page, createSearchDirectoryFixture({ includeLocalPodcast: true }), createSearchDirectoryAudit());
    for (const tab of ['episodes', 'podcasts']) {
      await page.goto(`http://127.0.0.1:3000/dashboard/search?q=半拿铁&tab=${tab}`);
      await page.locator(tab === 'episodes' ? '.global-episode-results article' : '.global-directory-card').first().waitFor();
      await page.waitForFunction(() => document.querySelector('.global-search-submit')?.getAttribute('aria-busy') === 'false');
      for (const player of [false, true]) {
        // CSS geometry fixture only; real player geometry is measured separately in Chrome MCP.
        await page.evaluate(player => {
          document.querySelector('[data-gap-fixture]')?.remove();
          if (player) { const e = document.createElement('section'); e.className = 'global-player'; e.dataset.gapFixture = 'true'; document.body.append(e); }
          document.documentElement.style.scrollBehavior = 'auto';
          scrollTo(0, document.documentElement.scrollHeight);
        }, player);
        const r = await page.evaluate(() => ({
          bottom: document.querySelector('.global-search-page').getBoundingClientRect().bottom,
          padding: parseFloat(getComputedStyle(document.querySelector('.page-frame')).paddingBottom),
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        }));
        const gutter = width < 640 ? 16 : 24;
        const reserved = (width < 1024 ? 56 : 0) + (player ? 56 : 0);
        assert.equal(r.padding, gutter + reserved);
        assert.equal(r.bottom, 844 - gutter - reserved);
        assert.equal(r.overflow, 0);
        results.push({ width, tab, player, ...r });
      }
    }
    await context.close();
    console.log('passed', width);
  }
} finally { await browser.close(); writeFileSync(new URL('matrix.json', out), JSON.stringify(results, null, 2)); }
