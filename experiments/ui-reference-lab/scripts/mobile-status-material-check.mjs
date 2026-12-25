import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { nativeFixture } from './mobile-episode-fixture.mjs';
import { contextOptions, widths } from './mobile-parity-helpers.mjs';

const out = new URL('../artifacts/2026-09-29-ai-pipeline/', import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
try {
  for (const width of widths) {
    const context = await browser.newContext(contextOptions(width));
    await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    const page = await context.newPage();
    await nativeFixture(page, { id: 7, title: '顶部安全区回归', description: '<p>节目说明</p>'.repeat(100) });
    await page.goto('http://127.0.0.1:5174/#/dashboard/episodes/7');
    await page.locator('.episode-hero').waitFor();
    await page.waitForTimeout(500);
    await page.evaluate(() => document.documentElement.style.setProperty('--app-safe-top', '62px'));
    await page.evaluate(() => window.scrollTo({ top: 700, behavior: 'instant' }));
    await page.locator('.dashboard-scroll-scrim[data-visible]').waitFor();
    await page.waitForTimeout(400);
    const scrolled = await page.evaluate(() => {
      const scrim = document.querySelector('.dashboard-scroll-scrim');
      return { top: scrim.getBoundingClientRect().top, padding: getComputedStyle(scrim).paddingTop,
        separateStrip: getComputedStyle(document.querySelector('.app-shell'), '::before').opacity };
    });
    assert.equal(scrolled.top, 0);
    assert.equal(scrolled.padding, '62px');
    assert.equal(scrolled.separateStrip, '0');
    // All four existing notification families use the same native inset boundary.
    const notifications = await page.evaluate(() => ['action-notice', 'episode-action-notice', 'transcript-action-toast', 'transcript-follow-toast'].map(className => {
      const node = document.createElement('div'); node.className = className; node.textContent = '通知位置回归'; document.body.append(node);
      const top = parseFloat(getComputedStyle(node).top); node.remove(); return { className, top };
    }));
    for (const notice of notifications) assert.ok(notice.top >= 82, JSON.stringify(notice));
    if (width === 390) await page.screenshot({ path: new URL('status-material-390.png', out).pathname });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.waitForFunction(() => scrollY === 0 && !document.querySelector('.dashboard-scroll-scrim[data-visible]'));
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.dashboard-scroll-scrim[data-visible]').count(), 0);
    assert.equal(await page.locator('.app-shell').evaluate(e => getComputedStyle(e, '::before').opacity), '0');
    results.push({ width, scrolled, notifications, pass: true });
    console.log('PASS', width);
    await context.close();
  }
} finally {
  await browser.close();
  writeFileSync(new URL('status-material-report.json', out), JSON.stringify(results, null, 2));
}
