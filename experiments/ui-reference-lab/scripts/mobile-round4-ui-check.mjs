import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { nativeFixture } from './mobile-episode-fixture.mjs';
import { discoveryNativeFixture } from './mobile-discovery-fixture.mjs';
import { contextOptions, widths, MOBILE } from './mobile-parity-helpers.mjs';

const out = new URL('../artifacts/2026-09-29-round4/', import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
try {
  for (const width of widths) {
    const context = await browser.newContext(contextOptions(width));
    await context.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
    const page = await context.newPage();
    await nativeFixture(page, { id: 7, title: 'Long video notes', description: Array.from({length: 35}, (_, i) => `Section ${i}\nFull original description.`).join('\n\n') + '\n14:22 Conclusion' });
    await page.addInitScript(() => {
      const original = window.Capacitor.nativePromise;
      window.Capacitor.nativePromise = async (plugin, method, options) => {
        const reply = await original(plugin, method, options);
        if (method === 'getEpisode') { reply.episode.remoteAudioUrl = 'https://www.youtube.com/watch?v=AAAAAAAAAA1'; reply.related = []; }
        return reply;
      };
    });
    await page.goto(`${MOBILE}/#/dashboard/episodes/7`);
    await page.locator('.shownotes-prose-plain').waitFor();
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--app-safe-top', '62px');
      document.documentElement.style.setProperty('--app-safe-bottom', '34px');
    });
    for (const player of [false, true]) {
      if (player) {
        await page.evaluate(() => window.Capacitor.nativePromise('LintinLibrary', 'playEpisode', { episodeID: 7 }));
        await page.locator('.global-player').waitFor();
      }
      await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
      await page.waitForTimeout(400);
      const bounds = await page.evaluate(() => {
        const prose = document.querySelector('.shownotes-prose');
        const blocker = document.querySelector('.global-player') ?? (innerWidth < 1024 ? document.querySelector('.mobile-nav') : null);
        return { bottom: prose.getBoundingClientRect().bottom, top: blocker?.getBoundingClientRect().top ?? innerHeight };
      });
      assert.ok(bounds.bottom <= bounds.top - 24, JSON.stringify({ width, player, bounds }));
      results.push({ width, player, notes: bounds });
    }
    if (width === 390) await page.screenshot({ path: new URL('notes-390.png', out).pathname });
    await page.locator('.global-player').getByRole('button', { name: /队列|queue/i }).click();
    await page.locator('.queue-drawer').waitFor();
    await page.waitForTimeout(600);
    const safe = await page.locator('.queue-drawer-footer').evaluate(el => ({ bottom: el.getBoundingClientRect().bottom, viewport: innerHeight }));
    assert.ok(safe.bottom <= safe.viewport - 34, JSON.stringify(safe));
    if (width === 390) await page.screenshot({ path: new URL('queue-390.png', out).pathname });
    await context.close();
    console.log('PASS notes / queue', width);
  }
  const context = await browser.newContext(contextOptions(390));
  await context.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
  const page = await context.newPage();
  await discoveryNativeFixture(page);
  await page.goto(`${MOBILE}/#/dashboard/home`);
  await page.locator('.podwise-home-popular-card').first().waitFor();
  const cdp = await context.newCDPSession(page); // Isolated local fixture; never attaches to user Chrome.
  for (const selector of ['.podwise-home-collection-card', '.podwise-home-popular-card', '.podwise-home-recommendation-rail a']) {
    const card = page.locator(selector).first();
    await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(300);
    const rect = await card.boundingBox(), before = await page.evaluate(() => scrollY);
    const x = Math.min(300, rect.x + 50), y = Math.min(650, rect.y + rect.height / 2);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 8; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - i * 22 }] });
      await page.waitForTimeout(25);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(350);
    const after = await page.evaluate(() => scrollY);
    assert.ok(after > before + 60, JSON.stringify({ selector, before, after }));
    assert.ok(page.url().endsWith('/dashboard/home'));
    results.push({ selector, before, after });
  }
  await context.close();
} finally { await browser.close(); writeFileSync(new URL('report.json', out), JSON.stringify(results, null, 2)); }
